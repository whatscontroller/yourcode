import fs from "node:fs/promises";
import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { globalPath } from "../util/paths.ts";
import { readTextSafe, writeAtomic } from "../util/fs.ts";
import { optionalNumber, requireString, truncateOutput } from "./shared.ts";

export interface Memory {
  id: string;
  text: string;
  tags: string[];
  createdAt: number;
  hits: number;
}

const memoryPath = () => globalPath("memory", "facts.json");

export async function loadMemories(): Promise<Memory[]> {
  const raw = await readTextSafe(memoryPath());
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Memory[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveMemories(memories: Memory[]): Promise<void> {
  await fs.mkdir(path.dirname(memoryPath()), { recursive: true });
  await writeAtomic(memoryPath(), JSON.stringify(memories, null, 2));
}

export function renderMemories(memories: Memory[]): string {
  if (!memories.length) return "No memories stored.";
  return memories
    .map((memory) => `- [${memory.id}] ${memory.text}${memory.tags.length ? `  (${memory.tags.join(", ")})` : ""}`)
    .join("\n");
}

export const memoryTool: ToolDefinition = {
  name: "memory",
  title: "Remember / recall",
  description:
    "Persistent memory across sessions on this machine. Use action 'add' to remember a durable fact, preference or decision; 'search' to recall it; 'list' to show everything; 'remove' to forget by id. The agent is also shown the most relevant memories at the start of each turn.",
  kind: "read",
  readOnly: false,
  planSafe: false,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "search", "list", "remove"], description: "Operation" },
      text: { type: "string", description: "Fact to remember (for add) or query (for search)" },
      tags: { type: "array", items: { type: "string" }, description: "Optional tags" },
      id: { type: "string", description: "Memory id (for remove)" },
      limit: { type: "number", description: "Maximum results for search/list (default 10)" },
    },
    required: ["action"],
  },
  async execute(input, ctx) {
    const action = requireString(input, "action").toLowerCase();
    const memories = await loadMemories();
    const limit = Math.min(Math.max(optionalNumber(input, "limit") ?? 10, 1), 50);

    if (action === "add") {
      const text = requireString(input, "text");
      const tags = Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter(Boolean) : [];
      const memory: Memory = {
        id: `mem_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        text,
        tags,
        createdAt: Date.now(),
        hits: 0,
      };
      memories.push(memory);
      await saveMemories(memories);
      return { title: "Memory saved", output: `Saved [${memory.id}] ${memory.text}`, metadata: { id: memory.id } };
    }

    if (action === "search") {
      const query = requireString(input, "text").toLowerCase();
      const terms = query.split(/\s+/).filter(Boolean);
      const scored = memories
        .map((memory) => {
          const haystack = `${memory.text} ${memory.tags.join(" ")}`.toLowerCase();
          const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
          return { memory, score };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || b.memory.createdAt - a.memory.createdAt)
        .slice(0, limit);
      const found = scored.map((entry) => entry.memory);
      found.forEach((memory) => memory.hits++);
      if (found.length) await saveMemories(memories);
      return {
        title: `Memories matching "${query}"`,
        output: truncateOutput(renderMemories(found)),
        metadata: { count: found.length },
      };
    }

    if (action === "remove") {
      const id = requireString(input, "id");
      const remaining = memories.filter((memory) => memory.id !== id);
      if (remaining.length === memories.length) return { title: "No such memory", output: `No memory with id ${id}.` };
      await saveMemories(remaining);
      return { title: "Memory removed", output: `Forgot [${id}].` };
    }

    if (action === "list") {
      const recent = [...memories].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
      return {
        title: "Stored memories",
        output: truncateOutput(renderMemories(recent)),
        metadata: { count: memories.length },
      };
    }

    throw new Error(`Unknown memory action: ${action}`);
  },
};

/** Most relevant memories for prompt context (no side effects). */
export async function recallMemories(limit = 5): Promise<Memory[]> {
  const memories = await loadMemories();
  return memories
    .sort((a, b) => b.hits - a.hits || b.createdAt - a.createdAt)
    .slice(0, limit);
}
