import fs from "node:fs/promises";
import path from "node:path";
import { globalPath } from "./util/paths.ts";
import { readTextSafe, writeAtomic } from "./util/fs.ts";
import { createLogger } from "./util/log.ts";

const log = createLogger("snapshot");

interface Entry {
  path: string;
  blob: string;
  existed: boolean;
  at: number;
}

type Index = Record<string, Entry>;

/** Content-addressed-ish snapshots so a session can be reverted. */
export class Snapshots {
  constructor(private readonly root = globalPath("storage", "snapshots")) {}

  private file(sessionID: string): string {
    return path.join(this.root, `${sessionID}.json`);
  }

  private async read(sessionID: string): Promise<Index> {
    const raw = await readTextSafe(this.file(sessionID));
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Index;
    } catch {
      return {};
    }
  }

  async capture(sessionID: string, messageID: string, files: string[]): Promise<void> {
    const index = await this.read(sessionID);
    let changed = false;
    for (const file of files) {
      const key = `${messageID}:${file}`;
      if (index[key]) continue;
      const content = await readTextSafe(file);
      index[key] = {
        path: file,
        blob: content === undefined ? "" : Buffer.from(content, "utf8").toString("base64"),
        existed: content !== undefined,
        at: Date.now(),
      };
      changed = true;
    }
    if (!changed) return;
    await fs.mkdir(this.root, { recursive: true });
    await writeAtomic(this.file(sessionID), JSON.stringify(index));
  }

  /** Restores every captured file, newest first. Returns the number restored. */
  async restore(sessionID: string): Promise<number> {
    const index = await this.read(sessionID);
    const entries = Object.values(index).sort((a, b) => b.at - a.at);
    let restored = 0;
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      try {
        if (entry.existed) {
          await writeAtomic(entry.path, Buffer.from(entry.blob, "base64").toString("utf8"));
        } else {
          await fs.rm(entry.path, { force: true });
        }
        restored++;
      } catch (error) {
        log.warn(`restore failed for ${entry.path}`, String(error));
      }
    }
    await fs.rm(this.file(sessionID), { force: true });
    return restored;
  }

  async count(sessionID: string): Promise<number> {
    return Object.keys(await this.read(sessionID)).length;
  }
}
