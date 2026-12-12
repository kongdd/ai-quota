import assert from "node:assert/strict";
import { test } from "node:test";
import { queryActions } from "../dist/provider/github-actions.js";
import { GhApiError } from "../dist/gh-api.js";
import { queryGhFrame, renderActions } from "../dist/gh-quota-cmd.js";
import { renderReport } from "../dist/format.js";
import { parseCopilotUsage } from "../dist/provider/github-copilot.js";

const now = new Date("2026-12-31T23:59:59Z");
const linux = { product: "actions", sku: "Actions Linux", unitType: "Minutes", grossAmount: 0.132 };

test("Copilot uses the ai-quota percentage and reset countdown", () => {
  const model = parseCopilotUsage({
    quota_reset_date_utc: "2027-01-01T00:00:00Z",
    quota_snapshots: { premium_interactions: { percent_remaining: 99.8 } },
  });
  const time = Date.parse("2026-12-12T04:31:00Z");
  const report = renderReport([model], time, undefined, false);
  assert.match(report, /gh-copilot.*░{10}.*0%.*19d 19h 29m/);
});

test("watch retains Copilot when Actions discovery fails and recovers on the next refresh", async () => {
  let offline = true;
  const api = async path => {
    if (path === "copilot_internal/user") return JSON.stringify({
      quota_reset_date: "2027-01-01",
      quota_snapshots: { premium_interactions: { percent_remaining: 88 } },
    });
    if (path === "user") return '{"login":"me","plan":{"name":"free"}}';
    if (path.startsWith("user/orgs")) {
      if (offline) throw new GhApiError("HTTP 503");
      return "";
    }
    if (path.includes("/billing/usage")) return '{"usageItems":[]}';
    assert.fail(path);
  };
  const failed = await queryGhFrame({ watch: true }, api);
  assert.equal(failed.retryable, true);
  assert.match(failed.body, /gh-copilot[\s\S]*12%[\s\S]*HTTP 503/);
  offline = false;
  const recovered = await queryGhFrame({ watch: true }, api);
  assert.equal(recovered.retryable, false);
  assert.match(recovered.body, /2000 \/ 2000 min/);
});

test("organization-only selection never requests personal Copilot usage", async () => {
  const calls = [];
  const api = async path => {
    calls.push(path);
    if (path === "user") return '{"login":"me"}';
    if (path.startsWith("user/orgs")) return "TeamA";
    if (path === "orgs/TeamA") return "team";
    if (path.includes("/billing/usage")) return '{"usageItems":[]}';
    assert.fail(path);
  };
  const { body } = await queryGhFrame({ accounts: ["teama"] }, api);
  assert.match(body, /TeamA/);
  assert.doesNotMatch(body, /gh-copilot/);
  assert.ok(!calls.includes("copilot_internal/user"));
  assert.equal(calls.filter(path => path === "user").length, 1);
  await assert.rejects(queryGhFrame({ accounts: ["unknown"], watch: true }, api), /Available accounts/);
});

test("Actions excludes public standard runners and storage, but counts shared compute", async () => {
  const usageItems = [
    { ...linux, repositoryName: "Private" },
    { ...linux, repositoryName: "public", sku: "Actions macOS 3-core" },
    { ...linux, repositoryName: "public", sku: "Actions Linux 4-core", grossAmount: 0.12 },
    { product: "actions", sku: "Actions storage", unitType: "GigabyteHours", grossAmount: 2 },
    { product: "sandbox", sku: "sandbox_memory", grossAmount: 0.03 },
    { product: "sandbox", sku: "sandbox_snapshot", grossAmount: 1 },
  ];
  const [row] = await queryActions({ now, accounts: ["ORG"] }, async (path, ...args) => {
    assert.equal(args.includes("--cache"), !path.includes("/billing/usage"));
    switch (path) {
      case "user": return '{"login":"me"}';
      case "user/orgs?per_page=100":
        assert.ok(args.includes("--paginate"));
        return "org";
      case "orgs/org": return "team";
      case "organizations/org/settings/billing/usage?year=2026&month=12": return JSON.stringify({ usageItems });
      case "graphql":
        assert.match(args[1], /repositoryOwner\(login:"org"\)/);
        assert.equal(args[1].match(/repository\(name:/g).length, 2);
        return "public\tPUBLIC\nprivate\tPRIVATE";
      default: assert.fail(path);
    }
  });
  assert.equal(row.limit, 18);
  assert.equal(row.remaining.toFixed(3), "17.718");
  assert.equal(row.linuxMinutes, 2953);
});

test("Actions isolates permission and visibility failures from empty and exhausted plans", async () => {
  const progress = [];
  const onProgress = (done, total) => progress.push(`${done}/${total}`);
  const [me, denied, missing, empty, full] = await queryActions({ now, onProgress }, async path => {
    if (path === "user") return '{"login":"me"}';
    if (path.startsWith("user/")) return "denied\nmissing\nempty\nfull";
    if (path === "graphql") return "private\tPRIVATE";
    if (path.startsWith("orgs/")) return "free";
    if (path.includes("/denied/")) throw new Error("HTTP 403");
    if (path.includes("/empty/")) return '{"usageItems":[]}';
    const repositoryName = path.includes("/missing/") ? "deleted" : "private";
    return JSON.stringify({ usageItems: [{ ...linux, repositoryName, grossAmount: 13 }] });
  });
  assert.deepEqual(progress, ["0/5", "1/5", "2/5", "3/5", "4/5", "5/5"]);
  assert.equal(me.account, "me");
  assert.match(me.error, /gh auth refresh .* -s user/);
  assert.match(denied.error, /403/);
  assert.match(missing.error, /deleted/);
  assert.equal(empty.linuxMinutes, 2000);
  assert.match(renderActions([full], now), /0 \/ 2000 min/);
  assert.equal(full.remaining, 0);
});

test("Actions lists personal first, then Team, preserving order within each group", async () => {
  const rows = await queryActions({ now }, async path => {
    if (path === "user") return '{"login":"me","plan":{"name":"free"}}';
    if (path.startsWith("user/orgs")) return "z\nteam2\na\nteam1";
    if (path.startsWith("orgs/")) return path.startsWith("orgs/team") ? "team" : "free";
    if (path.includes("/billing/usage")) return '{"usageItems":[]}';
    assert.fail(path);
  });
  assert.deepEqual(rows.map(row => row.account), ["me", "team2", "team1", "z", "a"]);
});

test("Actions queries only the selected personal account and renders both layouts", async () => {
  const rows = await queryActions({ now, accounts: ["me"] }, async (path, ...args) => {
    assert.equal(args.includes("--cache"), !path.includes("/billing/usage"));
    switch (path) {
      case "user": return '{"login":"me","plan":{"name":"pro"}}';
      case "users/me/settings/billing/usage?year=2026&month=12":
        return JSON.stringify({ usageItems: [{ ...linux, repositoryName: "repo", grossAmount: 9 }] });
      case "graphql": return "repo\tPRIVATE";
      default: assert.fail(path);
    }
  });
  assert.equal(rows[0].linuxMinutes, 1500);
  for (const compact of [true, false]) {
    const report = renderActions(rows, now, compact);
    assert.match(report, /█████░░░░░/);
    assert.match(report, /50%/);
    assert.match(report, /1500 \/ 3000 min/);
    assert.doesNotMatch(report, /\$/);
    assert.equal(report.split("\n").length, compact ? 3 : 2);
  }
});
