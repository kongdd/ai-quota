import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout } from "node:timers/promises";

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "ai-quota-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "ai-quota");
  const node = (...args) => execFileSync(process.execPath, args, {
    env: { XDG_CONFIG_HOME: root }, encoding: "utf8", timeout: 5000,
  });
  return { dir, node };
}

test("budget reads defaults and saved caps without querying or writing history", t => {
  const { dir, node } = sandbox(t);
  const budget = (...args) => node("dist/cli.js", "budget", ...args);
  assert.match(budget(), /deepseek-api: daily 7, weekly 35, monthly 70 CNY/);
  assert.equal(existsSync(dir), false);
  budget("-w", "40");
  assert.match(budget(), /weekly 40/);
  assert.equal(existsSync(join(dir, "history.sqlite")), false);
});

test("queries exit under a write lock; only nonempty successes are appended", async t => {
  const { dir, node } = sandbox(t);
  mkdirSync(dir);
  const db = new DatabaseSync(join(dir, "history.sqlite"));
  t.after(() => db.close());
  db.exec("BEGIN IMMEDIATE");
  const query = () => node("--input-type=module", "-e", `
    import './dist/node-platform.js';
    import { runQuotaQuery } from './dist/query.js';
    const runners = {
      'deepseek-api': async () => [{ model_name: 'deepseek', balance: { amount: 0, currency: 'CNY' } }],
      openai: async () => [{ model_name: 'codex', interval: { remaining_percent: 0, end_time: 1000 } }],
      kimi: async () => [],
      minimax: async () => { throw Error('offline'); },
    };
    await runQuotaQuery(Object.keys(runners), {}, runners);
  `);
  query();
  query();
  db.exec("COMMIT");
  for (let i = 0; i < 100; i++) {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='quota_history'").get() &&
        db.prepare("SELECT count(*) AS n FROM quota_history").get().n >= 4) break;
    await setTimeout(50);
  }
  const rows = db.prepare("SELECT provider, models FROM quota_history ORDER BY provider").all();
  assert.deepEqual(rows.map(r => r.provider), ["deepseek-api", "deepseek-api", "openai", "openai"]);
  assert.equal(JSON.parse(rows[0].models)[0].balance.amount, 0);
  assert.equal(JSON.parse(rows[2].models)[0].windows.short.remainingPercent, 0);
});
