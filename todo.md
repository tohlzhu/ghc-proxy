# TODO

请整体分析 ghc-proxy 项目代码，修复、实现以下任务。

## 需求背景

1. GHC Proxy 项目后端、前端开发基本完成，GHC 账户 device-flow 流程已由人类员工实测通过。
2. **prompt 日志不在本需求范围内**：prompt 明细只流转给 Kafka，未留存在数据库，面板不提供 prompt 日志的读取/检索能力。
3. 当前 workspace 所在服务器已经登录一个 GHC 账号，你可以分析它的登录凭证保存机制来了解技术实现路径，也可以用它的 copilotTokens 执行测试，配置文件路径为 `/home/azureuser/.copilot/config.json`；测试时没有人类配合你执行 GitHub device flow 的浏览器登录授权，请在成功获得 device code 后跳过浏览器登录、授权设备的过程，在任务结束时指出你无法自动测试的部分功能。
4. 当前 shell 环境登录了一个 azure 账号，订阅名为 ME-MngEnvMCAP012397-zhuhonglei-1，如有必要可以用 azure cli 在 japan east 区域创建资源组 rg-dev2 部署必要的云资源，完成测试等开发任务（当前 workspace 所在 VM 位于 vnet-dev-jpe VNet 下，从当前服务器发起到测试资源的请求需要先打通 VNet Peering 才能基于内网 IP 访问，注意自己查询资源和网络现状）；**rg-dev2 和内部资源在前序实现时已经创建，可以重用；**

## 任务需求

待完成任务如下：

1. `Backend GHC Accounts` 页面缺少 Create Account 按钮，需要允许用户在页面上添加 1 个或多个 GHC 账号，这些账户输入 GH 用户名和对应的长效凭证（凭证可以为空）；提交后服务器发测试请求验证长效凭证的有效性，对于有效凭证、空凭证、无效凭证相应标记正确的账号状态，以允许用户在页面点 re-login 触发 device flow 流程。
2. `Client Examples` 页面默认 `Proxy base URL` 改用 `http://127.0.0.1:8080` ，这是当前项目默认部署的实际后端地址；该页面的所有 Copy 按钮边放一个 `Browser Test` 按钮，按钮功能是依据对应例子调用的文本从浏览器发起一次请求，将结果弹窗展示（注意要自动格式化，方便阅读）。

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

两项任务均已实现，前后端功能匹配，全部测试通过。

### ✅ 任务 1：Accounts 页 Create Account（批量添加 + 凭证校验）

- 前端 `Accounts.tsx` 新增 **Create Account** 按钮与弹窗：可动态增删多行，每行输入 GH 用户名 + **可选**长效凭证（`type=password`）；提交到 `POST /admin/accounts`，回显每个账号校验结果（`idle`/`quarantined`）并提示对 `quarantined` 行去点 Re-login。
- 后端 `POST /admin/accounts` 改为批量 `{accounts:[{login, oauth_token?, plan?, api_base?}]}`；新增 `credential/validate.py::validate_credential`——复用 token service 解析 bearer + `GET /models` 探测（与 refresher 同源逻辑）：**有效→idle、空/无效/上游拒绝→quarantined、暂态(5xx/429/网络)→quarantined（结论不明绝不乐观置 idle）**。新增 `repo.create_account`（有效凭证加密入库，空/无效凭证不覆盖既有凭证/路由，bound/logging_in/disabled 账号保留状态不降级）。
- **凭证只接收、校验，校验通过才刷新加密入库，响应/日志绝不回显**（仅返回 `{id,login,status,valid,last_error}`）。
- 校验逻辑已用**本机真实 `gho_` 凭证**实测：有效→idle、空→quarantined（不打网络）、伪造→quarantined（换取端点 401）。

### ✅ 任务 2：Examples 页默认 URL + Browser Test

- 默认 `Proxy base URL` 改为 `http://127.0.0.1:8080`（`DEFAULT_BASE_URL`，本项目默认部署地址）。
- 每段示例的 Copy 按钮边新增 **Browser Test** 按钮：curl 示例依据同源请求描述符（`Snippet.request`，与 curl 单一真相同源）从浏览器 `fetch` 发起同一请求；Codex / Claude Code config 示例则发起其固定模型会发送的代表性请求。响应经 `prettyPrintBody`/`formatBrowserTestResult` **自动格式化**（JSON 缩进 + HTTP 状态摘要）后弹窗展示；失败给出 `formatBrowserTestError` 排错指引。
- 为支持跨源调用，proxy 应用挂载可配置 `CORSMiddleware`（`server.cors_allow_origins`，默认 `*`）。

### 测试与部署

- 后端 `pytest`：**180 项全绿**（含凭证校验 / Create Account / CORS 新增 22 项）。
- 前端 `npm test`（vitest）：**29 项全绿**；`npm run build`（tsc 严格 + Vite）通过。
- Azure `rg-dev2`（japaneast）docker-compose 全栈经 VNet Peering 重新部署本次变更并端到端验证（详见 README“测试与部署状态”）。

### 无法自动测试的部分

- **Device Flow 浏览器授权**：`Re-login` 的 `start` 能成功取得 device code，但 `poll` 需要人类在浏览器打开 `verification_uri` 输入 `user_code` 完成授权——本次测试无人配合，故只验证到「成功取得 device code」为止，授权完成后的 `poll→idle` 路径由单测（`FakeDeviceFlow`）覆盖。
- **Browser Test 的真实浏览器交互**：按钮逻辑（请求构造、CORS、响应格式化）已由后端 CORS 测试 + 前端纯函数单测覆盖，并经 curl 形态对部署 proxy 实测 9/9 模型 200；但「在真实浏览器里点击按钮并看到弹窗」这一 UI 交互无法在无头环境自动化。
