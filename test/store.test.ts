import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { BotStore, SessionStore } from "@yourcode/core";
import { sandbox, waitFor } from "./helpers.ts";

test("SessionStore persists sessions and messages to disk", async () => {
  const box = await sandbox();
  try {
    const store = new SessionStore();
    const session = await store.create({ directory: box.project, title: "Disk test", agent: "build", model: "mock/yourcode-1" });
    assert.match(session.id, /^ses_/);
    store.update(session.id, { title: "Renamed" });
    await store.persist(session.id);

    const fresh = new SessionStore();
    const loaded = await fresh.get(box.project, session.id);
    assert.equal(loaded?.title, "Renamed");

    const listed = await fresh.list(box.project);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, session.id);

    await fresh.delete(box.project, session.id);
    assert.equal(await fresh.get(box.project, session.id), undefined);
    assert.deepEqual(await fresh.list(box.project), []);
  } finally {
    await box.cleanup();
  }
});

test("sessions are scoped to their project directory", async () => {
  const box = await sandbox();
  try {
    const store = new SessionStore();
    const session = await store.create({ directory: box.project, title: "Only here" });
    const other = path.join(box.root, "other-project");
    await fs.mkdir(other, { recursive: true });
    assert.deepEqual(await store.list(other), []);
    assert.equal(await store.get(other, session.id), undefined);
  } finally {
    await box.cleanup();
  }
});

test("BotStore creates a roster with per-bot personality, model and threads", async () => {
  const box = await sandbox();
  try {
    const store = new BotStore();
    const bot = await store.create({
      name: "Nova",
      handle: "nova",
      personality: "You are precise.",
      model: "mock/yourcode-1",
      provider: "mock",
      agent: "build",
    });
    assert.match(bot.id, /^bot_/);
    assert.equal(bot.handle, "nova");
    assert.ok((await store.list()).some((entry) => entry.id === bot.id));

    const thread = await store.createThread({ botID: bot.id, sessionID: "ses_1", title: "First" });
    assert.equal(thread.botID, bot.id);
    assert.equal((await store.threads(bot.id)).length, 1);

    await store.updateThread(thread.id, { title: "Renamed thread" });
    await store.update(bot.id, { tagline: "Ships the change." });
    await store.persist();

    const fresh = new BotStore();
    assert.equal((await fresh.get(bot.id))?.tagline, "Ships the change.");
    assert.equal((await fresh.getThread(thread.id))?.title, "Renamed thread");

    await fresh.removeThread(thread.id);
    assert.equal(await fresh.getThread(thread.id), undefined);
    await fresh.remove(bot.id);
    assert.equal(await fresh.get(bot.id), undefined);
  } finally {
    await box.cleanup();
  }
});

test("a new bot is seeded with a usable default personality", async () => {
  const box = await sandbox();
  try {
    const bot = await box.app.createBot({ name: "Nova" });
    assert.equal(bot.name, "Nova");
    assert.ok(bot.personality.length > 10, "personality is populated");
    assert.ok(bot.model.includes("/"), "model is provider-qualified");
    assert.ok(bot.emoji, "an emoji is assigned");
    assert.ok(bot.color >= 1 && bot.color <= 8, "colour slot is assigned");
  } finally {
    await box.cleanup();
  }
});

test("ensureThread is idempotent and links a session", async () => {
  const box = await sandbox();
  try {
    const bot = await box.app.createBot({ name: "Rook" });
    const first = await box.app.ensureThread(bot.id);
    const second = await box.app.ensureThread(bot.id);
    assert.equal(first.thread.id, second.thread.id);
    assert.equal(first.session.id, second.session.id);
    assert.equal(second.session.threadID, first.thread.id);
    assert.equal(second.session.botID, bot.id);
  } finally {
    await box.cleanup();
  }
});

test("botPrompt uses the bot model and names the thread after the first message", async () => {
  const box = await sandbox();
  try {
    const bot = await box.app.createBot({ name: "Ada", model: "mock/yourcode-1", agent: "build" });
    const thread = await box.app.createThread(bot.id, "New thread");
    const result = await box.app.botPrompt(bot.id, { text: "add a retry helper", threadID: thread.id });

    assert.equal(result.session.title, "Add a retry helper");
    assert.equal(result.session.model, "mock/yourcode-1");
    assert.ok(result.messages.length >= 2);
    assert.equal((await box.app.thread(thread.id))?.title, "Add a retry helper");
  } finally {
    await box.cleanup();
  }
});

test("deleting a thread deletes its backing session", async () => {
  const box = await sandbox();
  try {
    const bot = await box.app.createBot({ name: "Pip" });
    const thread = await box.app.createThread(bot.id);
    assert.ok(await box.app.getSession(thread.sessionID));
    assert.equal(await box.app.deleteThread(thread.id), true);
    await waitFor(async () => !(await box.app.getSession(thread.sessionID)), 2000, "session removal");
    assert.equal(await box.app.thread(thread.id), undefined);
  } finally {
    await box.cleanup();
  }
});

test("session export/import round-trips messages with a fresh id", async () => {
  const box = await sandbox();
  try {
    const store = box.app.store;
    const session = await store.create({ directory: box.project, title: "Exportable" });
    await store.update(session.id, { status: "idle" });
    const exported = await store.export(box.project, session.id);
    assert.equal(exported.format, "yourcode-session");
    assert.equal(exported.version, 1);
    assert.equal(exported.session.id, session.id);

    const imported = await store.import(box.project, exported);
    assert.notEqual(imported.id, session.id, "import assigns a fresh id by default");
    assert.match(imported.title, /imported/);
    assert.equal(imported.status, "idle");
    const loaded = await store.load(box.project, imported.id);
    assert.ok(loaded);
    assert.equal(loaded!.messages.length, exported.messages.length);
  } finally {
    await box.cleanup();
  }
});

test("normaliseExport validates format, version and shape", async () => {
  const { normaliseExport } = await import("@yourcode/core");
  assert.throws(() => normaliseExport(null), /expected an object/i);
  assert.throws(() => normaliseExport({ format: "other", version: 1 }), /unknown format/i);
  assert.throws(() => normaliseExport({ format: "yourcode-session", version: 2 }), /unsupported/i);
  assert.throws(
    () => normaliseExport({ format: "yourcode-session", version: 1, session: {} }),
    /messages must be an array/i,
  );
  const ok = normaliseExport({ format: "yourcode-session", version: 1, session: { id: "ses_x" }, messages: [] });
  assert.equal(ok.version, 1);
  assert.ok(ok.exportedAt > 0);
});

test("share links round-trip with integrity verification", async () => {
  const {
    SHARE_PREFIX,
    createShareLink,
    parseShareLink,
    shareURL,
    markShared,
  } = await import("@yourcode/core");
  const envelope = {
    format: "yourcode-session" as const,
    version: 1,
    exportedAt: Date.now(),
    session: { id: "ses_share", title: "Shared" } as never,
    messages: [],
  };
  const link = createShareLink(envelope);
  assert.ok(link.startsWith(SHARE_PREFIX));
  const decoded = parseShareLink(link);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.envelope.session.title, "Shared");
  assert.match(shareURL(link), /^https:\/\/yourcode\.dev\/s\//);

  // Tampering with the payload must fail checksum verification.
  const parts = link.slice(SHARE_PREFIX.length).split(".");
  const tampered = `${SHARE_PREFIX}${parts[0]}.${parts[1]}X.${parts[2]}`;
  assert.throws(() => parseShareLink(tampered), /checksum/i);
  assert.throws(() => parseShareLink("not a link"), /not a yourcode/i);

  const shared = markShared({ id: "ses_share" } as never, "https://x/s/1");
  assert.equal(shared.share?.url, "https://x/s/1");
  assert.ok(shared.share!.at > 0);
});
