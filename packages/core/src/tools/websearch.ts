import type { ToolDefinition } from "@yourcode/protocol";
import { browserEvaluate, browserNavigate } from "./browser.ts";
import { optionalNumber, requireString, truncateOutput } from "./shared.ts";

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** DuckDuckGo wraps result links in a redirect; recover the destination URL. */
export function unwrapResultURL(href: string): string {
  const raw = decodeEntities(href).replace(/^\/\//, "https://");
  try {
    const url = new URL(raw);
    const target = url.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : url.toString();
  } catch {
    return raw;
  }
}

/** Parse DuckDuckGo Lite result markup. Exported for tests. */
export function parseSearchResults(html: string, limit = 8): SearchResult[] {
  const links = [...html.matchAll(/<a\b([^>]*)\bclass=['"]result-link['"]([^>]*)>([\s\S]*?)<\/a>/gi)];
  const results: SearchResult[] = [];
  for (const match of links) {
    const hrefMatch = `${match[1]} ${match[2]}`.match(/href=['"]([^'"]+)['"]/i);
    if (!hrefMatch) continue;
    const url = unwrapResultURL(hrefMatch[1]!);
    const title = decodeEntities(match[3]!);
    const tail = html.slice(match.index! + match[0].length);
    const snippetMatch = tail.match(/<td\b[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
    results.push({ title, url, snippet: snippetMatch ? decodeEntities(snippetMatch[1]!) : "" });
    if (results.length >= limit) break;
  }
  return results;
}

function renderResults(query: string, results: SearchResult[]): string {
  if (!results.length) return `No web results found for "${query}".`;
  return results
    .map((result, index) => {
      const snippet = result.snippet ? `\n  ${result.snippet}` : "";
      return `${index + 1}. ${result.title}\n   ${result.url}${snippet}`;
    })
    .join("\n\n");
}

export const websearchTool: ToolDefinition = {
  name: "websearch",
  title: "Search the web",
  description:
    "Search the web and return titles, URLs and snippets. Use it for current documentation, library versions, news and facts you do not know. Follow up with webfetch to read a result in full.",
  kind: "network",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Search query" },
      limit: { type: "number", description: "Maximum number of results (default 8, max 20)" },
    },
    required: ["query"],
  },
  async execute(input, ctx) {
    const query = requireString(input, "query");
    const limit = Math.min(Math.max(optionalNumber(input, "limit") ?? 8, 1), 20);
    const endpoint = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
    ctx.progress(`Searching: ${query}`);
    const response = await fetch(endpoint, {
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(25_000)]),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; YourCode/0.1; +https://yourcode.dev)",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!response.ok) throw new Error(`Web search failed: HTTP ${response.status} ${response.statusText}`);
    let results = parseSearchResults(await response.text(), limit);

    if (!results.length) {
      // Search engines increasingly serve bot challenges to plain HTTP clients.
      // Fall back to the real browser session, which renders those pages.
      ctx.progress("Search page blocked direct fetch; retrying in browser");
      await browserNavigate(endpoint);
      const raw = (await browserEvaluate(
        `Array.from(document.querySelectorAll('a.result-link')).slice(0, ${limit}).map(a => {
          const next = a.closest('tr')?.nextElementSibling;
          return { title: (a.innerText || '').trim(), href: a.href, snippet: (next?.querySelector('td.result-snippet')?.innerText || '').trim() };
        })`,
      )) as { title: string; href: string; snippet: string }[];
      results = (Array.isArray(raw) ? raw : [])
        .filter((entry) => entry.title && entry.href)
        .map((entry) => ({ title: entry.title, url: unwrapResultURL(entry.href), snippet: entry.snippet }));
    }

    let provider = "duckduckgo";

    if (!results.length) {
      ctx.progress("Web engines unavailable; falling back to Wikipedia search");
      const wikiURL = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${limit}`;
      const wikiResponse = await fetch(wikiURL, {
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
        headers: { "User-Agent": "YourCode/0.1 (+https://yourcode.dev)" },
      });
      if (wikiResponse.ok) {
        const data = (await wikiResponse.json()) as {
          query?: { search?: { title: string; snippet: string }[] };
        };
        results = (data.query?.search ?? []).map((entry) => ({
          title: entry.title,
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.title.replace(/ /g, "_"))}`,
          snippet: decodeEntities(entry.snippet),
        }));
        provider = "wikipedia";
      }
    }

    return {
      title: `Search: ${query}`,
      output: truncateOutput(renderResults(query, results)),
      metadata: { query, count: results.length, provider },
    };
  },
};
