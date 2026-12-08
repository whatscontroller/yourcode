import React, { useEffect, useRef, useState } from "react";
import type { PermissionReply, PermissionRequest } from "@yourcode/protocol";
import { diffLines } from "../lib/highlight";
import { Shield, X } from "./Icons";

export function ApprovalCard({
  request,
  onResolve,
}: {
  request: PermissionRequest;
  onResolve(reply: PermissionReply, answer?: string): void;
}) {
  const [answer, setAnswer] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const isCommand = request.kind === "command";

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onResolve("reject");
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) onResolve("once");
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onResolve]);

  const submitAnswer = () => {
    if (!answer.trim()) return;
    onResolve("once", answer.trim());
    setAnswer("");
  };

  return (
    <div className="approval" role="dialog" aria-label="Approval needed">
      <div className="approval-head">
        <span className="approval-icon">
          <Shield size={16} />
        </span>
        <div className="approval-heading">
          <div className="approval-title">Approval needed</div>
          <div className="approval-sub">
            {request.kind} · {request.tool}
          </div>
        </div>
        <button className="icon-btn tiny" onClick={() => onResolve("reject")} title="Deny">
          <X size={14} />
        </button>
      </div>

      <div className="approval-body">
        <div className={`approval-command ${isCommand ? "mono" : ""}`}>
          {isCommand ? <span className="prompt-char">$</span> : null}
          <span>{request.title}</span>
        </div>
        {request.description && <div className="approval-desc">{request.description}</div>}

        {request.diff && (
          <div className="diff compact">
            {diffLines(request.diff)
              .slice(0, 14)
              .map((line, index) => (
                <div key={index} className={`diff-line ${line.kind}`}>
                  {line.text}
                </div>
              ))}
          </div>
        )}

        <div className="approval-actions">
          <button className="btn primary" onClick={() => onResolve("once")}>
            Allow once
          </button>
          <button className="btn" onClick={() => onResolve("always")}>
            Always allow
          </button>
          <button className="btn ghost danger-text" onClick={() => onResolve("reject")}>
            Deny
          </button>
          <span className="approval-hint">⌘↩ allow · esc deny</span>
        </div>

        <div className="approval-reply">
          <input
            ref={inputRef}
            value={answer}
            placeholder="Or reply with instructions…"
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitAnswer();
              }
            }}
          />
          <button className="btn small" onClick={submitAnswer} disabled={!answer.trim()}>
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
