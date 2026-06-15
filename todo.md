# TODO

请整体分析 ghc-proxy 项目代码，修复、实现以下任务。

## 需求背景

1. GHC Proxy 项目后端、前端开发基本完成，GHC 账户 device-flow 流程已由人类员工实测通过。
2. **prompt 日志不在本需求范围内**：prompt 明细只流转给 Kafka，未留存在数据库，面板不提供 prompt 日志的读取/检索能力。
3. 当前 workspace 所在服务器已经登录一个 GHC 账号，你可以分析它的登录凭证保存机制来了解技术实现路径，也可以用它的 copilotTokens 执行测试，配置文件路径为 `/home/azureuser/.copilot/config.json`；测试时没有人类配合你执行 GitHub device flow 的浏览器登录授权，请在成功获得 device code 后跳过浏览器登录、授权设备的过程，在任务结束时指出你无法自动测试的部分功能。
4. 当前 shell 环境登录了一个 azure 账号，订阅名为 ME-MngEnvMCAP012397-zhuhonglei-1，如有必要可以用 azure cli 在 japan east 区域创建资源组 rg-dev2 部署必要的云资源，完成测试等开发任务（当前 workspace 所在 VM 位于 vnet-dev-jpe VNet 下，从当前服务器发起到测试资源的请求需要先打通 VNet Peering 才能基于内网 IP 访问，注意自己查询资源和网络现状）；**rg-dev2 和内部资源在前序实现时已经创建，可以重用；**

## 任务需求

待完成任务如下：

1. `Front-end Users & Keys` 页面 Create user 后的 key 弹框中 `Copy` 按钮点击后页面没有任何提示，虽然确实复制了 key，应该有个复制成功的提示避免用户感受不到已复制。
2. `Token Usage` 页面 `By model -- token share` 饼图鼠标划过的悬浮提示窗口是深蓝色背景、黑色字体，对比太不友好，很难看清文本。旁边 `By backend account — traffic` 柱状图的鼠标悬浮窗口字体对比就很清晰，请参考修正饼图的效果。
3. 增加一个页面介绍客户端发起模型调用的例子，以静态页面呈现，展示 `gpt-5.5/gpt-5.4/gpt-5.4-mini/gpt-5.4-nano/gpt-5.3-codex` 和 `claude-opus-4.8/claude-sonnet-4.6` 和 `gemini-3.5-flash` 和 `mai-code-1-flash-internal` 这些模型发起调用的示例 curl 命令；以及增加基于 GHC Proxy 端点做 Codex(配置 GPT 类模型，以 `gpt-5.5` 为例)/Claude Code(配置 Claude 类模型，以 `claude-opus-4.8` 为例) 本地配置的具体例子；注意在示例文本上增加 Copy 按钮方便复制。（Codex/Claude Code 环境的配置你可能无法实测，请搜索网络上的配置指导、以及探测当前服务器 `azureuser` 用户目录中的有关配置项）。

## 交付条件

1. **实现功能并完成所有测试**，如果有变更，要保证前端、后端代码互相功能匹配，实现目标需求。
2. 文档同步更新：README、设计文档（`ghc-proxy-design.md`）及项目设计过程中创建的示例。
3. 所有脚本和配置均使用占位符，不写入真实租户 ID、密钥、token 或客户敏感信息。
4. 利用本地环境 Azure CLI 账号和 Azure 资源执行完整的部署测试。

## 注意事项

- 复用现有数据模型（`src/ghcproxy/db/schema.sql`）与 repo 方法（`src/ghcproxy/db/repo.py`），按需补充只读查询/状态变更方法。
- Key 一律只存哈希（`api_keys.key_hash`），面板任何场景都不得回显明文或哈希，明文仅在签发瞬间返回一次。
- 检查 `.gitignore` 合理性，前端构建产物（如 `node_modules/`、`dist/`）不入库。

---

## 交付状态（2026-06-15）

| 任务 | 状态 | 实现 |
|---|---|---|
| 1. Create user key 弹框 Copy 提示 | ✅ | 新增通用 `CopyButton`（`frontend/src/components.tsx`），点击后即时回显「Copied!」约 1.5s 再复位；`KeyDialog` 改用之。HTTP 源下 `navigator.clipboard` 为 undefined，故加 `execCommand` 回退（`copyText()`），并把 Accounts 页「Copy email」一并接入，复制失败如实提示。 |
| 2. 饼图 tooltip 对比度 | ✅ | `Usage.tsx` 抽出共享 `TOOLTIP_STYLE`（深底 + 浅色 `itemStyle`/`labelStyle`），三图统一；修复饼图 tooltip 近黑色文字不可读问题。顺带把饼图 `<Cell>` 的 key 由数组下标改为 `entry.name`，避免数据刷新后扇区配色错位。 |
| 3. Examples 页（curl + Codex/Claude Code 配置） | ✅ | 新增 `pages/Examples.tsx` + 纯函数 `examples.ts`（含 vitest 10 项）；9 个模型 curl **按上游实测可服务端点路由**（GPT-5.x+mai→`/v1/responses`，gemini→`/v1/chat/completions`，Claude→`/v1/messages`），含 Codex `config.toml`（gpt-5.5）与 Claude Code 环境变量（claude-opus-4.8）配置；每段带 Copy 按钮；接入侧栏与路由。 |

**测试**：后端 `pytest` 158 项全绿；前端 `vitest` 16 项全绿（email 6 + examples 10）；`npm run build`（严格 tsc）exit 0。
**Azure 部署测试**：rg-dev2（japaneast）VM docker-compose 全栈重建上线，console 镜像产物哈希与本地构建一致；用 Examples 生成的 curl 形态实测 **9/9 模型 HTTP 200**（gho_ 凭证经 token service 解析直连上游）。
**占位符**：示例源码与文档不含任何真实 token/租户 ID；`.gitignore` 已排除 `frontend/node_modules/`、`frontend/dist/`。

> **无法自动测试的部分**：①Codex / Claude Code 两个客户端**配置**（`config.toml` / 环境变量）无法在本环境实跑这两个 CLI 验证端到端——但其指向的代理端点（`/v1/responses`、`/v1/messages`）已用等价 curl 实测 200，配置字段对照官方文档（`developers.openai.com/codex/config-reference`）与本机 `~/.codex/config.toml`、`~/.copilot` 现状。②device-flow 浏览器授权环节无人配合，未实跑（既有功能，本需求未改动）；测试时 GHC 账号凭证沿用本机已登录的 `gho_`，账号末态保持 `idle`，测试用户已停用并吊销其全部 Key。
