import React, { useState } from "react";
import { tokenize } from "../lib/highlight";
import { Check, Copy } from "./Icons";

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|~~[^~]+~~|\[[^\]]+\]\([^)]+\))/g;

function inline(text: string, keyBase: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const position = match.index ?? 0;
    if (position > last) nodes.push(text.slice(last, position));
    const token = match[0];
    const key = `${keyBase}-${index++}`;
    if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      nodes.push(<s key={key}>{token.slice(2, -2)}</s>);
    } else if (token.startsWith("[")) {
      const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
      if (link) {
        nodes.push(
          <a
            key={key}
            href={link[2]}
            onClick={(event) => {
              event.preventDefault();
              if (window.yourcode) void window.yourcode.openExternal(link[2]);
              else window.open(link[2], "_blank");
            }}
          >
            {link[1]}
          </a>,
        );
      }
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = position + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lines = code.split("\n");
  const shown = expanded ? lines : lines.slice(0, 18);
  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span className="codeblock-lang">{lang || "text"}</span>
        <button className="icon-btn tiny" onClick={copy} title="Copy">
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <pre>
        <code>
          {shown.map((line, lineIndex) => (
            <div className="code-line" key={lineIndex}>
              {tokenize(line, lang).map((token, tokenIndex) => (
                <span key={tokenIndex} className={`tok-${token.kind}`}>
                  {token.text}
                </span>
              ))}
            </div>
          ))}
        </code>
      </pre>
      {!expanded && lines.length > 18 && (
        <button className="codeblock-more" onClick={() => setExpanded(true)}>
          Show {lines.length - 18} more lines
        </button>
      )}
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let index = 0;
  let key = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (line.trimStart().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].trimStart().startsWith("```")) {
        code.push(lines[index]);
        index++;
      }
      index++;
      blocks.push(<CodeBlock key={key++} code={code.join("\n")} lang={lang} />);
      continue;
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push(<hr key={key++} />);
      index++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(4, heading[1].length);
      const Tag = (`h${level}` as unknown) as "h1";
      blocks.push(<Tag key={key++}>{inline(heading[2], `h${key}`)}</Tag>);
      index++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index++;
      }
      blocks.push(<blockquote key={key++}>{inline(quote.join(" "), `q${key}`)}</blockquote>);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: { text: string; indent: number }[] = [];
      while (index < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[index])) {
        const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
        if (match) items.push({ text: match[3], indent: match[1].length });
        index++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={key++}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex} style={item.indent > 1 ? { marginLeft: Math.min(24, item.indent * 4) } : undefined}>
              {inline(item.text, `li${key}-${itemIndex}`)}
            </li>
          ))}
        </List>,
      );
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[-: |]+\|\s*$/.test(lines[index + 1] ?? "")) {
      const header = line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        rows.push(lines[index].trim().slice(1, -1).split("|").map((cell) => cell.trim()));
        index++;
      }
      blocks.push(
        <div className="table-wrap" key={key++}>
          <table>
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex}>{inline(cell, `th${cellIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{inline(cell, `td${rowIndex}-${cellIndex}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (!line.trim()) {
      index++;
      continue;
    }

    const paragraph: string[] = [line];
    index++;
    while (index < lines.length) {
      const next = lines[index];
      if (
        !next.trim() ||
        next.trimStart().startsWith("```") ||
        /^#{1,6}\s/.test(next) ||
        /^\s*([-*+]|\d+[.)])\s+/.test(next) ||
        /^\s*>/.test(next)
      ) {
        break;
      }
      paragraph.push(next);
      index++;
    }
    blocks.push(<p key={key++}>{inline(paragraph.join(" "), `p${key}`)}</p>);
  }

  return <div className="markdown">{blocks}</div>;
}
