import type { ToolDefinition } from "@yourcode/protocol";
import { optionalString, requireString, truncateOutput } from "./shared.ts";

export const taskTool: ToolDefinition = {
  name: "task",
  title: "Run subagent",
  description:
    "Launch one subagent, or several in parallel, for self-contained search or multi-step work. Each subagent has its own context and returns a single final report. Use 'tasks' with 2-6 independent items to fan out and keep the main context small.",
  kind: "task",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      description: { type: "string", description: "Short (3-6 word) description of the task" },
      prompt: { type: "string", description: "Complete, self-contained instructions for the subagent" },
      agent: { type: "string", description: "Agent to use: explore (read-only, default) or general" },
      tasks: {
        type: "array",
        description: "Parallel tasks; use instead of description/prompt for fan-out",
        items: {
          type: "object",
          properties: {
            description: { type: "string" },
            prompt: { type: "string" },
            agent: { type: "string" },
          },
          required: ["description", "prompt"],
        },
      },
    },
    required: [],
  },
  async execute(input, ctx) {
    if (Array.isArray(input.tasks) && input.tasks.length) {
      const tasks = input.tasks.slice(0, 8).map((entry) => {
        const item = entry as Record<string, unknown>;
        return {
          description: requireString(item, "description"),
          prompt: requireString(item, "prompt"),
          agent: optionalString(item, "agent") ?? optionalString(input, "agent") ?? "explore",
        };
      });
      ctx.progress(`Running ${tasks.length} subagents in parallel`);
      const reports = await Promise.all(
        tasks.map(async (task, index) => {
          const output = await ctx.runSubagent(task);
          return `## ${index + 1}. ${task.description}\n\n${output}`;
        }),
      );
      return {
        title: `${tasks.length} parallel subagents`,
        output: truncateOutput(reports.join("\n\n---\n\n"), 30_000),
        metadata: { count: tasks.length, parallel: true },
      };
    }

    const description = requireString(input, "description");
    const prompt = requireString(input, "prompt");
    const agent = optionalString(input, "agent") ?? "explore";
    ctx.progress(`Subagent (${agent}) started: ${description}`);
    const output = await ctx.runSubagent({ prompt, agent, description });
    return {
      title: description,
      output: truncateOutput(output, 20_000),
      metadata: { agent },
    };
  },
};
