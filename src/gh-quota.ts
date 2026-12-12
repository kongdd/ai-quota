#!/usr/bin/env node
import { runGhQuota } from "./gh-quota-cmd.js";

try {
  await runGhQuota(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`gh-quota: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
