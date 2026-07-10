# TODO

请整体分析 ghc-proxy 项目代码，修复、实现以下任务。

## 需求背景

1. GHC Proxy 项目后端、前端开发基本完成，GHC 账户 device-flow 流程已由人类员工实测通过。
2. **prompt 日志不在本需求范围内**：prompt 明细只流转给 Kafka，未留存在数据库，面板不提供 prompt 日志的读取/检索能力。
3. 当前 workspace 所在服务器已经登录一个 GHC 账号，你可以分析它的登录凭证保存机制来了解技术实现路径，也可以用它的 copilotTokens 执行测试，配置文件路径为 `/home/azureuser/.copilot/config.json`；测试时没有人类配合你执行 GitHub device flow 的浏览器登录授权，请在成功获得 device code 后跳过浏览器登录、授权设备的过程，在任务结束时指出你无法自动测试的部分功能。
4. 当前 shell 环境登录了一个 azure 账号，订阅名为 ME-MngEnvMCAP012397-zhuhonglei-1，如有必要可以用 azure cli 在 japan east 区域创建资源组 rg-dev2 部署必要的云资源，完成测试等开发任务（当前 workspace 所在 VM 位于 vnet-dev-jpe VNet 下，从当前服务器发起到测试资源的请求需要先打通 VNet Peering 才能基于内网 IP 访问，注意自己查询资源和网络现状）；**rg-dev2 和内部资源在前序实现时已经创建，可以重用；**
5. GitHub Copilot 现在可用 GPT-5.6 Luna/Sol/Terra 模型，这三个模型智能水平从低到高，成本也从低到高。需要深度规划时优先使用 Terra，任务难度不高可以用 Sol，如果是极其简单的数据清洗则选择 Luna。（你可以搜索相关 OpenAI 文档，了解以你的见解重写现在这条需求背景）

## 任务需求

待完成任务如下：

1. 在 User 被 Disable 之后，他的 Key 默认还是 active 状态，导致实际上还可以通过 key 调用模型。 --- 需要更正为 Disable 一个 User 时将他的 key 全部作废，不允许继续使用。
2. `Front-end Users & Keys`, `Backend GHC Accounts` 页面的列表都缺少删除按钮，没法删除创建的 User/Key/Account 。 --- 需要增加删除功能，允许删除 User/Key/Account ，删除时要注意更新 Bindings 和缓存。
3. ghc account 被 quanrantined 的触发条件很奇怪，偶尔会陷入莫名其妙的 quanrantined 状态，这块不做 device flow 登录没法测试（没有人类配合你测不了），请分析代码，看看有没有不合理的逻辑导致误触发，并修复；
4. User ↔ Account Bindings 绑定关系是使用 User 的 Key 第一次请求模型 api 时候触发的吗？需要修改为 enable 一个 User 时从可用的 account 中选择关联，如果当时没有可用的 account，则拒绝创建或 enable 该 User，要求操作人员首先增加更多可用的 account。这样避免绑定过程过于黑盒，管理员不好做判断。
5. GitHub Copilot 现在新支持 GPT-5.6 Luna/Sol/Terra，还有 Claude Sonnet 5，请在 Client Examples 页面增加对应的测试内容。

## 交付条件

1. **实现功能并完成所有测试**，如果有变更，要保证前端、后端代码互相功能匹配，实现目标需求。
2. 文档同步更新：README 及项目设计过程中创建的示例。
3. 所有脚本和配置均使用占位符，不写入真实租户 ID、密钥、token 或客户敏感信息。
4. 利用本地环境 Azure CLI 账号和 Azure 资源执行完整的部署测试。

## 注意事项

- 复用现有数据模型（`src/ghcproxy/db/schema.sql`）与 repo 方法（`src/ghcproxy/db/repo.py`），按需补充只读查询/状态变更方法。
- Key 一律只存哈希（`api_keys.key_hash`），面板任何场景都不得回显明文或哈希，明文仅在签发瞬间返回一次。
- 检查 `.gitignore` 合理性，前端构建产物（如 `node_modules/`、`dist/`）不入库。
- 根据任务难度、子任务隔离情况自动创建 subagent 完成任务，注意只在 GPT-5.6 Luna/Sol/Terra 中选择合适强度的模型。
