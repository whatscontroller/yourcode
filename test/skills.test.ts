import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { loadSkills, parseSkillFrontmatter, renderSkillIndex, systemPrompt } from "@yourcode/core";
import { sandbox } from "./helpers.ts";

function skillMarkdown(name: string, description: string, body = "Body text."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

test("parseSkillFrontmatter reads name, description and nested metadata", () => {
  const { metadata, body } = parseSkillFrontmatter(
    `---\nname: analysis-toolkit\ndescription: Deterministic analysis\nmetadata:\n  origin: ECC\n---\n\nInstructions here.\n`,
  );
  assert.equal(metadata.name, "analysis-toolkit");
  assert.equal(metadata.description, "Deterministic analysis");
  assert.deepEqual(metadata.metadata, { origin: "ECC" });
  assert.equal(body, "Instructions here.");
});

test("parseSkillFrontmatter tolerates a missing frontmatter block", () => {
  const { metadata, body } = parseSkillFrontmatter("No frontmatter here.");
  assert.deepEqual(metadata, {});
  assert.equal(body, "No frontmatter here.");
});

test("loadSkills discovers project skills and falls back to the directory name", async () => {
  const box = await sandbox();
  try {
    const dir = path.join(box.project, ".yourcode", "skills", "notes");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), skillMarkdown("notes", "Take notes"));

    const skills = await loadSkills(box.project);
    const project = skills.find((skill) => skill.id === "notes");
    assert.ok(project);
    assert.equal(project.name, "notes");
    assert.equal(project.description, "Take notes");
    assert.equal(project.scope, "project");
    assert.ok(project.path.endsWith(path.join("notes", "SKILL.md")));
  } finally {
    await box.cleanup();
  }
});

test("loadSkills ignores directories without a SKILL.md and hidden folders", async () => {
  const box = await sandbox();
  try {
    const root = path.join(box.project, ".yourcode", "skills");
    await fs.mkdir(path.join(root, "empty"), { recursive: true });
    await fs.mkdir(path.join(root, ".hidden"), { recursive: true });
    await fs.writeFile(path.join(root, ".hidden", "SKILL.md"), skillMarkdown("hidden", "Nope"));

    const skills = await loadSkills(box.project);
    assert.equal(skills.some((skill) => skill.id === "empty"), false);
    assert.equal(skills.some((skill) => skill.id === "hidden"), false);
  } finally {
    await box.cleanup();
  }
});

test("project skills override a global skill with the same id", async () => {
  const box = await sandbox();
  try {
    const globalDir = path.join(box.home, "skills", "shared");
    const projectDir = path.join(box.project, ".yourcode", "skills", "shared");
    await fs.mkdir(globalDir, { recursive: true });
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(globalDir, "SKILL.md"), skillMarkdown("shared", "Global version"));
    await fs.writeFile(path.join(projectDir, "SKILL.md"), skillMarkdown("shared", "Project version"));

    const skills = await loadSkills(box.project);
    const shared = skills.filter((skill) => skill.id === "shared");
    assert.equal(shared.length, 1);
    assert.equal(shared[0]!.description, "Project version");
    assert.equal(shared[0]!.scope, "project");
  } finally {
    await box.cleanup();
  }
});

test("the analysis-toolkit skill ships bundled with the package", async () => {
  const box = await sandbox();
  try {
    const skills = await loadSkills(box.project);
    const bundled = skills.find((skill) => skill.id === "analysis-toolkit");
    assert.ok(bundled, "analysis-toolkit should ship bundled");
    assert.equal(bundled.scope, "bundled");
    assert.ok(bundled.description.length > 0);
  } finally {
    await box.cleanup();
  }
});

test("renderSkillIndex lists skills and omits the section when there are none", () => {
  assert.equal(renderSkillIndex([]), "");
  const index = renderSkillIndex([
    {
      id: "demo",
      name: "demo",
      description: "A demo skill",
      path: "/tmp/demo/SKILL.md",
      directory: "/tmp/demo",
      scope: "project",
      metadata: {},
    },
  ]);
  assert.match(index, /# Skills/);
  assert.match(index, /`demo` — A demo skill/);
  assert.match(index, /\/tmp\/demo\/SKILL\.md/);
});

test("systemPrompt includes the skill index so the agent can find a skill", async () => {
  const box = await sandbox();
  try {
    const prompt = systemPrompt({
      config: box.app.config,
      agent: { name: "build", mode: "primary" },
      directory: box.project,
      model: "mock/yourcode-1",
      tools: ["read"],
      skills: [
        {
          id: "analysis-toolkit",
          name: "analysis-toolkit",
          description: "Deterministic analysis",
          path: "/tmp/analysis-toolkit/SKILL.md",
          directory: "/tmp/analysis-toolkit",
          scope: "bundled",
          metadata: {},
        },
      ],
    });
    assert.match(prompt, /# Skills/);
    assert.match(prompt, /analysis-toolkit/);
  } finally {
    await box.cleanup();
  }
});
