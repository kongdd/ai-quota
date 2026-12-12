import { ghApi } from "../gh-api.js";

interface UsageItem {
  product: string;
  sku: string;
  unitType: string;
  repositoryName?: string;
  grossAmount: number;
}

// 只缓存账号、套餐和仓库可见性；账单用量每次实时读取。
const metadataCache = ["--cache", "5m"];
const standardRunner = /^actions (linux( arm| slim)?|windows( arm)?|macos( [34]-core)?)$/i;

// 标准 Linux 运行器每分钟 $0.006；消除浮点误差后只计完整分钟。
function linuxMinutes(usd: number): number {
  return Math.floor((usd + 1e-9) / 0.006);
}

// 只查当月使用标准运行器的仓库，避免逐页下载整个账号的仓库列表。
async function repositoryVisibility(account: string, items: UsageItem[], api: typeof ghApi) {
  const names = new Set<string>();
  for (const item of items) {
    if (item.repositoryName && standardRunner.test(item.sku)) names.add(item.repositoryName.toLowerCase());
  }
  const repos = new Map<string, string>();
  if (!names.size) return repos;

  const fields = [...names].sort().map((name, i) => `r${i}:repository(name:${JSON.stringify(name)}){name visibility}`);
  const query = `{repositoryOwner(login:${JSON.stringify(account)}){${fields.join(" ")}}}`;
  const rows = await api("graphql", "-f", `query=${query}`, ...metadataCache,
    "--jq", ".data.repositoryOwner[] | [.name, .visibility] | @tsv");
  for (const row of rows.split("\n")) {
    const [name, visibility] = row.split("\t");
    if (name && visibility) repos.set(name.toLowerCase(), visibility);
  }
  return repos;
}

function computeCost(items: UsageItem[], repos: Map<string, string>, plan: string) {
  let used = 0;
  for (const item of items) {
    if (item.product === "sandbox" && !/snapshot/i.test(item.sku)) {
      used += item.grossAmount;
      continue;
    }
    if (item.product !== "actions" || item.unitType !== "Minutes" || /self.hosted/i.test(item.sku)) continue;

    // 公共仓库免费用量和套餐抵扣的 netAmount 都可能为 0，需按仓库可见性区分。
    if (standardRunner.test(item.sku)) {
      const visibility = repos.get(item.repositoryName?.toLowerCase() ?? "");
      if (!visibility) throw new Error(`Unknown repository visibility: ${item.repositoryName}`);
      if (visibility === "PUBLIC") continue;
    } else if (plan !== "team") {
      continue; // 只有 Team（及企业）套餐可抵扣大型运行器。
    }
    used += item.grossAmount;
  }
  if (!Number.isFinite(used)) throw new Error("Invalid GitHub billing amount");
  return used;
}

// https://docs.github.com/en/billing/reference/product-usage-included
const allowance = new Map([["free", 12], ["pro", 18], ["team", 18]]);
const userAuth = "gh auth refresh -h github.com -s user";

interface Viewer {
  login: string;
  plan?: { name: string };
}

export async function queryViewer(api = ghApi): Promise<Viewer> {
  return JSON.parse(await api("user", ...metadataCache));
}

async function accountUsage(owner: string, account: string, period: string, api: typeof ghApi) {
  const report = await api(`${owner}/${account}/settings/billing/usage?${period}`);
  const { usageItems }: { usageItems: UsageItem[] } = JSON.parse(report);
  const repos = await repositoryVisibility(account, usageItems, api);
  return { usageItems, repos };
}

async function accountQuota(account: string, viewer: Viewer, period: string, api: typeof ghApi) {
  const personal = account === viewer.login;
  if (personal && !viewer.plan?.name) throw new Error(userAuth);
  const owner = personal ? "users" : "organizations";
  const [plan, { usageItems, repos }] = await Promise.all([
    personal ? viewer.plan?.name : api(`orgs/${account}`, ...metadataCache, "--jq", ".plan.name // empty"),
    accountUsage(owner, account, period, api),
  ]);
  if (!plan) throw new Error("Plan unavailable (check organization permissions)");
  const limit = allowance.get(plan);
  if (!limit) throw new Error(`No individual allowance for plan: ${plan}`);

  const used = computeCost(usageItems, repos, plan);
  const remaining = Math.max(0, limit - used);
  return { account, plan, limit, remaining, linuxMinutes: linuxMinutes(remaining), totalMinutes: linuxMinutes(limit) };
}

interface QueryOptions {
  now: Date;
  accounts?: string[];
  currentUser?: Promise<Viewer>;
  onProgress?: (done: number, total: number) => void;
}

export async function queryActions(options: QueryOptions, api = ghApi) {
  const { now, accounts: selected = [], currentUser, onProgress } = options;
  const names = new Set(selected.map(name => name.toLowerCase()));
  const listOrgs = () => api("user/orgs?per_page=100", ...metadataCache, "--paginate", "--jq", ".[].login");
  const [viewer, orgs] = await Promise.all([currentUser ?? queryViewer(api), names.size === 1 ? undefined : listOrgs()]);
  const logins = orgs ?? (names.has(viewer.login.toLowerCase()) ? "" : await listOrgs());
  const accounts = [viewer.login, ...logins.split("\n").filter(Boolean)];
  const targets = accounts.filter(name => !names.size || names.has(name.toLowerCase()));
  if (names.size && targets.length !== names.size) throw new Error(`Available accounts: ${accounts.join(", ")}`);
  const period = `year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`;
  let done = 0;
  onProgress?.(done, targets.length);
  const rows = await Promise.all(targets.map(async account => {
    try {
      return await accountQuota(account, viewer, period, api);
    } catch (e) {
      return { account, error: e instanceof Error ? e.message : String(e) };
    } finally {
      onProgress?.(++done, targets.length);
    }
  }));
  const rank = (row: typeof rows[number]) => {
    if (row.account === viewer.login) return 0;
    return "plan" in row && row.plan === "team" ? 1 : 2;
  };
  return rows.sort((a, b) => rank(a) - rank(b));
}
