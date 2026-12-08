import fs from "node:fs/promises";
import path from "node:path";
import type { ToolDefinition } from "@yourcode/protocol";
import { globalPath } from "../util/paths.ts";
import { readTextSafe, writeAtomic } from "../util/fs.ts";

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface Todo {
  content: string;
  status: TodoStatus;
  activeForm?: string;
}

const todoPath = (sessionID: string) => globalPath("todos", `${sessionID}.json`);

export async function readTodos(sessionID: string): Promise<Todo[]> {
  const raw = await readTextSafe(todoPath(sessionID));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Todo[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeTodos(sessionID: string, todos: Todo[]): Promise<void> {
  await fs.mkdir(path.dirname(todoPath(sessionID)), { recursive: true });
  await writeAtomic(todoPath(sessionID), JSON.stringify(todos, null, 2));
}

export function renderTodos(todos: Todo[]): string {
  if (!todos.length) return "Todo list cleared.";
  const mark = (status: TodoStatus) =>
    status === "completed" ? "[x]" : status === "in_progress" ? "[~]" : status === "cancelled" ? "[-]" : "[ ]";
  const lines = todos.map((todo) => `${mark(todo.status)} ${todo.content}`);
  const remaining = todos.filter((todo) => todo.status === "pending" || todo.status === "in_progress").length;
  lines.push("", `${todos.length - remaining}/${todos.length} complete`);
  return lines.join("\n");
}

export const todoTool: ToolDefinition = {
  name: "todo",
  title: "Update todos",
  description:
    "Replace the session todo list. Use it to track multi-step work: send the full list every time. Keep exactly one item in_progress.",
  kind: "read",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        description: "Full todo list",
        items: {
          type: "object",
          properties: {
            content: { type: "string" },
            status: { type: "string", enum: ["pending", "in_progress", "completed", "cancelled"] },
            activeForm: { type: "string" },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
  async execute(input, ctx) {
    const raw = Array.isArray(input.todos) ? input.todos : [];
    const todos: Todo[] = raw.map((entry) => {
      const item = entry as Record<string, unknown>;
      const status = String(item.status ?? "pending") as TodoStatus;
      return {
        content: String(item.content ?? "").trim(),
        status: ["pending", "in_progress", "completed", "cancelled"].includes(status) ? status : "pending",
        activeForm: typeof item.activeForm === "string" ? item.activeForm : undefined,
      };
    });
    await writeTodos(ctx.sessionID, todos);
    const current = todos.find((todo) => todo.status === "in_progress");
    return {
      title: current ? current.content : `${todos.length} todos`,
      output: renderTodos(todos),
      metadata: { todos },
    };
  },
};
