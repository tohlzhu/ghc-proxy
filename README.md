# GHC Proxy

GHC Proxy wraps the GitHub Copilot model API as a unified endpoint compatible
with **Claude Code**, **Codex**, and **OpenClaw**. It provides per-user backend
account assignment, proxy-key lifecycle management, centralized usage
accounting, and an operator console.

All repository configuration and examples use placeholders. Do not commit
tenant IDs, credentials, tokens, or customer data.

## Highlights

- **Explicit 1:1 assignment:** creating or enabling a user requires the
  operator to select an idle backend account, which is then claimed atomically.
  Requests never create an implicit binding.
- **Safe lifecycle operations:** disabling a user revokes all keys, releases
  its account, and invalidates cached authorization. Deleting a bound account
  safely disables the affected user and revokes its keys.
- **Credential resilience:** supports direct CLI OAuth credentials and
  exchanged editor credentials; transient or ambiguous authorization failures
  do not quarantine accounts.
- **Protocol compatibility:** supports OpenAI chat/responses and Anthropic
  Messages, including streaming and native Anthropic token counting.
- **Operator console:** administer users, keys, backend accounts, bindings,
  usage rollups, Device Flow re-login, and client examples.

Prompt details are sent only to Kafka. They are neither stored in the
database nor exposed by the console.

CLI-issued `gho_` credentials are sent directly to the Copilot model API and
never to `api.github.com/copilot_internal/v2/token`. Editor-issued `ghu_`
credentials use that endpoint with `Authorization: token <ghu_...>` to obtain
the short-lived bearer used by the model API. When the exchange returns a
plan-specific `endpoints.api`, the proxy validates, uses, and persists that
HTTPS `*.githubcopilot.com` endpoint.

## Documentation map

| Document | Use it for |
|---|---|
| [Design document](./ghc-proxy-design.md) | Architecture, credential flows, data model, routing, API contracts, deployment topology, and operational rationale. |
| This README | Getting started, repository layout, local commands, and links to deeper documentation. |
| [Examples](./examples/README.md) | Early TypeScript reference implementation and example deployment material. |
| [Kubernetes deployment](./deploy/k8s/README.md) | Kubernetes-specific deployment instructions. |

## Quick start

```bash
cd deploy/docker
DATA_KEY_B64=$(python3 -c 'import base64,os;print(base64.b64encode(os.urandom(32)).decode())') \
ADMIN_TOKEN=my_admin_token \
docker compose up -d --build
```

The operator console is available at `http://localhost:8081`. Sign in with
the `ADMIN_TOKEN` value.

1. Add a valid backend account in **Backend GHC Accounts**.
2. Create a front-end user in **Front-end Users & Keys**, then select the idle
   backend account to bind. Creation returns the proxy key exactly once.
3. Configure a supported client with the proxy URL and the issued proxy key.

### Harness compatibility

Claude Code requests are forwarded to Copilot's native Anthropic Messages API;
Codex requests are forwarded to Copilot's native OpenAI Responses API. The
proxy does not translate either protocol or rewrite conversation history.

For Claude Code, the compatibility layer only:

- maps known dated/dashed Claude model aliases to Copilot's canonical IDs;
- removes unsupported `cache_control.scope` while preserving cache controls;
- forwards only Copilot-supported Anthropic beta values;
- removes an OpenAI-style terminal `data: [DONE]` frame from Anthropic streams;
- exposes native `POST /v1/messages/count_tokens`.

Codex uses `POST /v1/responses` byte-for-byte. `/v1/responses/compact` is not
advertised because it has not been confirmed on the Copilot model endpoint.

### API examples

Create a backend account:

```bash
curl -X POST http://localhost:8080/admin/accounts \
  -H 'x-admin-token: my_admin_token' \
  -H 'content-type: application/json' \
  -d '{"accounts":[{"login":"<github-login>","oauth_token":"<gho_or_ghu_token>"}]}'
```

Create a user and issue its default key:

```bash
curl -X POST http://localhost:8080/admin/users \
  -H 'x-admin-token: my_admin_token' \
  -H 'content-type: application/json' \
  -d '{"external_id":"alice","account_id":"<idle-account-uuid>"}'
```

Call a GPT-5.6 model through the Responses API:

```bash
curl http://localhost:8080/v1/responses \
  -H 'authorization: Bearer ghcp_<key>' \
  -H 'content-type: application/json' \
  -d '{"model":"gpt-5.6-sol","input":"hi"}'
```

The console's **Client Examples** page has copyable and browser-testable
examples for GPT-5.6 Luna/Sol/Terra, Claude Sonnet 5, and the other supported
models.

For Claude Code, set `ANTHROPIC_AUTH_TOKEN` to the proxy key and leave
`ANTHROPIC_API_KEY` unset so a custom `ANTHROPIC_BASE_URL` uses bearer
authentication:

```bash
export ANTHROPIC_BASE_URL=http://localhost:8080
export ANTHROPIC_AUTH_TOKEN=ghcp_YOUR_KEY
unset ANTHROPIC_API_KEY
export ANTHROPIC_MODEL=claude-opus-4.8
claude
```

For a local smoke test, export a placeholder-replaced proxy key and run:

```bash
export GHCP_TOKEN="ghcp_YOUR_KEY"
./scripts/ping-models.sh gpt-5.6-luna gpt-5.6-terra gpt-5.6-sol claude-sonnet-5
```

The script sends GPT models to `/v1/responses` and Claude Sonnet 5 to
`/v1/messages`, matching the Client Examples page.

## Local development

```bash
pip install -e ".[dev]"
pytest -q

cd frontend
npm install
npm test
npm run build
```

## Repository layout

```text
src/ghcproxy/      Python proxy, admin API, credential handling, routing
frontend/          React operator console
tests/             Unit and API tests
deploy/docker/     Local Docker Compose stack
deploy/k8s/        Kubernetes manifests
examples/          Reference TypeScript implementation and deployment examples
```

## License

[MIT](./LICENSE)
