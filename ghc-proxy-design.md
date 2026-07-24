# GHC Proxy 设计文档

> 将 GitHub Copilot（以下简称 GHC）的模型 API 包装为统一端点，兼容 Claude Code / Codex / OpenClaw。
> 本文档描述其原理、架构、服务调用关系与关键时序。所有示例代码、配置均使用占位符，不含任何真实租户 ID、密钥、token 或客户敏感信息。

---

## 1. 背景与目标

### 1.1 要解决的问题

企业希望集中管理一批 GHC 账号，对内提供一个统一的、与主流 AI 编码客户端兼容的模型端点，达到：

- 前端用户拿一个**代理分发的 Key** 认证，经代理访问 GHC 的全部模型；
- 每个前端用户的流量**只对应一个后端 GHC 账号**（1:1），避免 GHC 官方将代理识别为「多人共用一个账号」而触发封号；
- 集中实现 **token 流量统计与用户行为分析**；prompt 明细仅投递 Kafka，不写入数据库；
- 用 GHC 账号的模型端点支撑 Claude Code / Codex / OpenClaw 等软件运行。

### 1.2 合规性说明

GitHub 官方文档明确支持将 Copilot 作为 OpenClaw 等第三方工具的模型 Provider（见 OpenClaw「Three ways to use Copilot」）。本服务的用法属于此类受支持范畴。**真正的封号风险来自「单账号被多人并发使用」的模式识别**，因此本设计的核心约束是严格的「**前端用户 ↔ 后端 GHC 账号 1:1 绑定**」。

### 1.3 设计目标

| 目标 | 说明 |
|---|---|
| 高可用 | 无单点；代理层无状态、可水平扩展；凭证刷新有主备/抢锁机制。 |
| 水平扩展 | 部署于 K8s，代理层按 QPS / 并发用 HPA 扩缩容。 |
| 凭证长期保活 | 把 GHC 登录凭证存数据库，定时主动刷新，免去 N 个容器隔离 N 个账号。 |
| 可观测 | 统一 token 计量、Kafka prompt 事件与用户分析；prompt 明细不落数据库。 |
| 协议兼容 | 同时兼容 OpenAI 风格（Codex/OpenClaw）与 Anthropic Messages（Claude Code）。 |

---

## 2. 技术可行性：GHC 凭证机制（已在本机 + 云端实测验证）

> 本节结论经多方交叉验证：**本机实测**（CLI `1.0.61` 的 `gho_` 凭证直连模型 API 成功；截至 2026-07-22，误调换取端点返回 403）、**公开实现源码**（LiteLLM / OpenCode / copilot-api / stencila 的编辑器 `ghu_` 换取路径）、以及对各源结论的对抗式核验。两种认证形态都已纳入实现。

### 2.1 凭证模型（设计的技术基石 —— 两级 token，按客户端自适应）

> **2026-07-22 更新**：换取端点现会拒绝 CLI `gho_` token（本机实测为 403），
> 但同一 token 直连模型 `/models` 返回 200。下述按前缀显式分流的结论取代早期
> “先换取、404 再回退”的探测方式。
>
> ⚠️ **重要结论（多方交叉验证）**：GHC 认证是**两级**的，具体走哪条路径取决于长效凭证由哪个 OAuth 客户端签发。本服务由 `CopilotTokenService` 按 token 前缀显式分流：
>
> - **编辑器 GitHub App**（如 `Iv1.b507a08c87ecfe98`）签发 `ghu_`（user-to-server）：**必须**以 `Authorization: token <ghu_>` 调 `GET api.github.com/copilot_internal/v2/token` 换取短效 **token B**（带 `expires_at`，约 25–30 分钟），再以 token B 作模型 API 的 Bearer；若响应含套餐专属 `endpoints.api`，应校验为 HTTPS `*.githubcopilot.com` 后用于请求并持久化。LiteLLM / OpenCode / copilot-api / stencila 等公开实现走的就是这条。
> - **CLI OAuth App**（`Ov23...`）签发 `gho_`：`gho_` **直接**作模型 API Bearer，代码不得调用换取端点。本机 Copilot CLI `1.0.61` 实测直连 `/models` 返回 200。
>
> 早期文档仅描述了 CLI 直连一种情形；此处补全为两级自适应。
>
> 源码交叉验证：[OpenCode 的 `gho_` 直连实现](https://github.com/anomalyco/opencode/blob/0a601cf334b9a83cc2854108a2b860f25e6e7e8e/packages/opencode/src/plugin/github-copilot/copilot.ts#L60-L153)、
> [LiteLLM 的 `ghu_` 换取实现](https://github.com/BerriAI/litellm/blob/f2479cc704f6e63d5510929d30ce8e11ffe43467/litellm/llms/github_copilot/authenticator.py#L137-L204)、
> [VS Code Copilot token manager](https://github.com/microsoft/vscode/blob/cc98d9c25c88591342d547cf65c8fefd80c4d6dc/extensions/copilot/src/platform/authentication/node/copilotTokenManager.ts#L218-L397)。

| Token | 来源客户端 | 形态 | 生命周期 | 用途 |
|---|---|---|---|---|
| **长效 OAuth Token** | 编辑器 App → `ghu_`；CLI App → `gho_` | 40 字符前缀 token | 长期有效（直到撤销/登出） | 持久身份凭证；`gho_` 直连作 Bearer，`ghu_` 用于换取 token B |
| **短效 Copilot Token B** | `copilot_internal/v2/token` 换取（仅 `ghu_`） | 含 `tid=...;exp=...` 的串 | 约 25–30 分钟，过期前刷新 | 编辑器客户端访问模型 API 的实际 Bearer |

**关键推论**：每个账号需要**持久化的只有那一行长效 token**（`gho_` 或 `ghu_`，数据库加密存储）；短效 token B 是进程内缓存、可随时按长效凭证重新换取，无需落库。
因此**管理 N 个账号无需 N 个容器 / 文件系统隔离**——只要在数据库里存 N 行加密的长效 token 即可。这是整个方案成立的根基，已实测成立。

### 2.2 本机凭证落盘位置与结构

GHC CLI 把 OAuth token 落盘在 `~/.copilot/config.json`（JSONC 格式，含 `//` 注释），结构（**值已脱敏**）：

```jsonc
// User settings
{
  "firstLaunchAt": "<ISO8601 时间戳>",
  "copilotTokens": {
    // key 为 "<host>:<login>"，value 为 gho_ 开头的 40 字符 OAuth token
    "https://github.com:<LOGIN>": "<GHO_OAUTH_TOKEN, 40 chars>"
  },
  "lastLoggedInUser": { "host": "https://github.com", "login": "<LOGIN>" },
  "loggedInUsers": [ { "host": "https://github.com", "login": "<LOGIN>" } ],
  "staff": false
}
```

> 提取方式：解析该 JSONC（去除注释后按 JSON 解析），读取 `copilotTokens` 下的值即为 `gho_` token。GHC Proxy **不依赖**继续使用本地 CLI——拿到 `gho_` token 后，后续全部走 HTTP，由代理自己直接携带 Bearer 调用模型 API。

### 2.3 Device Flow 登录（操作人员授权）

标准 GitHub OAuth Device Flow，三个端点：

1. `POST https://github.com/login/device/code`（携带 `client_id`、`scope`）→ 返回 `device_code`、`user_code`、`verification_uri`、`interval`、`expires_in`；
2. 把 `verification_uri`（`https://github.com/login/device`）与 `user_code`（形如 `XXXX-XXXX`）**吐给操作人员/前端**，由真人在浏览器完成登录与设备授权；
3. 后台按 `interval` 轮询 `POST https://github.com/login/oauth/access_token`，授权完成后即返回 `gho_` 形态的 `access_token`。

> `client_id` 使用 GHC 客户端公开的 OAuth App ID（**非密钥**：每次 device-flow 请求都明文携带，litellm/copilot-api 等公开实现亦内置该值）。**该值的选择决定 token 形态与认证路径**：CLI OAuth App（`Ov23ctDVkRmgkPke0Mmm`）签发 `gho_`，直连作 Bearer；编辑器 GitHub App（如 `Iv1.b507a08c87ecfe98`）签发 `ghu_`，需经 `copilot_internal/v2/token` 换取 token B。`CopilotTokenService` 对两者自适应，故任选其一均可工作。**默认值取 CLI 客户端 `Ov23ctDVkRmgkPke0Mmm`**（与 `upstream.integration_id=copilot-developer-cli` 一致，开箱即可发起 Device Flow），按部署需要可在 `device_flow.client_id` 改配。
>
> **易错点（Re-login 500 的根因）**：若把 `client_id` 配成占位符（如 `Iv1.<CLIENT_ID>`，含 `<`/`>`），GitHub 对 `POST /login/device/code` 返回 **404 `{"error":"Not Found"}`**，`start_login` 会抛 `DeviceFlowError`。为此 `device_flow.request_device_code()` 在发请求前先校验 `client_id` 不含占位符、否则抛出可读错误；`start_login` 捕获 `DeviceFlowError` 后返回 **502 + 明确文案**（提示去配 `GHCPROXY_DEVICE_FLOW__CLIENT_ID`），而非裸 500。

### 2.4 凭证保活与刷新（两级自适应）

refresher 的每个 tick 先经 `CopilotTokenService` 解析账号的模型 API Bearer，再调 `GET {api_base}/models` 确认账号可用：

- 对**编辑器 `ghu_` 账号**：解析时若 token B 已进入过期前窗口（`expires_at - liveness_skew_s`），自动重新换取——这一步就是「短效 token 的定期刷新」；
- 对 **CLI `gho_` 账号**：按前缀直接返回长效 bearer，不发起换取请求；刷新退化为存活性探测。

据解析与探测结果：

- `/models` **200** → 账号健康，推后 `refresh_at`；
- 换取返回 **401**，或带明确登录失效标记的 **403**，或 `/models` 报 `login_required` → 长效登录失效，隔离账号（`quarantined`），等待操作人员重新 Device Flow 授权；
- 换取端点 **5xx / 429 / 网络抖动**（`CopilotTokenUnavailable`）或 `/models` 网络错误 → 视为暂态，**不隔离**，下个 tick 重试。

每账号校验由 Redis 锁（`lock:account:{id}`）保证多副本下单写者。token B 缓存为各 proxy 副本进程内状态（按长效凭证可独立重算，无需共享存储）。

### 2.5 模型 API 调用（实测取值）

```
POST {api_base}/chat/completions      # OpenAI 风格（GPT 与 Claude 均可）
POST {api_base}/responses             # Responses API（Codex 等）
POST {api_base}/v1/messages           # Anthropic Messages（Claude Code 原生）
POST {api_base}/v1/messages/count_tokens # Anthropic 原生 token 计数
GET  {api_base}/models                # 模型列表（实测 38 个：gpt-5.x / gpt-4o / claude-opus-4.x / sonnet / haiku）

# 静态身份头（全部可配，见 UpstreamConfig）
Authorization: Bearer <token B 或直连的 gho_>
Copilot-Integration-Id: copilot-developer-cli
Editor-Version: copilot/1.0.61
Editor-Plugin-Version: copilot/1.0.61
X-GitHub-Api-Version: 2026-06-01
OpenAI-Intent: conversation-panel
User-Agent: GitHubCopilotChat/0.26.7
anthropic-version: 2023-06-01            # 仅 /v1/messages 需要

# 每请求派生头（src/ghcproxy/credential/headers.py）
X-Request-Id: <每请求唯一 UUID>           # 实测不影响 cache key
X-Initiator: user | agent                # 最新输入为工具结果/assistant→agent；普通用户新一轮→user
Copilot-Vision-Request: true             # 仅当消息含图片（OpenAI image_url / Anthropic image 块）
```

> **为何重要**：这些 header 既是 GHC 校验「请求来自合法客户端」的关键（缺失或错误的 `Copilot-Integration-Id` / `Editor-Version` 会被拒），也直接影响 **prompt cache 命中率** 与 **计费/异常检测**。对照 litellm `get_copilot_default_headers`、OpenCode、实测 CLI 流量构造：
> - **`X-Initiator` 必须动态派生**：GHC 据此区分人工消息（计费 premium request）与 agent 跟进调用（如工具循环），硬编码 `user` 会让每次 agent 迭代都被计费，成倍放大开销（cc switch 即栽在 header 构造不当导致 cache 命中低 / 异常）。
> - **`X-Request-Id` 每请求唯一**：实测变化它不会破坏 cache（cache key 基于内容前缀），但缺失会显得不像真实客户端。
> - 取值随客户端版本演进，故在 `src/ghcproxy/common/config.py` 的 `UpstreamConfig` 中全部可调。`api_base` 按账号套餐而定（企业版 `api.enterprise.githubcopilot.com`）。
>
> **实测 cache 验证**：>3500 token 共享前缀连发两次，第二次 `usage.prompt_tokens_details.cached_tokens` ≈ 3456，证明上述 header 组合下 prompt cache 正常命中。

#### Harness 协议兼容边界

- **Claude Code**：`/v1/messages` 与 `/v1/messages/count_tokens` 原生直通，不做
  Anthropic↔OpenAI 转换。兼容层仅规范化已知 Claude 模型别名、删除
  `cache_control.scope`、过滤 Copilot 已支持的 Anthropic beta，并按完整 SSE
  frame 删除 Anthropic 流中多余的 OpenAI `[DONE]` 终止帧；不会删除工具、
  合并 `tool_result`、插入继续提示或改写历史消息。
- **Codex**：`/v1/responses` 原生直通，保留 Responses 请求、工具调用与
  `response.*` SSE 语义。由于当前 Copilot 模型端点未确认支持
  `/responses/compact`，代理不提供猜测性的 compact 路由或协议转换。
- 入站代理凭证（`Authorization` / `x-api-key`）绝不转发给 Copilot；上游仅
  接收代理解析出的账户 bearer 与安全协议头。响应仅回传安全的请求 ID、
  rate-limit 和 `Retry-After` 等 Harness 重试所需 header。

### 2.6 需加入防火墙/代理白名单的域名

依据 GitHub 官方 *Copilot allowlist reference*（HTTPS / 443）：

- **认证 / 设备流**：`https://github.com/login/*`
- **Token 换取 / 用户信息**：`https://api.github.com/copilot_internal/*`（仅编辑器 `ghu_` 账号换取 token B 必经；CLI `gho_` 不访问）、`https://api.github.com/user`（可选）
- **模型 API**：`https://*.githubcopilot.com/*`（含 `*.individual.` / `*.business.` / `*.enterprise.githubcopilot.com`）、`https://copilot-proxy.githubusercontent.com`、`https://origin-tracker.githubusercontent.com`
- **遥测（可选）**：`https://copilot-telemetry.githubusercontent.com/telemetry`、`https://collector.github.com/*`
- **实验配置（可选）**：`https://default.exp-tas.com`

---

## 3. 总体架构

### 3.1 运行形态

采用「**模块化单体 + 两类 K8s 工作负载**」：同一镜像，按角色启动不同进程。既满足高可用与水平扩展，又避免过早微服务化的运维成本。

```
                          ┌──────────────────────────────────────────────────────┐
 Claude Code ─┐           │                     GHC Proxy 镜像                     │
 Codex        ┼─ proxy ──▶│  [proxy 角色 · 无状态 · HPA 扩缩]                       │
 OpenClaw     ┘  key      │   Ingress Adapters → Router/Binding → Credential Svc    │──▶ api.<plan>.githubcopilot.com
                          │   (协议直通/透传)      (1:1 粘性)  (两级token自适应)  │   /chat/completions /responses /models
                          │                                                        │
                          │  [refresher 角色 · 抢锁单例]                            │
                          │   存活性校验 · 健康检查/隔离                            │
                          └───────┬───────────────┬────────────────┬──────────────┘
                                  │               │                │
                            PostgreSQL          Redis            Kafka
                       (accounts/users/     (key 缓存,账号锁    (prompt 日志,
                        bindings/creds/      与健康锁)          usage 计量,
                        usage 聚合)                             audit)
```

- **proxy 角色**：处理前端流量，完全无状态（状态在 PG/Redis），可任意水平扩展；
- **refresher 角色**：负责「主动存活性校验、账号健康检查与隔离」等周期任务，靠 Redis 分布式锁做到**每账号单写者**，避免多副本竞争；Device Flow 由 Admin API 发起并轮询完成。

### 3.2 模块职责

| 模块 | 职责 | 依赖 |
|---|---|---|
| **Ingress Adapters** | 终结前端协议；将 Anthropic Messages 与 OpenAI 风格请求归一化为内部 canonical 请求；流式响应回译。提供 `/v1/messages`（Anthropic）与 `/v1/chat/completions`、`/v1/responses`、`/v1/models`（OpenAI 直通）。 | — |
| **Auth & Key** | 校验前端 `proxy key`，解析出 `user_id`；Key 查找结果走 Redis 短缓存。 | PG/Redis |
| **Router / Binding** | 维护「user ↔ account」1:1 粘性绑定；创建/启用用户时由管理员分配空闲账号，账号不健康时才自动改绑；并发上限（每账号至多 1 个活跃用户）。 | PG/Redis |
| **Credential Svc** | 解密账号长效 token；经 `CopilotTokenService` 解析 Bearer（`ghu_` 换取并缓存 token B / `gho_` 直连），附加完整客户端 header（含动态 `X-Initiator`、`Copilot-Vision-Request`）调用模型 API；仅明确的长效登录失效信号触发改路由，短效 bearer 失效与暂态错误会刷新或透传。 | PG/Redis |
| **Refresher Worker** | 周期扫描到期账号，刷新将过期的 token B 并调用 `/models` 做存活性校验；登录失效隔离、暂态不隔离。 | PG/Redis |
| **Admin API** | 账号导入、发起登录、轮询完成 Device Flow、查看账号、签发 Key。 | PG |
| **Observability** | 把 prompt、用量、审计事件投递 Kafka；指标暴露 Prometheus。 | Kafka |

---

## 4. 数据流与关键时序

### 4.1 在线推理请求（命中已绑定且健康的账号）

```
Client                Proxy(Ingress→Auth→Router→Cred)         Redis/PG     GHC
  │  POST /v1/messages (Bearer proxy_key)  │                    │            │
  ├───────────────────────────────────────▶                    │            │
  │                       校验 key → user_id│  key 短缓存/PG      │            │
  │                       查询既有 binding  ├──PG───────────────▶│            │
  │                          ◀── account_id ┤◀───────────────────┤            │
  │            解密长效 token → 解析 Bearer  │  (ghu_:换取/缓存 token B; gho_:直连) │
  │             协议直通 / SSE 透传          │                    │            │
  │                                         ├── POST /chat/completions (Bearer token B 或 gho_) ─▶
  │                                         │            (SSE 流式)            ◀──────────────────
  │   ◀── 上游响应 / SSE 透传 ──────────────┤                    │            │
  │                                         ├──▶ Kafka: prompt 日志 / usage    │
```

要点：前端 Key 查找走 Redis 短缓存，1:1 binding 以 PG 为强一致来源；prompt/usage 投 Kafka 被限时保护，不阻塞响应。

### 4.2 账号存活性校验（Refresher）

```
                Refresher                       Redis                 GHC
 due account ─────────────────────────────────▶ SET lock:account:{id} NX EX
            解析 Bearer（ghu_:刷新将过期 token B; gho_:直连）──▶ (copilot_internal/v2/token)
            用解析出的 Bearer 构造 header ─────────────────────────────▶ GET /models
            ◀── 200 / 401 / 403 / 5xx ─────────────────────────────────────────────
            200: 写 last_seen_at/refresh_at 到 PG
            换取或 /models 报 401/403 login_required: quarantine account + audit
            换取 5xx/429 / 网络抖动: 保持原状态，等待下次扫描
```

Refresher Worker 独立地周期扫描 `refresh_at <= now` 的账号，降低用户流量首次遇到失效凭证的概率。

### 4.3 账号登录失效 → 自动改路由（核心容错）

```
Cred Svc ── /chat/completions 或 SSE ─▶ GHC
        ◀── 401 / token_expired / login_required ──┐
        │                                           │
        │ 1) 标记 account 为 quarantined（PG）
        │ 2) Router: 解绑 user，从空闲池挑一个 healthy account 重新 1:1 绑定
        │ 3) 用新账号重试本次请求（至多 1 次）
        │ 4) 旧账号进入「待操作人员重新登录」队列；Refresher 持续探测
        ▼
   返回成功响应 / 或（无空闲账号时）503 + Retry-After
```

> 「主动刷新」让登出尽量不发生；「自动改路由」是兜底。两者叠加实现前端无感的长期保活。
>
> token 解析失败也归一到本机制：`CopilotTokenService` 抛 `CopilotAuthExpired`（换取 401/403，长效登录已死）时，`HttpxUpstream` 合成 **401** 上游响应 → 触发上面的隔离+改路由；抛 `CopilotTokenUnavailable`（换取 5xx/429/网络抖动，暂态）时合成 **503** 透传，**不隔离**、不消耗账号，由客户端重试。

### 4.4 Device Flow 账号上线（操作人员）

```
Operator/Admin UI        Admin API                      GHC
  │ POST /admin/accounts/{login}/login/start ───────────▶ POST /login/device/code
  │                    ◀── user_code, verification_uri ──
  │ ◀── 展示「访问 github.com/login/device 输入 XXXX-XXXX」┤
  │ (真人浏览器完成授权)                                   │
  │ POST /admin/accounts/{login}/login/poll ─────────────▶ POST /login/oauth/access_token
  │              ◀── 长效 access_token（gho_/ghu_，依客户端）──
  │                       加密存 PG(accounts.oauth_token)  │
  │                       account 置为 healthy/idle        │
```

---

## 5. 数据模型（PostgreSQL）

```sql
-- 后端 GHC 账号池
accounts(
  id, login, host,
  oauth_token_enc BYTEA,         -- gho_ token，应用层 AEAD 加密（KMS/信封加密）
  plan TEXT,                     -- individual|business|enterprise
  api_base TEXT,                 -- endpoints.api，登录/刷新时写入
  status TEXT,                   -- idle|bound|quarantined|logging_in|disabled
  refresh_at TIMESTAMPTZ,        -- 下次主动刷新时间
  last_error TEXT, last_seen_at TIMESTAMPTZ,
  created_at, updated_at
)
-- 前端用户
users(id, external_id, display_name, status, created_at)
-- 前端 Key（哈希存储）
api_keys(id, user_id, key_hash, name, scopes, rate_limit, status, created_at, last_used_at)
-- 1:1 粘性绑定（唯一约束保证双向唯一）
bindings(
  user_id UNIQUE, account_id UNIQUE,   -- 双 UNIQUE = 严格 1:1
  bound_at, last_active_at, status
)
-- Device Flow 进行中的会话
device_sessions(id, account_id, device_code_enc, user_code, verification_uri,
                interval_s, expires_at, status, created_at)
-- 用量聚合（明细走 Kafka→数仓）
usage_rollup(user_id, account_id, day, model, prompt_tokens, completion_tokens,
             requests, PRIMARY KEY(user_id, day, model))
```

> Redis 键：`key:{sha256(proxy_key)}`（Key→user 短缓存）、`lock:account:{account_id}`（存活性校验互斥）。绑定关系以 PostgreSQL 为强一致来源。
> 加密：`oauth_token_enc` 用应用层 AEAD（如 AES-GCM），数据密钥经 KMS 信封加密；明文 token 绝不入库、不进日志。

---

## 6. 1:1 绑定与路由策略

- **绑定唯一性**：`bindings` 表对 `user_id` 与 `account_id` 双 `UNIQUE`，从存储层面杜绝「一个账号绑定多个用户」。
- **粘性**：同一 user 后续请求始终命中同一 account，行为特征稳定，降低风控触发概率。
- **分配**：创建或启用 user 时，从 `status=idle` 池中**原子地**（`SELECT … FOR UPDATE SKIP LOCKED` + 唯一约束）挑选一个账号绑定；模型请求仅使用既有绑定，绝不隐式分配。
- **容量约束**：活跃用户数 ≤ 健康账号数。无空闲账号时创建/启用操作返回 `409`，提示操作人员补充/恢复账号；请求遇到无绑定用户则返回 `503 + Retry-After`。
- **回收**：长期不活跃的 user 可释放绑定，把账号还回 idle 池（可配置 TTL）。

---

## 7. 可观测性、计量与审计（Kafka）

- **Topics**：`ghcproxy.prompts`（请求 prompt；buffered 请求会附带响应体，流式响应不缓存完整输出）、`ghcproxy.usage`（每请求 token 计量，含 user/account/model）、`ghcproxy.audit`（账号隔离、登录事件）。
- **消费侧**：流式落数仓（用户行为分析）、告警规则（隔离账号数、503 率、刷新失败率）。
- **隐私**：prompt 只流转 Kafka，不留存数据库；建议对 topic 做加密、访问控制、脱敏与留存期治理。
- **指标（Prometheus）**：QPS、上游时延、token 命中率、刷新成功率、隔离账号数、空闲账号数、绑定饱和度。

---

## 8. 高可用与水平扩展

| 维度 | 措施 |
|---|---|
| proxy 层 | 无状态，多副本 + HPA（按 CPU/并发）；K8s Service 负载均衡。 |
| refresher | 多副本但靠 Redis 锁选主/每账号单写者；避免重复刷新与竞争。 |
| 状态层 | PG 主从 + 连接池；Redis 哨兵/集群；Kafka 多分区多副本。 |
| 优雅退出 | proxy 收到 SIGTERM 后 drain 在途流式请求再退出。 |
| 限流/熔断 | 当前透传 GHC 上游 429/5xx；可在后续版本接入每 key 限流与熔断。 |
| 密钥安全 | `gho_` 信封加密；Secret 经 K8s Secret/External Secrets 注入。 |

---

## 9. 风险与缓解

| 风险 | 缓解 |
|---|---|
| GHC 内部接口变更（非官方稳定 API） | header / 端点 / client_id 全部走配置；集成测试探测；版本随客户端升级。 |
| 风控封号 | 严格 1:1 绑定 + 粘性；主动刷新减少异常登录；监控隔离率。 |
| token 泄露 | 信封加密、最小权限、不落明文日志、定期轮换。 |
| 空闲账号耗尽 | 容量告警；账号池水位监控；操作人员补号 SOP。 |
| prompt 合规 | topic 加密 + 访问控制 + 可配置脱敏 + 留存期策略。 |

---

## 10. 代码索引与部署

完整 Python 实现位于 `src/ghcproxy/`，测试位于 `tests/`，部署清单位于 `deploy/`（**均为占位符，无真实密钥**）：

```
src/ghcproxy/
├── __main__.py                 # 进程入口：ROLE=proxy | refresher
├── context.py                  # 依赖装配（PG/Redis/Kafka/httpx/binding/forwarder）
├── common/
│   ├── config.py               # Pydantic 配置（YAML + 环境变量覆盖；upstream header / 换取端点取值）
│   ├── crypto.py               # 长效 token 的 AES-256-GCM 信封加密
│   └── keys.py                 # 代理 Key 生成 / SHA-256 哈希 / 校验
├── credential/
│   ├── client.py               # 上游 header 构造（静态身份 + 派生头）+ 登录失效判定
│   ├── headers.py              # 每请求派生 X-Initiator（user/agent）与 Copilot-Vision-Request
│   ├── token_service.py        # 按前缀分流：gho_ 直连；ghu_ 换取、缓存并刷新 token B
│   ├── device_flow.py          # GitHub Device Flow（吐 user_code，轮询取长效 token）
│   ├── validate.py             # 凭证按需校验（Create Account 用）：解析 bearer + GET /models → idle/quarantined 判定
│   └── refresher.py            # token B 刷新 + 存活性校验 worker（抢锁单例 + 心跳）
├── router/binding.py           # 1:1 粘性绑定与空闲账号原子分配 + 失效改路由
├── proxy/
│   ├── app.py                  # FastAPI 入口：鉴权→绑定→转发→用量/prompt 投 Kafka
│   ├── auth.py                 # 从 Authorization / x-api-key 解析代理 Key
│   ├── forwarder.py            # 转发 + 失效自动改路由重试（核心容错）
│   ├── upstream.py             # httpx 上游客户端（缓冲 + 流式 SSE）
│   └── usage.py                # 从 OpenAI/Anthropic 响应（JSON 与 SSE）提取 token 用量
├── observability/
│   ├── sink.py                 # Kafka 生产者（prompt/usage/audit）+ Null 兜底
│   └── metrics.py              # Prometheus 指标
├── admin/api.py                # 操作人员 API：账号创建(批量+校验)/登录/轮询、用量聚合、用户与 Key、账号状态、绑定
└── db/{repo.py,schema.sql}     # asyncpg 仓储（FOR UPDATE SKIP LOCKED）+ DDL

frontend/                       # 运维管理面板（React + Vite + TS + Recharts）SPA
├── Dockerfile                  # 构建 SPA → nginx 托管（独立镜像）
├── nginx.conf                  # SPA history fallback + /admin 反向代理（请求时 DNS 解析）
└── src/                        # api.ts 封装 + components.tsx（Modal/KeyDialog/CopyButton）
    ├── email.ts / examples.ts   #   纯函数文案/示例（各含 vitest：buildReloginEmail / buildExamples + Browser Test 请求描述符/格式化）
    └── pages/*                  #   Login / Usage / Bindings / Users / Accounts（含 Create Account）/ Examples（含 Browser Test）

deploy/
├── docker/docker-compose.yaml  # 全栈：PG + Redis + Kafka + proxy + refresher + console
└── k8s/                        # namespace / config+secret / proxy(Deploy+Svc+HPA) / refresher / console
```

> 该实现已通过 201 项后端单元/接口测试（含 token service 两级换取、请求头动态派生、upstream 接线、面板 admin 端点、凭证按需校验 `validate_credential`、Create Account 批量导入+校验、CORS）+ 29 项前端 vitest，并在本地与 **Azure（rg-dev2，VNet 内）docker-compose 全栈**中经 `CopilotTokenService` 解析后用真实凭证跑通 GPT 与 Claude 调用（OpenAI `/chat/completions` 与 Anthropic `/v1/messages` 均验证，prompt cache 命中实测）。
> `examples/` 保留早期 TypeScript 说明性骨架，仅供对照，非运行产物。

---

## 11. 运维管理面板（Admin Console）

面向**运维操作人员**的独立单页应用，与后端**前后端分离、独立构建部署**。形态为 **独立 SPA + JSON API**：
React + Vite + TypeScript（图表用 Recharts）静态产物由 nginx 托管，nginx 将 `/admin/*` 反向代理到 proxy
的 admin API，使浏览器同源访问、无需 CORS；静态 `X-Admin-Token` 头直接透传到后端。

### 11.1 鉴权

沿用现有**静态 admin token** 机制，**不新增操作员账号体系**：操作人员在面板登录时输入
`GHCPROXY_ADMIN_TOKEN`，前端把它存入 `sessionStorage`，每次请求带 `X-Admin-Token` 头；后端所有端点继续
走 `require_admin`。返回 403 时前端清除 token 并退回登录页。

### 11.2 能力与端点

复用既有数据模型（`schema.sql` 无需变更），在 `admin/api.py` 基础上**补齐缺失的 JSON 端点**，并在
`repo.py` 增补只读查询与状态变更方法（`FakeRepo` 同步镜像契约以供测试）。

| 能力 | 端点 | 说明 |
|---|---|---|
| **用量·时间趋势** | `GET /admin/usage/timeseries?from&to` | 按日聚合 prompt/completion/requests，升序。 |
| **用量·按用户** | `GET /admin/usage/by-user?from&to` | join `users` 标注 external_id/display_name，按 token 降序排行。 |
| **用量·按账号** | `GET /admin/usage/by-account?from&to` | join `accounts` 标注 login，账号流量分布。 |
| **用量·按模型** | `GET /admin/usage/by-model?from&to` | 各模型 token 占比。 |
| **用户与 Key 列表** | `GET /admin/users` | 用户及名下 Key **元数据**（name/scopes/status/rate_limit/created/last_used）；**绝不回显明文或哈希**。 |
| **创建用户** | `POST /admin/users` | 控制台先列出 idle 账号让操作员明确选择，请求携带 `account_id`；后端原子地建用户、签发默认 Key 并绑定所选账号。账号已被占用返回 409，明文 Key 仅此一次返回。 |
| **停用/启用用户** | `PATCH /admin/users/{user_id}` | 停用会吊销全部 Key、释放账号并清除 Key 缓存；启用时控制台同样要求选择 idle 账号，并通过 `account_id` 原子绑定，账号已被占用返回 409。 |
| **新增 Key** | `POST /admin/users/{user_id}/keys` | `{name,scopes?,rate_limit?}`，明文仅此一次返回。 |
| **轮换 Key** | `POST /admin/keys/{key_id}/rotate` | 吊销旧 Key + 以同元数据签发新 Key，明文仅此一次返回。 |
| **吊销 Key** | `POST /admin/keys/{key_id}/revoke` | 置 `status=revoked`。 |
| **删除 User / Key** | `DELETE /admin/users/{user_id}`、`DELETE /admin/keys/{key_id}` | 删除前释放绑定或清除 Key 缓存；不回显 Key 哈希。 |
| **账号池列表** | `GET /admin/accounts` | 扩展列：login/plan/api_base/status/last_error/last_seen_at/refresh_at/updated_at。 |
| **创建账号（批量+校验）** | `POST /admin/accounts` | 请求体 `{accounts:[{login, oauth_token?, plan?, api_base?}]}`，一次添加一个或多个账号。**对每个凭证发测试请求校验**（`validate_credential`，复用 token service 解析 bearer + `GET /models` 探测，与 refresher 同源）：有效→`idle`，空/无效/上游拒绝→`quarantined`（待 Re-login），暂态(5xx/429/网络/换取暂态)→`quarantined`（结论不明、绝不乐观置 idle）。空批/空 login 返回 400。**响应只含 `{id,login,status,valid,last_error}`，绝不回显凭证**；只有校验通过的新凭证会经 `repo.create_account` 刷新加密入库并更新 plan/api_base。重提同名账号（upsert）时**不破坏既有可用状态**：空/无效凭证不覆盖既有凭证或路由元数据（空白/失败重提是 no-op 而非清空/改路由）；`bound`/`logging_in`/`disabled` 账号保持原状态（用户在用 / device flow 进行中 / 操作员停用）；空白重提到已有凭证的账号保留其当前状态；其余才套用校验判定。`status` 按**实际落库状态**回报；若本次提交了非空凭证，`valid` 反映该新凭证的校验结果，避免坏刷新被既有可用状态掩盖。 |
| **变更账号状态** | `PATCH /admin/accounts/{account_id}/status` | 操作人员可置 `idle|disabled|quarantined`（如解除隔离回 idle、停用账号）；系统态 `logging_in/bound` 不可手动设置，非法值 400。 |
| **删除账号** | `DELETE /admin/accounts/{account_id}` | 删除绑定中的账号会停用受影响用户、吊销其 Key 并清除缓存，避免活跃用户失去显式绑定。 |
| **绑定列表** | `GET /admin/bindings` | join `bindings`+`users`+`accounts`：user/account/status/bound_at/last_active_at。 |
| **手动解绑** | `POST /admin/bindings/{user_id}/release` | 复用 `release_binding`，bound 账号回 idle，发 `binding_released` 审计。 |
| **Device Flow（既有）** | `POST /admin/accounts/{login}/login/{start,poll}` | 失效账号重登：`start` 返回 `user_code`/`verification_uri`，前端据此生成邮件文案；`poll` 轮询授权完成。`start` 在 `client_id` 未配置/上游报错时返回 **502 + 可读 detail**（非 501 仅表示未启用 device flow）。 |

> 用量查询的 `from`/`to` 为可选日期参数，缺省取最近 30 天；非法日期返回 400。

> **CORS（为 Examples 的 Browser Test）**：proxy 应用挂载可配置的 `CORSMiddleware`（`server.cors_allow_origins`，
> 默认 `["*"]`，`allow_methods/headers=*`、`allow_credentials=False`——proxy 以 bearer/x-api-key 鉴权而非 cookie）。
> 这样 Examples 页的「Browser Test」可从 console/vite 来源跨源 `fetch` 既有 `/v1/*` 端点；生产可经
> `GHCPROXY_SERVER__CORS_ALLOW_ORIGINS` 收紧到 console 来源。Browser Test **不新增任何后端端点**。

### 11.3 页面与数据流

```
Operator browser ──(X-Admin-Token, 同源)──▶ [console nginx] ──/admin/*──▶ [proxy] admin API ──▶ PostgreSQL
   Login / Usage / Bindings / Users&Keys / Accounts / Examples   反向代理（请求时 DNS）
```

- **Usage**：四维可视化——日趋势折线、模型占比饼图、账号流量柱状、用户排行表格，附时间窗选择。所有图表 tooltip 统一用同一份 `TOOLTIP_STYLE`（深色背景 `#1a1d27` + 浅色文字 `#e4e7ee`，含 `itemStyle`/`labelStyle`）。Recharts 默认以「系列颜色」着色 tooltip 文字：柱状/折线有亮色命名系列故清晰，而饼图无命名系列会回退成近黑色文字、在深色底上几乎不可读——显式 pin 浅色文字即修复，并令三图对比一致。
- **Bindings**：1:1 绑定表 + 手动解绑。
- **Users & Keys**：用户卡片 + Key 元数据表；创建/新增/轮换/吊销/删除。创建或启用时必须已原子分配一个空闲账号；停用会吊销所有 Key 并释放账号。明文 Key 用 copy-once 弹窗仅展示一次。弹窗的 **Copy** 按钮复用通用 `CopyButton`（`components.tsx`）——点击写入剪贴板后即时把按钮文案切换为「Copied!」约 1.5s 再复位（剪贴板写入本身无声，避免用户感受不到已复制；卸载时清理定时器）。
- **Accounts**：**Create Account（新增）** + 账号表 + 状态操作（解除隔离/停用/启用）+ 删除 + **Re-login（Device Flow）弹窗**；删除绑定账号将安全停用关联用户、吊销其 Key 并清除缓存。
  - **Create Account 弹窗**：可动态增删多行（每行 GH 用户名 + **可选**长效凭证，凭证输入框为 `type=password`），一次提交一个或多个账号到 `POST /admin/accounts`。服务器对每个凭证发测试请求校验，返回 `{login,status,valid,last_error}` 列表并即时回显结果（`idle`/`quarantined`）；提示操作人员对 `quarantined` 行去点 Re-login。前端构造的请求体仅含 `{login, oauth_token?}`，**凭证既不回显也不写日志**。
  - **Re-login 弹窗**：成功发起 Device Flow 后，由 `buildReloginEmail()`（`frontend/src/email.ts`，纯函数、含单测）渲染一封**专业、礼貌的邮件文案**——内含 `verification_uri`、`user_code` 与有效期（分钟），引导用户在浏览器完成授权；提供 **「Copy email」** 按钮一键复制整封邮件（Subject + 正文）供操作人员转发，并保留 verification_uri/user_code 速查与「Poll」轮询。邮件文案不含 device_code/session_id/account_id 等内部标识。
- **Examples**：客户端接入参考页。curl/config 文案由纯函数 `buildExamples({baseUrl, apiKey})`（`frontend/src/examples.ts`，含 vitest）生成，覆盖 GPT-5.6 Luna/Sol/Terra（`gpt-5.6-luna` / `gpt-5.6-sol` / `gpt-5.6-terra`）及 Claude Sonnet 5（`claude-sonnet-5`）。GPT 与 MAI 使用 `POST /v1/responses`（`authorization: Bearer` + `input`），Gemini 使用 `POST /v1/chat/completions`（`Bearer` + `messages`），Claude 使用 `POST /v1/messages`（`x-api-key` + `messages` + `max_tokens`）。默认 base URL 为 `http://127.0.0.1:8080`，Key 留空则使用占位符且只留在浏览器。仓库的 `scripts/ping-models.sh` 以相同路由探测这四个新增模型。

### 11.4 非目标（与既有项目范围一致）

- ❌ 不读取/检索 prompt 日志（未留存于数据库，仅在 Kafka）。
- ❌ 不实现操作员账号 / SSO / 会话登录（沿用静态 admin token）。
- ❌ 不消费 Kafka、不做数据分析。

### 11.5 部署形态

- `frontend/Dockerfile`：多阶段（`node` 构建 → `nginx:alpine` 托管 `dist/`）。
- `frontend/nginx.conf`：`try_files … /index.html` 历史回退；`/admin/` 反向代理到 `${PROXY_UPSTREAM}`
  （默认 `proxy:8080`）。用 `resolver` + 变量 `proxy_pass` 做**请求时 DNS 解析**，使面板在 proxy 尚不可解析时也能正常启动。
- `deploy/docker/docker-compose.yaml`：新增 `console` 服务（`8081:80`）。
- `deploy/k8s/40-console.yaml`：console 的 Deployment + Service（`PROXY_UPSTREAM=ghc-proxy:80`），经 Ingress/LoadBalancer 对运维暴露。
