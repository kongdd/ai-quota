import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Provider, QuotaModelSnapshot } from "./query.js";

const path = process.argv[2]!;

function openHistory() {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    // Serialize schema creation on concurrent first use. Each later INSERT is atomic.
    db.exec(`
      PRAGMA busy_timeout = 60000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS quota_history (
        id INTEGER PRIMARY KEY,
        provider TEXT NOT NULL,
        queried_at INTEGER NOT NULL,
        models TEXT NOT NULL CHECK (json_array_length(models) > 0)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS quota_provider_time ON quota_history(provider, queried_at);
      COMMIT;
    `);
    return db.prepare("INSERT INTO quota_history(provider, queried_at, models) VALUES (?, ?, ?)");
  } catch (error) {
    db.close();
    throw error;
  }
}

interface Sample {
  provider: Provider;
  timestamp: number;
  models: QuotaModelSnapshot[];
}

let insert: ReturnType<typeof openHistory> | undefined;
process.on("message", ({ provider, timestamp, models }: Sample) => {
  try {
    insert ??= openHistory();
    insert.run(provider, timestamp, JSON.stringify(models));
  } catch (error) {
    appendFileSync(`${path}.log`, `${new Date().toISOString()} ${provider}: ${String(error)}\n`, { mode: 0o600 });
  }
});
