<h1>ai-quota</h1>

> AI剩余额度查询，推荐搭配pi-agent使用   
> Zero runtime dependencies, read-only GETs, no quota consumed.   


![usage](docs/ai-quota_V4.png)
> Color: green (< 50%), yellow (< 80%), red (≥ 80%).

## ai-quota

- [x] Claude code         : `~/.claude/.credentials.json`
- [x] OpenAI Codex        : pi `openai-codex`（legacy）或 `~/.codex/auth.json`
- [x] Grok build          : `~/.pi/agent/auth.json`
- [x] GitHub Copilot      : pi `github-copilot`，`~/.pi/agent/auth.json`
- [x] Opencode go         : `~/.config/ai-quota/opencode.env`
- [x] Minimax coding plan : `MINIMAX_CN_API_KEY` or `MINIMAX_API_KEY` env
- [x] DeepSeek API        : `DEEPSEEK_API_KEY`
- [x] Kimi coding plan    : **待测试**，`KIMI_API_KEY` or `MOONSHOT_API_KEY` env
- [x] Zhipu coding plan   : **待测试**，`ZHIPU_CN_API_KEY` or `ZHIPU_API_KEY` env (cn/intl regions)

Pi 新版 `/login openai` 的应用额度显示为 `openai·apps`，与普通 Codex 额度分开。使用 Codex 凭据查询 `/wham/usage/chatpass/apps`，按新版 token 的 `client_id` 唯一匹配当前应用，显示 5 小时和周窗口；不以配置上限或其他应用额度代替。两种登录须对应同一 ChatGPT 账号/工作区。

查询仍需 pi `openai-codex`（legacy）或 Codex 凭据：新版 `openai` token 面向 `api.openai.com/v1`，实测无法读取 WHAM。仅有新版凭据时提示查看 [ChatGPT Usage](https://chatgpt.com/settings/usage)。不刷新或改写共享凭据。详见 [接口核查](docs/openai-auth.md)。

GitHub Copilot：`ai-quota -p github-copilot` 查询 [AI usage](https://github.com/settings/billing/ai_usage) 对应的月度 included AI credits（旧版为 premium requests）及重置时间。读取 Pi OAuth 的 `refresh` 字段（GitHub token），自动启用；支持 `PI_CODING_AGENT_DIR` / `PI_CONFIG_DIR`，不刷新或改写授权，不包含额外付费用量。

**Usage**

```bash
bun install -g ai-quota # install
```

```bash
ai-quota auth list                    # see which providers are enabled
ai-quota auth disable openai          # skip a provider next time
ai-quota auth enable openai           # bring it back

ai-quota                              # all enabled providers
ai-quota -p minimax                   # set one provider
ai-quota -i 30s                       # refresh in place every 30s
ai-quota query reset-card -p codex    # show Codex reset cards
ai-quota --reset-card use             # use the earliest-expiring card (confirm with yes or y)
ai-quota use --reset-card -y          # same command, skip confirmation

ai-quota budget                       # show effective DeepSeek API caps
# 1week 10￥ / 1mon 70￥
ai-quota budget -p deepseek-api -w 10 -m 70
```

### 查询历史

Node CLI 和本地服务将每次成功且非空的额度查询异步追加到 `~/.config/ai-quota/history.sqlite`（遵循 `XDG_CONFIG_HOME`）。每个 provider 每次查询一行，余额或剩余额度为零也记录。查看预算、查询失败或无数据时不写入。并发写入最多等待 60 秒，不阻塞查询；写入失败记入 `history.sqlite.log`。

按模型提取每日、每周等窗口的剩余百分比（`queried_at` 为 Unix 毫秒）：

```sql
SELECT h.queried_at, m.value ->> 'name' AS model, w.key AS period,
       w.value ->> 'remainingPercent' AS remaining_pct
FROM quota_history AS h, json_each(h.models) AS m, json_each(m.value, '$.windows') AS w
WHERE h.provider = 'deepseek-api'
ORDER BY h.queried_at, h.id;
```

## gh-quota (GitHub Copilot + Actions)

```bash
gh auth login                            # 已登录可跳过
gh auth refresh -h github.com -s user    # 读取个人账单所需的权限
gh-quota                                 # 先显示个人 Copilot，再显示各账号的 Actions
gh-quota -p kongdd,CUG-hydro             # 仅查指定账号或组织
gh-quota -p CUG-hydro                    # 仅查组织 Actions，不请求个人 Copilot
gh-quota -i 5m --compact                 # 每 5 分钟刷新，窄屏布局
ai-quota actions                         # 等价于 gh-quota
```

Copilot 和 Actions 使用当前 `gh` 账号并行查询，不依赖 Pi 授权。每次实时读取额度和账单，仅将账号、组织列表、套餐及仓库可见性缓存 5 分钟。进度条和百分比表示已用比例。

- **Copilot**：与 `ai-quota -p github-copilot` 一致，显示月度已用比例和重置倒计时。
- **Actions**：按个人、Team、其他组织的顺序显示标准 Linux 分钟数（预计剩余 / 总额）。无账单权限的账号单独提示，不影响其他账号。获取账号或组织列表时遇到网络错误，保留已查到的 Copilot 结果，`--watch` 自动重试。

[GitHub 套餐](https://docs.github.com/en/billing/reference/product-usage-included)每月包含 Free $12、Pro / Team $18。按 UTC 自然月和仓库当前可见性估算，排除公共仓库的标准运行器，计入共享额度的云沙箱计算和内存，不含存储。账单延迟、仓库可见性变更或计费周期差异可能影响估算。企业共享额度不按组织拆分。

## ee-quota (Earth Engine quota)

1. 完成 Earth Engine 授权并设置项目：

```bash
earthengine authenticate
earthengine set_project <PROJECT_ID>
```

2. 在网页右上角选择该项目，分别打开并点击**启用**：

- [Cloud Quotas API](https://console.cloud.google.com/apis/library/cloudquotas.googleapis.com)
- [Cloud Monitoring API](https://console.cloud.google.com/apis/library/monitoring.googleapis.com)

若无法启用，请让项目所有者进入 [IAM](https://console.cloud.google.com/iam-admin/iam)，点击**授予访问权限**，添加你的 Google 账号，并授予 **Service Usage Admin** 角色。

3. 启用项目并查询月额度：

```bash
ee-quota auth enable gee-hydro
ee-quota auth enable gee-kongdd
ee-quota auth list
ee-quota auth disable gee-kongdd

ee-quota config --unit h   # s 或 h
ee-quota                   # 所有已启用 project
ee-quota -p gee-hydro      # 指定 project
```

Earth Engine 凭据默认位于 `~/.config/earthengine/credentials`，详见 [Earth Engine Authentication](https://developers.google.com/earth-engine/guides/auth)。
