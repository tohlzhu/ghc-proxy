// Pure content model for the "Examples" page (no React/DOM here, so it is unit
// tested directly — mirrors the email.ts / email.test.ts pattern).
//
// Given a proxy base URL and a placeholder API key, it renders ready-to-copy
// snippets: one curl per documented model, plus local client configs for
// Codex (OpenAI Responses dialect) and Claude Code (Anthropic dialect).
//
// Routing rules — the front-end endpoint is the OpenAI/Anthropic dialect, but
// the UPSTREAM only serves a given model on a specific endpoint. Verified live
// against the deployed proxy (rg-dev2) on 2026-06-15:
//   * "responses"  -> POST /v1/responses         (Bearer; body has `input`).
//        GPT-5.x family + mai-code only work here — they 4xx on chat.
//   * "chat"       -> POST /v1/chat/completions   (Bearer; body has `messages`).
//        gemini-3.5-flash only works here — it 4xx's on /responses.
//   * "anthropic"  -> POST /v1/messages           (x-api-key; body has `messages`+`max_tokens`).
//        Claude models.
export type Dialect = "chat" | "responses" | "anthropic";

export interface ExampleModel {
  model: string;
  dialect: Dialect;
  // Short human label for the family, shown next to the snippet.
  label: string;
}

export interface Snippet {
  id: string;
  title: string;
  language: "bash" | "toml";
  code: string;
}

export interface ExampleGroup {
  title: string;
  description: string;
  snippets: Snippet[];
}

export interface ExampleOptions {
  baseUrl: string; // e.g. http://<proxy-host>:8080  (no trailing slash)
  apiKey: string; // placeholder proxy key, e.g. ghcp_<key>
}

// The exact set the console documents. Order is meaningful (rendered top-down).
// `dialect` is the endpoint the upstream actually serves the model on (see above).
export const EXAMPLE_MODELS: ExampleModel[] = [
  { model: "gpt-5.5", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4-mini", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4-nano", dialect: "responses", label: "GPT" },
  { model: "gpt-5.3-codex", dialect: "responses", label: "GPT (Codex)" },
  { model: "claude-opus-4.8", dialect: "anthropic", label: "Claude" },
  { model: "claude-sonnet-4.6", dialect: "anthropic", label: "Claude" },
  { model: "gemini-3.5-flash", dialect: "chat", label: "Gemini" },
  { model: "mai-code-1-flash-internal", dialect: "responses", label: "MAI" },
];

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function chatCurl(base: string, key: string, model: string): string {
  return [
    `curl ${base}/v1/chat/completions \\`,
    `  -H "authorization: Bearer ${key}" \\`,
    `  -H "content-type: application/json" \\`,
    `  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello!"}]}'`,
  ].join("\n");
}

function responsesCurl(base: string, key: string, model: string): string {
  return [
    `curl ${base}/v1/responses \\`,
    `  -H "authorization: Bearer ${key}" \\`,
    `  -H "content-type: application/json" \\`,
    `  -d '{"model":"${model}","input":"Hello!"}'`,
  ].join("\n");
}

function anthropicCurl(base: string, key: string, model: string): string {
  return [
    `curl ${base}/v1/messages \\`,
    `  -H "x-api-key: ${key}" \\`,
    `  -H "anthropic-version: 2023-06-01" \\`,
    `  -H "content-type: application/json" \\`,
    `  -d '{"model":"${model}","max_tokens":256,` +
      `"messages":[{"role":"user","content":"Hello!"}]}'`,
  ].join("\n");
}

function curlFor(base: string, key: string, m: ExampleModel): string {
  switch (m.dialect) {
    case "anthropic":
      return anthropicCurl(base, key, m.model);
    case "responses":
      return responsesCurl(base, key, m.model);
    case "chat":
      return chatCurl(base, key, m.model);
  }
}

function codexConfig(base: string): string {
  // Codex CLI ~/.codex/config.toml — custom OpenAI-compatible provider.
  // The proxy key lives in the env var named by env_key (never in the file).
  return [
    `# ~/.codex/config.toml`,
    `model = "gpt-5.5"`,
    `model_provider = "ghcproxy"`,
    ``,
    `[model_providers.ghcproxy]`,
    `name = "GHC Proxy"`,
    `base_url = "${base}/v1"`,
    `env_key = "GHCPROXY_API_KEY"   # export GHCPROXY_API_KEY=ghcp_<key>`,
    `wire_api = "responses"`,
  ].join("\n");
}

function claudeCodeConfig(base: string, key: string): string {
  // Claude Code is pointed at the proxy via environment variables; it speaks
  // the Anthropic dialect against /v1/messages.
  return [
    `# Claude Code — point it at the proxy (Anthropic dialect)`,
    `export ANTHROPIC_BASE_URL=${base}`,
    `export ANTHROPIC_API_KEY=${key}`,
    `export ANTHROPIC_MODEL=claude-opus-4.8`,
    ``,
    `claude`,
  ].join("\n");
}

export function buildExamples(opts: ExampleOptions): ExampleGroup[] {
  const base = trimBase(opts.baseUrl);
  const key = opts.apiKey;

  const curlSnippets: Snippet[] = EXAMPLE_MODELS.map((m) => ({
    id: `curl-${m.model}`,
    title: `${m.label} — ${m.model}`,
    language: "bash",
    code: curlFor(base, key, m),
  }));

  return [
    {
      title: "Call any model with curl",
      description:
        "One request per model, each targeting the endpoint the upstream serves " +
        "it on: GPT-5.x and mai-code use /v1/responses (Bearer, `input`); " +
        "gemini uses /v1/chat/completions (Bearer, `messages`); Claude uses " +
        "/v1/messages (x-api-key, `messages` + max_tokens). Replace the base URL " +
        "and key with your own.",
      snippets: curlSnippets,
    },
    {
      title: "Configure Codex",
      description:
        "Codex CLI talks to the proxy as a custom OpenAI-compatible provider " +
        "(Responses API). Example pins gpt-5.5.",
      snippets: [
        {
          id: "config-codex",
          title: "~/.codex/config.toml",
          language: "toml",
          code: codexConfig(base),
        },
      ],
    },
    {
      title: "Configure Claude Code",
      description:
        "Claude Code is pointed at the proxy via environment variables and " +
        "speaks the Anthropic dialect. Example pins claude-opus-4.8.",
      snippets: [
        {
          id: "config-claude-code",
          title: "Claude Code environment",
          language: "bash",
          code: claudeCodeConfig(base, key),
        },
      ],
    },
  ];
}
