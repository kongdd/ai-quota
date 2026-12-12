import { parseArgs } from "node:util";
import { dim, fmtTime, renderReport, usageMeter } from "./format.js";
import { ghApi, GhApiError } from "./gh-api.js";
import { queryActions, queryViewer } from "./provider/github-actions.js";
import { parseCopilotUsage, type CopilotUsage } from "./provider/github-copilot.js";
import { watchQuota } from "./watch.js";

const HELP = `gh-quota — GitHub Copilot and Actions quotas for your gh account and organizations

Usage: gh-quota [options]
       ai-quota actions [options]

  -p, --account <NAME>   Filter by login or organization (repeatable or comma-separated)
  -w, --watch            Refresh in place every 60s
  -i, --interval <TIME>  Refresh every 30, 30s, 1m, etc. (implies --watch)
      --compact, --wide  Force vertical or horizontal layout
  -h, --help             Show this help

Personal billing requires: gh auth refresh -h github.com -s user
`;

type Rows = Awaited<ReturnType<typeof queryActions>>;

async function copilotBlock(now: number, compact: boolean | undefined, api: typeof ghApi) {
  try {
    const data: CopilotUsage | null = JSON.parse(await api("copilot_internal/user"));
    return renderReport([parseCopilotUsage(data)], now, undefined, compact);
  } catch (error) {
    return `${fmtTime(now)}\n  gh-copilot  ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function renderActions(rows: Rows, now: Date, compact?: boolean): string {
  const width = Math.max(...rows.map(row => row.account.length));
  const narrow = compact ?? (process.stdout.columns ?? 80) < width + 42;
  const month = now.toISOString().slice(0, 7);
  const lines = [dim(`GitHub Actions · ${month} UTC · % used · remaining (est.)`)];
  for (const row of rows) {
    const name = narrow ? row.account : row.account.padEnd(width);
    if ("error" in row) {
      lines.push(`  ${name}${narrow ? "\n    " : "  "}${row.error}`);
      continue;
    }
    const meter = usageMeter(100 * row.remaining / row.limit);
    const plan = dim(row.plan.padEnd(4));
    const minutes = `${String(row.linuxMinutes).padStart(4)} / ${row.totalMinutes} min`;
    const head = `  ${name}  ${plan}  ${meter}`;
    lines.push(`${head}${narrow ? "\n    " : "  "}${minutes}`);
  }
  return lines.join("\n");
}

interface FrameOptions {
  accounts?: string[];
  compact?: boolean;
  watch?: boolean;
}

export async function queryGhFrame({ accounts, compact, watch }: FrameOptions, api = ghApi) {
  const interactive = process.stdout.isTTY && process.env.TERM !== "dumb";
  const now = new Date();
  let pending = accounts ? "GitHub" : "Copilot + Actions";
  let count = "";
  const showProgress = () => {
    if (!interactive) return;
    const label = process.stdout.columns < 36 ? "Querying" : `Querying ${pending}`;
    process.stdout.write(`\r\x1b[2K${dim(label + "…" + count)}`);
  };
  const clearProgress = () => {
    if (interactive) process.stdout.write("\r\x1b[2K");
  };
  const onProgress = (done: number, total: number) => {
    count = ` ${done}/${total}`;
    showProgress();
  };

  showProgress();
  try {
    const currentUser = queryViewer(api);
    const first = async () => {
      if (accounts) {
        const { login } = await currentUser;
        if (!accounts.some(name => name.toLowerCase() === login.toLowerCase())) {
          pending = "GitHub Actions";
          return `${fmtTime(now.getTime())}\n`;
        }
      }
      const block = await copilotBlock(now.getTime(), compact, api);
      const header = `${block}\n\n`;
      pending = "GitHub Actions";
      if (!interactive || watch) return header;
      // 单次查询先显示 Copilot，watch 必须整帧重画。
      clearProgress();
      process.stdout.write(header);
      showProgress();
      return "";
    };
    const [header, actions] = await Promise.allSettled([
      first(), queryActions({ now, accounts, currentUser, onProgress }, api),
    ]);
    if (actions.status === "rejected") {
      if (!(actions.reason instanceof GhApiError)) throw actions.reason;
      const prefix = header.status === "fulfilled" ? header.value : `${fmtTime(now.getTime())}\n`;
      return { body: `${prefix}GitHub Actions: ${actions.reason.message}`, retryable: true };
    }
    if (header.status === "rejected") throw header.reason;
    const rows = actions.value;
    const body = header.value + renderActions(rows, now, compact);
    return { body, retryable: rows.every(row => "error" in row) };
  } finally {
    clearProgress();
  }
}

export async function runGhQuota(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: {
    account: { type: "string", short: "p", multiple: true },
    watch: { type: "boolean", short: "w" },
    interval: { type: "string", short: "i" },
    compact: { type: "boolean" },
    wide: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const accounts = values.account?.flatMap(s => s.split(",").map(name => name.trim()));
  const compact = values.compact ? true : values.wide ? false : undefined;
  const watch = values.watch || values.interval !== undefined;
  const refresh = () => queryGhFrame({ accounts, compact, watch });
  if (watch) return watchQuota(values.interval ?? "60", refresh);
  const { body, retryable } = await refresh();
  process.stdout.write(`${body}\n`);
  if (retryable) process.exitCode = 1;
}
