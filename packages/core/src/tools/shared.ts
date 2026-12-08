import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { isInside } from "../util/paths.ts";
import { readTextSafe } from "../util/fs.ts";

export const MAX_OUTPUT = 30_000;

export function truncateOutput(input: string, max = MAX_OUTPUT): string {
  if (input.length <= max) return input;
  const omitted = input.length - max;
  return `${input.slice(0, max)}\n\n… output truncated (${omitted} characters omitted). Narrow the command or read the relevant lines directly.`;
}

export function resolveToolPath(directory: string, input: unknown): string {
  const raw = typeof input === "string" ? input : "";
  if (!raw.trim()) throw new Error("path is required");
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(directory, raw);
}

export function insideWorkspace(directory: string, target: string): boolean {
  return isInside(directory, target);
}

export function requireString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.length) throw new Error(`"${key}" must be a non-empty string`);
  return value;
}

export function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.length ? value : undefined;
}

export function optionalNumber(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function optionalBoolean(input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

export function addLineNumbers(content: string, startLine: number): string {
  const lines = content.split("\n");
  const width = String(startLine + lines.length - 1).length;
  return lines
    .map((line, index) => `${String(startLine + index).padStart(width, " ")}| ${line}`)
    .join("\n");
}

export async function readIfExists(target: string): Promise<string | undefined> {
  return readTextSafe(target);
}

export function summarizeDefinition(definition: ToolDefinition): string {
  return definition.title;
}
