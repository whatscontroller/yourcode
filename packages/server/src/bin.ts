#!/usr/bin/env node
import path from "node:path";
import { createServer } from "./index.ts";

interface Args {
  directory: string;
  port: number;
  hostname: string;
  token?: string;
  staticDir?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { directory: process.cwd(), port: 0, hostname: "127.0.0.1" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" || arg === "-p") args.port = Number(argv[++i] ?? 4096);
    else if (arg === "--hostname" || arg === "--host") args.hostname = argv[++i] ?? "127.0.0.1";
    else if (arg === "--token") args.token = argv[++i];
    else if (arg === "--directory" || arg === "-d") args.directory = path.resolve(argv[++i] ?? process.cwd());
    else if (arg === "--static") args.staticDir = path.resolve(argv[++i] ?? "");
    else if (!arg.startsWith("-")) args.directory = path.resolve(arg);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const running = await createServer({
  directory: args.directory,
  port: args.port,
  hostname: args.hostname,
  token: args.token,
  staticDir: args.staticDir,
});

process.stderr.write(`YourCode server ready: ${running.url} (project: ${running.app.directory})\n`);

const shutdown = async () => {
  await running.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
