# TODO

请整体分析 ghc-proxy 项目代码，修复、实现以下任务。

## 需求背景

1. GHC Proxy 项目后端、前端开发基本完成，GHC 账户 device-flow 流程已由人类员工实测通过。
2. **prompt 日志不在本需求范围内**：prompt 明细只流转给 Kafka，未留存在数据库，面板不提供 prompt 日志的读取/检索能力。
3. 当前 workspace 所在服务器已经登录一个 GHC 账号（配置文件路径为 `/home/azureuser/.copilot/config.json`），你可以分析它的登录凭证保存机制来了解技术实现路径，也可以用 `config.json` 中的 copilotTokens 内容填充到 Account 页面以执行 re-login 以外的所有测试；测试时没有人类配合你执行 GitHub device flow 的浏览器登录授权，请在成功获得 device code 后跳过浏览器登录、授权设备的过程，在任务结束时指出你无法自动测试的部分功能。
4. 当前 shell 环境登录了一个 azure 账号，订阅名为 ME-MngEnvMCAP012397-zhuhonglei-1，如有必要可以用 azure cli 在 japan east 区域创建资源组 rg-dev2 部署必要的云资源，完成测试等开发任务（当前 workspace 所在 VM 位于 vnet-dev-jpe VNet 下，从当前服务器发起到测试资源的请求需要先打通 VNet Peering 才能基于内网 IP 访问，注意自己查询资源和网络现状）；**rg-dev2 和内部资源在前序实现时已经创建，可以重用；**
5. GitHub Copilot 现在可用 GPT-5.6 Luna/Terra/Sol 模型，这三个模型智能水平从低到高，成本也从低到高。需要深度规划时优先使用 Sol ，任务难度不高可以用 Terra ，如果是极其简单的数据清洗则选择 Luna 。（你可以搜索相关 OpenAI 文档，并以你的见解重写现在这条需求背景）

## 任务需求

待完成任务如下：

1. 近期 github copilot 服务端对换取 token 的请求过程有限流或者不太清楚做了什么限制，导致当前项目代码尝试换取短效 token 时报错（用户侧发起任何模型调用都会出下面这个错，导致收到 503 报错，无法继续使用），日志如下：

```txt
INFO:     172.18.0.1:34088 - "OPTIONS /v1/responses HTTP/1.1" 200 OK
2026-07-22 05:43:07,950 INFO httpx HTTP Request: GET https://api.github.com/copilot_internal/v2/token "HTTP/1.1 403 Forbidden"
INFO:     172.18.0.1:34088 - "POST /v1/responses HTTP/1.1" 503 Service Unavailable
INFO:     127.0.0.1:56510 - "GET /healthz HTTP/1.1" 200 OK
```

请测试、定位错误原因。在本机登录的 copilot 用户使用了 cli （gho token），按说不应该触发换 token 的过程，也不会进一步触发换 token 的 403。修复时注意 gho token 的使用流程不应该触发换临时 token。
2. 如果使用 ghu token，由于无法获得可以测试的值，请搜索 OpenCode、LiteLLM 等开源项目相关信息，确定 ghu token 的正确处理方法。
3. 如有必要，可以逆向分析 github copilot 项目的源码。

## 交付条件

1. **实现功能并完成所有测试**，如果有变更，要保证前端、后端代码互相功能匹配，实现目标需求。
2. 文档同步更新：README 及项目设计过程中创建的示例。
3. 所有脚本和配置均使用占位符，不写入真实租户 ID、密钥、token 或客户敏感信息。
4. 利用本地环境 Azure CLI 账号和 Azure 资源执行完整的部署测试。

## 注意事项

- 复用现有数据模型（`src/ghcproxy/db/schema.sql`）与 repo 方法（`src/ghcproxy/db/repo.py`），按需补充只读查询/状态变更方法。
- Key 一律只存哈希（`api_keys.key_hash`），面板任何场景都不得回显明文或哈希，明文仅在签发瞬间返回一次。
- 检查 `.gitignore` 合理性，前端构建产物（如 `node_modules/`、`dist/`）不入库。
- 根据任务难度、子任务隔离情况自动创建 subagent 完成任务，注意只在 GPT-5.6 Luna/Terra/Sol 中选择合适强度的模型。
- 在适当环节调用 rubber duck 功能检查计划或者交付物。
