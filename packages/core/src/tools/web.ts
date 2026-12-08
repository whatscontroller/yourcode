import type { ToolDefinition } from "@yourcode/protocol";
import { truncateOutput } from "./shared.ts";

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

export function htmlToText(html: string): string {
  const withoutHead = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, "");
  const structured = withoutHead
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body) => `\n\`\`\`\n${body}\n\`\`\`\n`)
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, body) => `\`${body}\``)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, body) => `\n${"#".repeat(Number(level))} ${body}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, body) => `\n- ${body}`)
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, body) => `[${body}](${href})`)
    .replace(/<(p|div|section|article|br|tr|table|ul|ol|blockquote)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(structured)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const webfetchTool: ToolDefinition = {
  name: "webfetch",
  title: "Fetch URL",
  description:
    "Fetch a URL and return readable text (HTML is converted to markdown). Use for documentation, issues and API references. Requires network access.",
  kind: "network",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL" },
      format: { type: "string", enum: ["markdown", "text", "html"], description: "Output format (default markdown)" },
      timeout: { type: "number", description: "Timeout in seconds (default 30)" },
    },
    required: ["url"],
  },
  async execute(input, ctx) {
    const raw = String(input.url ?? "").trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error("url must start with http:// or https://");
    const format = (input.format as string) ?? "markdown";
    const timeout = Math.min(Math.max(Number(input.timeout ?? 30), 1), 120) * 1000;

    const response = await fetch(raw, {
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(timeout)]),
      headers: {
        "User-Agent": "yourcode/0.1 (+https://yourcode.dev)",
        Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
    });
    if (!response.ok) throw new Error(`Fetch failed: HTTP ${response.status} ${response.statusText}`);
    const contentType = response.headers.get("content-type") ?? "";
    const body = await response.text();
    let output: string;
    if (format === "html" || contentType.includes("application/json") || contentType.startsWith("text/plain")) {
      output = body;
    } else if (contentType.includes("html")) {
      output = htmlToText(body);
    } else {
      output = body;
    }
    return {
      title: raw,
      output: truncateOutput(output, 40_000),
      metadata: { url: response.url, status: response.status, contentType },
    };
  },
};
