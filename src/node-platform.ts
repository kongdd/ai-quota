import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { defaultLedgerPath } from "./balance-ledger.js";
import { configurePlatform } from "./platform.js";

let writer: ChildProcess | undefined;

configurePlatform({
  saveHistory(provider, timestamp, models) {
    if (!writer?.connected) {
      writer = fork(new URL("./history.js", import.meta.url), [defaultLedgerPath("history.sqlite")], {
        detached: true,
        execArgv: [],
        stdio: "ignore",
      });
      writer.on("error", error => console.warn(`ai-quota: history: ${error.message}`));
      // One writer per CLI process. It drains queued messages after the parent exits.
      writer.unref();
      writer.channel!.unref();
    }
    writer.send({ provider, timestamp, models });
  },
  env: process.env,
  platform: process.platform,
  home: homedir(),
  fetch: (...args) => globalThis.fetch(...args),
  exists: existsSync,
  read: (path) => readFileSync(path, "utf8"),
  write: (path, contents) => writeFileSync(path, contents, { mode: 0o600 }),
  mkdir: (path) => { mkdirSync(path, { recursive: true }); },
  copy: copyFileSync,
  join,
  dirname,
  randomUUID,
});
