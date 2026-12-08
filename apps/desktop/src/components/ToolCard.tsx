import React, { useState } from "react";
import type { ToolPart } from "@yourcode/protocol";
import { diffLines } from "../lib/highlight";
import { duration, toolKind, toolTitle } from "../lib/format";
import { Bolt, ChevronDown, ChevronRight, Cpu, File, Grid, Monitor, Search, Terminal, Wrench } from "./Icons";

const KIND_ICON: Record<string, React.ReactNode> = {
  read: <Search size={14} />,
  edit: <File size={14} />,
  command: <Terminal size={14} />,
  network: <Bolt size={14} />,
  app: <Grid size={14} />,
  computer: <Monitor size={14} />,
  task: <Cpu size={14} />,
  other: <Wrench size={14} />,
};

const STATUS_LABEL: Record<string, string> = {
  pending: "queued",
  running: "running",
  completed: "done",
  error: "failed",
  denied: "denied",
  "awaiting-approval": "needs you",
};

export function ToolCard({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(Boolean(part.state.status === "completed" && part.state.metadata?.diff));
  const kind = toolKind(part.name);
  const state = part.state;
  const title = part.title || toolTitle(part.name, part.input);
  const isDiff = state.status === "completed" && typeof state.metadata?.diff === "string";
  const output = state.status === "completed" ? state.output : state.status === "error" ? state.error : "";
  const canExpand = Boolean(output || isDiff);
  const elapsed = state.status === "completed" ? duration(state.ended - state.started) : undefined;
  const metadata = (state.status === "completed" ? (state.metadata ?? {}) : {}) as Record<string, unknown>;

  return (
    <div className={`tool-card ${state.status}`}>
      <button className="tool-head" onClick={() => canExpand && setOpen(!open)} disabled={!canExpand}>
        <span className={`tool-icon kind-${kind}`}>{KIND_ICON[kind] ?? KIND_ICON.other}</span>
        <span className="tool-name">{part.name}</span>
        <span className={`tool-title ${kind === "command" ? "mono" : ""}`}>{title}</span>
        <span className="tool-spacer" />
        {typeof metadata.added === "number" && (
          <span className="diff-stat">
            <span className="plus">+{metadata.added}</span>
            <span className="minus">-{(metadata.removed as number) ?? 0}</span>
          </span>
        )}
        <span className={`status-chip ${state.status}`}>
          {state.status === "running" && <span className="pulse-dot" />}
          {STATUS_LABEL[state.status] ?? state.status}
          {elapsed && state.status === "completed" ? ` · ${elapsed}` : ""}
        </span>
        {canExpand && <span className="tool-chevron">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>}
      </button>

      {open && canExpand && (
        <div className="tool-body">
          {isDiff ? (
            <div className="diff">
              {diffLines(state.metadata?.diff as string).map((line, index) => (
                <div key={index} className={`diff-line ${line.kind}`}>
                  {line.text}
                </div>
              ))}
            </div>
          ) : (
            <pre className="tool-output">{output}</pre>
          )}
        </div>
      )}

      {state.status === "denied" && (
        <div className="tool-note">{state.reason ?? "The user declined this action."}</div>
      )}
    </div>
  );
}
