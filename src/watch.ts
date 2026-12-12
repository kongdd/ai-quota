import { setTimeout as delay } from "node:timers/promises";
import { dim } from "./format.js";

/** 解析 "30" / "30s" / "1m" 形式的间隔字符串，返回毫秒。最小 1s。 */
function parseInterval(s: string): number {
  const m = /^(\d+)\s*(s|m)?$/.exec(s.trim());
  if (!m) throw new Error(`--interval must be a positive number (e.g. 30, 30s, 1m)`);
  const n = Number(m[1]);
  if (n < 1) throw new Error(`--interval must be >= 1s`);
  return n * (m[2] === "m" ? 60_000 : 1_000);
}

/** 把毫秒格式化为 "30s" / "2m" / "1m30s"，给 watch 头展示用。 */
function fmtInterval(ms: number): string {
  const s = Math.round(ms / 1_000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${m}m` : `${m}m${rest}s`;
}

export async function watchQuota(
  interval: string,
  refresh: () => Promise<{ body: string; retryable: boolean }>,
): Promise<void> {
  const intervalMs = parseInterval(interval);
  const isTty = !!process.stdout.isTTY;
  let lastLines = 0;
  // 退避：retryable 错误时把下次间隔翻倍，连续失败最多到 5 分钟；下一次成功重置
  const maxBackoffMs = 5 * 60_000;
  let failures = 0;

  const hint = (ms: number) =>
    dim(`watch · refresh every ${fmtInterval(ms)} · Ctrl+C to stop`);

  // TTY：光标倒带 + 清行，原位重画；非 TTY（pipe / redirect）：追加模式，历史可保留
  const writeFrame = (body: string) => {
    const out = body.endsWith("\n") ? body : body + "\n";
    if (isTty && lastLines > 0) process.stdout.write(`\x1b[${lastLines}A\x1b[J`);
    process.stdout.write(out);
    lastLines = out.split("\n").length - 1;
  };

  process.on("SIGINT", () => {
    process.stdout.write("\n");
    process.exit(0);
  });
  for (;;) {
    const { body, retryable } = await refresh();
    failures = retryable ? failures + 1 : 0;
    const ms = failures ? Math.min(intervalMs * 2 ** failures, maxBackoffMs) : intervalMs;
    writeFrame(`${hint(ms)}\n${body}`);
    await delay(ms);
  }
}
