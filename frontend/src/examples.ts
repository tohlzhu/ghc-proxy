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

// A replayable HTTP request for Browser Test. Curl snippets mirror this
// one-to-one; config snippets use the representative request their pinned
// client/model would send.
export interface SnippetRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string; // JSON string; omitted for GET
}

export interface Snippet {
  id: string;
  title: string;
  language: "bash" | "toml";
  code: string;
  // Request to run from Browser Test. For config snippets, this is the minimal
  // request that the configured client would send for the pinned example model.
  request?: SnippetRequest;
}

// The proxy's default local deployment address — the actual backend this
// project binds to (see ghc-proxy-design.md / docker-compose `proxy` :8080).
export const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

// Placeholder proxy key: shell-safe (no angle brackets) so a copied command
// fails loudly on auth rather than on a shell-redirection syntax error.
export const PLACEHOLDER_KEY = "ghcp_YOUR_KEY";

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
  { model: "gpt-5.6-luna", dialect: "responses", label: "GPT-5.6 Luna" },
  { model: "gpt-5.6-sol", dialect: "responses", label: "GPT-5.6 Sol" },
  { model: "gpt-5.6-terra", dialect: "responses", label: "GPT-5.6 Terra" },
  { model: "gpt-5.5", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4-mini", dialect: "responses", label: "GPT" },
  { model: "gpt-5.4-nano", dialect: "responses", label: "GPT" },
  { model: "gpt-5.3-codex", dialect: "responses", label: "GPT (Codex)" },
  { model: "claude-opus-4.8", dialect: "anthropic", label: "Claude" },
  { model: "claude-sonnet-5", dialect: "anthropic", label: "Claude Sonnet 5" },
  { model: "claude-sonnet-4.6", dialect: "anthropic", label: "Claude" },
  { model: "gemini-3.5-flash", dialect: "chat", label: "Gemini" },
  { model: "mai-code-1-flash-internal", dialect: "responses", label: "MAI" },
];

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

// Render a curl command from a request descriptor so the displayed snippet and
// the Browser Test request are guaranteed to match (single source of truth).
function curlFromRequest(req: SnippetRequest): string {
  const lines = [`curl ${req.url} \\`];
  const entries = Object.entries(req.headers);
  entries.forEach(([k, v], i) => {
    const last = i === entries.length - 1 && !req.body;
    lines.push(`  -H "${k}: ${v}"${last ? "" : " \\"}`);
  });
  if (req.body) lines.push(`  -d '${req.body}'`);
  return lines.join("\n");
}

// Build the (request, curl) pair for one model on the endpoint the upstream
// actually serves it on. The bodies/headers mirror the documented dialects.
function requestFor(base: string, key: string, m: ExampleModel): SnippetRequest {
  switch (m.dialect) {
    case "anthropic":
      return {
        method: "POST",
        url: `${base}/v1/messages`,
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: `{"model":"${m.model}","max_tokens":256,"messages":[{"role":"user","content":"Hello!"}]}`,
      };
    case "responses":
      return {
        method: "POST",
        url: `${base}/v1/responses`,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: `{"model":"${m.model}","input":"Hello!"}`,
      };
    case "chat":
      return {
        method: "POST",
        url: `${base}/v1/chat/completions`,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: `{"model":"${m.model}","messages":[{"role":"user","content":"Hello!"}]}`,
      };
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
  // the Anthropic dialect against /v1/messages. For a third-party base URL,
  // ANTHROPIC_AUTH_TOKEN selects bearer auth; do not leave an official
  // ANTHROPIC_API_KEY set in the environment.
  return [
    `# Claude Code — point it at the proxy (Anthropic dialect)`,
    `export ANTHROPIC_BASE_URL=${base}`,
    `export ANTHROPIC_AUTH_TOKEN=${key}`,
    `unset ANTHROPIC_API_KEY`,
    `export ANTHROPIC_MODEL=claude-opus-4.8`,
    ``,
    `claude`,
  ].join("\n");
}

export function buildExamples(opts: ExampleOptions): ExampleGroup[] {
  const base = trimBase(opts.baseUrl);
  const key = opts.apiKey;
  const codexRequest = requestFor(
    base, key, { model: "gpt-5.5", dialect: "responses", label: "GPT" },
  );
  const claudeCodeRequest = requestFor(
    base, key, { model: "claude-opus-4.8", dialect: "anthropic", label: "Claude" },
  );

  const curlSnippets: Snippet[] = EXAMPLE_MODELS.map((m) => {
    const request = requestFor(base, key, m);
    return {
      id: `curl-${m.model}`,
      title: `${m.label} — ${m.model}`,
      language: "bash" as const,
      code: curlFromRequest(request),
      request,
    };
  });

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
          request: codexRequest,
        },
      ],
    },
    {
      title: "Configure Claude Code",
      description:
        "Claude Code is pointed at the proxy via environment variables and " +
        "speaks the native Anthropic dialect. The custom endpoint uses " +
        "ANTHROPIC_AUTH_TOKEN; the example pins claude-opus-4.8.",
      snippets: [
        {
          id: "config-claude-code",
          title: "Claude Code environment",
          language: "bash",
          code: claudeCodeConfig(base, key),
          request: claudeCodeRequest,
        },
      ],
    },
  ];
}

// ---- Browser Test ---------------------------------------------------------
// The "Browser Test" button replays a snippet's request via fetch() and shows
// the formatted result. The fetch itself lives in the page (needs the DOM);
// the formatting below is pure so it can be unit-tested.

export interface BrowserTestResult {
  ok: boolean;
  status: number | null; // null => the request never completed (network/CORS)
  statusText: string;
  // Pretty, human-readable body (JSON re-indented when possible).
  formattedBody: string;
  // Short headline shown at the top of the popup.
  summary: string;
}

// Re-indent a JSON string for readability; pass non-JSON text through verbatim.
export function prettyPrintBody(raw: string, contentType = ""): string {
  const looksJson =
    contentType.includes("json") || /^\s*[[{]/.test(raw);
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      /* not valid JSON after all — fall through */
    }
  }
  return raw.trim();
}

// Build the result shown in the popup from a completed HTTP response's parts.
export function formatBrowserTestResult(
  status: number,
  statusText: string,
  rawBody: string,
  contentType = "",
): BrowserTestResult {
  const ok = status >= 200 && status < 300;
  const mark = ok ? "✅" : "⚠️";
  return {
    ok,
    status,
    statusText,
    formattedBody: prettyPrintBody(rawBody, contentType) || "(empty response body)",
    summary: `${mark} HTTP ${status}${statusText ? " " + statusText : ""}`,
  };
}

// Build the result shown when the request never completed (DNS/CORS/refused).
export function formatBrowserTestError(err: unknown): BrowserTestResult {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    status: null,
    statusText: "",
    formattedBody:
      `Request failed: ${msg}\n\n` +
      "The browser could not complete the request. Common causes:\n" +
      "  • the proxy is not reachable at the base URL above\n" +
      "  • cross-origin (CORS) blocked — serve the console from the proxy, or\n" +
      "    allow this origin via GHCPROXY_SERVER__CORS_ALLOW_ORIGINS\n" +
      "  • mixed content — an https page cannot call an http proxy",
    summary: "❌ Request did not complete",
  };
}
