import { spawn, type ChildProcess } from "node:child_process";
import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { optionalNumber, optionalString, requireString, truncateOutput } from "./shared.ts";

interface CDPMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/** One reusable headless Chromium, driven over the DevTools Protocol. */
class BrowserSession {
  private child: ChildProcess | null = null;
  private socket: WebSocket | null = null;
  private port = 0;
  private nextID = 0;
  private pending = new Map<number, { resolve: (value: CDPMessage) => void; reject: (error: Error) => void }>();

  private get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  async ensure(): Promise<void> {
    if (this.connected) return;
    const port = 9300 + Math.floor(Math.random() * 600);
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), "yourcode-browser-"));
    const binary =
      process.env.YOURCODE_CHROME ??
      ["/usr/bin/chromium", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(
        (candidate) => nodeFs.existsSync(candidate),
      );
    if (!binary) throw new Error("No Chromium/Chrome binary found. Set YOURCODE_CHROME to your browser path.");

    this.child = spawn(
      binary,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    this.child.on("exit", () => this.reset());
    this.port = port;

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) break;
      } catch {
        // browser still starting
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    let page = targets.find((target) => target.type === "page");
    if (!page) {
      page = (await (
        await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })
      ).json()) as typeof page;
    }
    if (!page) throw new Error("Could not create a browser page");

    this.socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      this.socket!.onopen = () => resolve();
      this.socket!.onerror = () => reject(new Error("Failed to connect to Chromium DevTools"));
      this.socket!.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as CDPMessage;
        if (message.id && this.pending.has(message.id)) {
          const handlers = this.pending.get(message.id)!;
          this.pending.delete(message.id);
          message.error ? handlers.reject(new Error(message.error.message)) : handlers.resolve(message);
        }
      };
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
  }

  private async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    await this.ensure();
    const id = ++this.nextID;
    const result = new Promise<CDPMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Browser command timed out: ${method}`));
      }, 30_000);
    });
    this.socket!.send(JSON.stringify({ id, method, params }));
    const message = await result;
    return message.result ?? {};
  }

  async evaluate(expression: string): Promise<unknown> {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const remote = result.result as { value?: unknown; description?: string } | undefined;
    if (result.exceptionDetails) throw new Error(`Browser script failed: ${JSON.stringify(result.exceptionDetails)}`);
    return remote?.value ?? remote?.description;
  }

  async navigate(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) throw new Error("url must start with http:// or https://");
    await this.send("Page.navigate", { url });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const state = await this.evaluate("document.readyState").catch(() => "loading");
      if (state === "complete" || state === "interactive") return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async screenshot(target: string): Promise<string> {
    const result = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const data = result.data as string | undefined;
    if (!data) throw new Error("Browser did not return a screenshot");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, Buffer.from(data, "base64"));
    return target;
  }

  reset(): void {
    this.socket?.close();
    this.socket = null;
    this.child?.kill("SIGTERM");
    this.child = null;
    for (const { reject } of this.pending.values()) reject(new Error("Browser closed"));
    this.pending.clear();
  }
}

const browser = new BrowserSession();

function jsString(value: string): string {
  return JSON.stringify(value);
}

/** Helpers for other tools that need a rendered page (e.g. web search fallback). */
export async function browserNavigate(url: string): Promise<void> {
  await browser.ensure();
  await browser.navigate(url);
}

export async function browserEvaluate(expression: string): Promise<unknown> {
  await browser.ensure();
  return browser.evaluate(expression);
}

export const browserTool: ToolDefinition = {
  name: "browser",
  title: "Control browser",
  description:
    "Drive a real headless browser: navigate pages, read text and links, click elements, fill forms, run JavaScript, scroll and take screenshots. Use this to interact with web apps that need rendering or login, and use webfetch for simple static pages.",
  kind: "computer",
  readOnly: false,
  planSafe: false,
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["open", "text", "links", "click", "type", "js", "scroll", "screenshot", "url", "close"],
        description: "Operation to perform",
      },
      url: { type: "string", description: "URL for open" },
      selector: { type: "string", description: "CSS selector for click/type/links" },
      text: { type: "string", description: "Text to type, or JS expression for js" },
      amount: { type: "number", description: "Pixels to scroll (default 600)" },
      path: { type: "string", description: "Screenshot output path" },
      limit: { type: "number", description: "Maximum links to return (default 80)" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = requireString(input, "action").toLowerCase();

    if (action === "close") {
      browser.reset();
      return { title: "Browser closed", output: "Browser session closed." };
    }

    await browser.ensure();
    let title = `Browser ${action}`;
    let output: unknown = "";
    const metadata: Record<string, unknown> = { action };

    switch (action) {
      case "open": {
        const url = requireString(input, "url");
        ctx.progress(`Opening ${url}`);
        await browser.navigate(url);
        metadata.url = url;
        metadata.title = await browser.evaluate("document.title");
        output = `Opened ${url}\nTitle: ${metadata.title}`;
        break;
      }
      case "text": {
        output = await browser.evaluate("document.body.innerText");
        break;
      }
      case "links": {
        const selector = optionalString(input, "selector") ?? "a[href]";
        const limit = Math.min(Math.max(optionalNumber(input, "limit") ?? 80, 1), 300);
        output = await browser.evaluate(
          `Array.from(document.querySelectorAll(${jsString(selector)})).slice(0, ${limit}).map(a => ({ text: (a.innerText || a.textContent || '').trim().slice(0, 160), href: a.href }))`,
        );
        break;
      }
      case "click": {
        const selector = requireString(input, "selector");
        ctx.progress(`Clicking ${selector}`);
        output = await browser.evaluate(
          `(() => { const el = document.querySelector(${jsString(selector)}); if (!el) throw new Error('No element matches ' + ${jsString(selector)}); el.click(); return el.tagName + ' clicked'; })()`,
        );
        break;
      }
      case "type": {
        const selector = requireString(input, "selector");
        const value = requireString(input, "text");
        output = await browser.evaluate(
          `(() => { const el = document.querySelector(${jsString(selector)}); if (!el) throw new Error('No element matches ' + ${jsString(selector)}); el.focus(); if ('value' in el) { el.value = ${jsString(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } return el.value ?? el.tagName; })()`,
        );
        break;
      }
      case "js": {
        const expression = requireString(input, "text");
        ctx.progress("Running browser JavaScript");
        output = await browser.evaluate(expression);
        break;
      }
      case "scroll": {
        const amount = optionalNumber(input, "amount") ?? 600;
        await browser.evaluate(`window.scrollBy(0, ${amount}); window.scrollY`);
        output = `Scrolled ${amount}px`;
        break;
      }
      case "screenshot": {
        const target = path.resolve(
          ctx.directory,
          optionalString(input, "path") ?? `browser-${Date.now()}.png`,
        );
        await browser.screenshot(target);
        title = "Screenshot saved";
        output = target;
        metadata.path = target;
        break;
      }
      case "url": {
        output = await browser.evaluate("location.href");
        break;
      }
      default:
        throw new Error(`Unknown browser action: ${action}`);
    }

    const rendered = typeof output === "string" ? output : JSON.stringify(output, null, 2);
    return { title, output: truncateOutput(rendered ?? ""), metadata };
  },
};
