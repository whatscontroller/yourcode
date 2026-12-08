import crypto from "node:crypto";
import type { Session } from "@yourcode/protocol";
import type { SessionExport } from "./store.ts";
import { normaliseExport } from "./store.ts";

export const SHARE_PREFIX = "yourcode://share/";

/** Encode binary as base64url without padding. */
export function base64urlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function base64urlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

/**
 * Create a self-contained share link from a session export.
 * Format: yourcode://share/<version>.<payload>.<checksum>
 * The payload is base64url(JSON); the checksum is an 8-hex-char SHA-256 prefix
 * that detects accidental corruption or tampering.
 */
export function createShareLink(envelope: SessionExport): string {
  const normalised = normaliseExport(envelope);
  const payload = base64urlEncode(JSON.stringify(normalised));
  const checksum = crypto.createHash("sha256").update(payload).digest("hex").slice(0, 8);
  return `${SHARE_PREFIX}1.${payload}.${checksum}`;
}

export interface DecodedShare {
  envelope: SessionExport;
  valid: boolean;
}

/** Parse and verify a share link. Always returns the envelope if parseable, with a validity flag. */
export function parseShareLink(link: string): DecodedShare {
  if (!link.startsWith(SHARE_PREFIX)) throw new Error("Not a YourCode share link");
  const body = link.slice(SHARE_PREFIX.length);
  const [version, payload, checksum, extra] = body.split(".");
  if (extra !== undefined || !version || !payload || !checksum) throw new Error("Malformed share link");
  if (version !== "1") throw new Error(`Unsupported share link version: ${version}`);
  const expected = crypto.createHash("sha256").update(payload).digest("hex").slice(0, 8);
  const valid = checksum === expected;
  if (!valid) throw new Error("Share link checksum mismatch — the link is corrupted or was altered");
  let envelope: SessionExport;
  try {
    envelope = normaliseExport(JSON.parse(base64urlDecode(payload).toString("utf8")));
  } catch (error) {
    throw new Error(`Invalid share payload: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { envelope, valid };
}

/** Build the public share URL that would be shown in a browser. */
export function shareURL(link: string, base = "https://yourcode.dev"): string {
  return `${base.replace(/\/$/, "")}/s/${link.slice(SHARE_PREFIX.length)}`;
}

/** Mark a session as shared. */
export function markShared(session: Session, url: string): Session {
  return { ...session, share: { url, at: Date.now() } };
}
