import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { globalPath } from "./util/paths.ts";
import { readTextSafe } from "./util/fs.ts";

/**
 * A skill is a directory containing a SKILL.md file with YAML frontmatter:
 *
 *   ---
 *   name: analysis-toolkit
 *   description: One line the agent reads to decide whether to open the skill.
 *   ---
 *
 * The body is the skill itself — instructions, examples, anti-patterns. Skills
 * are additive guidance, not code: the agent reads one only when its
 * description matches the task, so a large library does not bloat every prompt.
 */

export interface Skill {
  /** Directory name, unique within a scope. */
  id: string;
  /** Frontmatter `name`, falling back to the directory name. */
  name: string;
  /** Frontmatter `description`, empty when absent. */
  description: string;
  /** Absolute path to SKILL.md. */
  path: string;
  /** Absolute path to the skill directory. */
  directory: string;
  scope: SkillScope;
  /** Parsed frontmatter beyond name/description. */
  metadata: Record<string, unknown>;
}

export type SkillScope = "bundled" | "global" | "project";

const SKILL_FILE = "SKILL.md";

/** Skills that ship inside the package, resolved relative to this module. */
function bundledSkillsRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");
}

export function globalSkillsRoot(): string {
  return globalPath("skills");
}

export function projectSkillsRoot(directory: string): string {
  return path.join(directory, ".yourcode", "skills");
}

/**
 * Minimal frontmatter reader. Supports the subset a skill needs: `key: value`
 * pairs and one level of nested mapping under a key with an empty value. Values
 * may be quoted. Unknown lines are ignored rather than fatal.
 */
export function parseSkillFrontmatter(input: string): { metadata: Record<string, unknown>; body: string } {
  const normalized = input.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { metadata: {}, body: normalized.trim() };

  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { metadata: {}, body: normalized.trim() };

  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n+/, "").trim();
  const metadata: Record<string, unknown> = {};
  let currentKey: string | undefined;
  let nested: Record<string, string> | undefined;

  for (const line of raw.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indented = /^\s+/.test(line);
    const match = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = rawValue.trim().replace(/^["']|["']$/g, "");

    if (!indented) {
      currentKey = key;
      nested = undefined;
      if (value === "") {
        nested = {};
        metadata[key] = nested;
      } else if (value === "true" || value === "false") {
        metadata[key] = value === "true";
      } else if (/^-?\d+(\.\d+)?$/.test(value)) {
        metadata[key] = Number(value);
      } else {
        metadata[key] = value;
      }
    } else if (nested && currentKey) {
      nested[key] = value;
      metadata[currentKey] = nested;
    }
  }

  return { metadata, body };
}

async function readSkillDirectory(directory: string, id: string, scope: SkillScope): Promise<Skill | undefined> {
  const file = path.join(directory, SKILL_FILE);
  const content = await readTextSafe(file);
  if (content === undefined) return undefined;

  const { metadata, body } = parseSkillFrontmatter(content);
  const name = typeof metadata.name === "string" && metadata.name.trim() ? metadata.name.trim() : id;
  const description = typeof metadata.description === "string" ? metadata.description.trim() : "";

  return { id, name, description, path: file, directory, scope, metadata };
}

async function readScope(root: string, scope: SkillScope): Promise<Skill[]> {
  let entries: string[] = [];
  try {
    entries = await fs.readdir(root);
  } catch {
    return [];
  }

  const out: Skill[] = [];
  for (const entry of entries.sort()) {
    if (entry.startsWith(".") || entry.startsWith("_")) continue;
    const directory = path.join(root, entry);
    const stat = await fs.stat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) continue;
    const skill = await readSkillDirectory(directory, entry, scope);
    if (skill) out.push(skill);
  }
  return out;
}

/**
 * Loads every skill visible to a project: bundled skills that ship with the
 * package, then global ones in ~/.yourcode/skills, then project ones in
 * .yourcode/skills. Later scopes win on an id collision, so a project can
 * override a bundled skill without editing the package.
 */
export async function loadSkills(directory: string): Promise<Skill[]> {
  const scopes: { root: string; scope: SkillScope }[] = [
    { root: bundledSkillsRoot(), scope: "bundled" },
    { root: globalSkillsRoot(), scope: "global" },
    { root: projectSkillsRoot(directory), scope: "project" },
  ];

  const byId = new Map<string, Skill>();
  for (const { root, scope } of scopes) {
    for (const skill of await readScope(root, scope)) {
      byId.set(skill.id, skill);
    }
  }

  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Renders the skill index for the system prompt. Only the name and description
 * are included — the body is read on demand, so an agent pays for a skill only
 * when it decides the skill applies.
 */
export function renderSkillIndex(skills: Skill[]): string {
  if (!skills.length) return "";
  const lines = skills.map(
    (skill) =>
      `- \`${skill.name}\`${skill.description ? ` — ${skill.description}` : ""}\n  Instructions: \`${skill.path}\``,
  );
  return [
    "# Skills",
    "",
    "These skills are available. When one matches the task at hand, read its SKILL.md file first and follow it. Read only the skills you need.",
    "",
    ...lines,
  ].join("\n");
}
