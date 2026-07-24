import { describe, it, expect } from "vitest";
import {
  DEFAULT_BASE_URL,
  EXAMPLE_MODELS,
  buildExamples,
  formatBrowserTestError,
  formatBrowserTestResult,
  prettyPrintBody,
} from "./examples";

const opts = { baseUrl: "http://proxy.example:8080", apiKey: "ghcp_PLACEHOLDER_KEY" };

// The exact model set the console must document (todo.md task 3).
const REQUIRED_MODELS = [
  "gpt-5.6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.3-codex",
  "claude-opus-4.8",
  "claude-sonnet-5",
  "claude-sonnet-4.6",
  "gemini-3.5-flash",
  "mai-code-1-flash-internal",
];

// Endpoint each model actually serves, verified live against the deployed proxy
// (rg-dev2) on 2026-06-15: the GPT-5.x family and mai-code only accept
// /v1/responses (they 4xx on /chat/completions), gemini only accepts
// /chat/completions, and Claude uses the Anthropic /v1/messages dialect.
const EXPECTED_PATH: Record<string, string> = {
  "gpt-5.6-luna": "/v1/responses",
  "gpt-5.6-sol": "/v1/responses",
  "gpt-5.6-terra": "/v1/responses",
  "gpt-5.5": "/v1/responses",
  "gpt-5.4": "/v1/responses",
  "gpt-5.4-mini": "/v1/responses",
  "gpt-5.4-nano": "/v1/responses",
  "gpt-5.3-codex": "/v1/responses",
  "mai-code-1-flash-internal": "/v1/responses",
  "gemini-3.5-flash": "/v1/chat/completions",
  "claude-opus-4.8": "/v1/messages",
  "claude-sonnet-5": "/v1/messages",
  "claude-sonnet-4.6": "/v1/messages",
};

describe("EXAMPLE_MODELS", () => {
  it("lists exactly the models required by the spec", () => {
    expect(EXAMPLE_MODELS.map((m) => m.model)).toEqual(REQUIRED_MODELS);
  });

  it("uses the exact names and dialects for the newly supported models", () => {
    const modelDetails = Object.fromEntries(
      EXAMPLE_MODELS.map(({ model, label, dialect }) => [model, { label, dialect }]),
    );

    expect(modelDetails).toMatchObject({
      "gpt-5.6-luna": { label: "GPT-5.6 Luna", dialect: "responses" },
      "gpt-5.6-terra": { label: "GPT-5.6 Terra", dialect: "responses" },
      "gpt-5.6-sol": { label: "GPT-5.6 Sol", dialect: "responses" },
      "claude-sonnet-5": { label: "Claude Sonnet 5", dialect: "anthropic" },
    });
  });
});

describe("buildExamples", () => {
  it("produces a curl snippet for every required model that names that model", () => {
    const groups = buildExamples(opts);
    const curlCodes = groups
      .flatMap((g) => g.snippets)
      .filter((s) => s.code.startsWith("curl"))
      .map((s) => s.code);
    for (const model of REQUIRED_MODELS) {
      const hit = curlCodes.find((c) => c.includes(`"model":"${model}"`) || c.includes(`"model": "${model}"`));
      expect(hit, `missing curl for ${model}`).toBeTruthy();
    }
  });

  it("routes each model to the endpoint the upstream actually serves it on", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    for (const [model, path] of Object.entries(EXPECTED_PATH)) {
      const s = snippets.find((x) => x.code.includes(`"model":"${model}"`));
      expect(s, `missing curl for ${model}`).toBeTruthy();
      expect(s!.code, `${model} should target ${path}`).toContain(`${opts.baseUrl}${path}`);
    }
  });

  it("routes Claude models to the Anthropic endpoint with x-api-key + max_tokens", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    const claude = snippets.find((s) => s.code.includes('"model":"claude-opus-4.8"'));
    expect(claude).toBeTruthy();
    expect(claude!.code).toContain("/v1/messages");
    expect(claude!.code).toContain("x-api-key:");
    expect(claude!.code).toContain("max_tokens");
  });

  it("uses a Bearer key for the OpenAI-dialect endpoints (chat + responses)", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    for (const model of ["gpt-5.5", "gemini-3.5-flash", "mai-code-1-flash-internal"]) {
      const s = snippets.find((x) => x.code.includes(`"model":"${model}"`));
      expect(s, `missing curl for ${model}`).toBeTruthy();
      expect(s!.code).toContain("authorization: Bearer");
    }
  });

  it("sends an `input` field to /v1/responses and `messages` to /v1/chat/completions", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    const resp = snippets.find((s) => s.code.includes('"model":"gpt-5.5"'));
    expect(resp!.code).toContain("/v1/responses");
    expect(resp!.code).toContain('"input"');
    const chat = snippets.find((s) => s.code.includes('"model":"gemini-3.5-flash"'));
    expect(chat!.code).toContain("/v1/chat/completions");
    expect(chat!.code).toContain('"messages"');
  });

  it("substitutes the provided base URL and API key into every snippet (no hard-coded secrets)", () => {
    const groups = buildExamples(opts);
    for (const s of groups.flatMap((g) => g.snippets)) {
      // Any snippet that references a host must use the configured one.
      if (s.code.includes("http://") || s.code.includes("https://")) {
        expect(s.code).toContain(opts.baseUrl);
      }
      // No real-looking gho_/ghu_ upstream tokens must ever appear.
      expect(s.code).not.toMatch(/gh[ou]_[A-Za-z0-9]{20,}/);
    }
  });

  it("includes a Codex config.toml example for gpt-5.5 pointing at the proxy /v1", () => {
    const groups = buildExamples(opts);
    const codex = groups
      .flatMap((g) => g.snippets)
      .find((s) => s.code.includes("model_providers"));
    expect(codex, "missing codex config.toml snippet").toBeTruthy();
    expect(codex!.language).toBe("toml");
    expect(codex!.code).toContain('model = "gpt-5.5"');
    expect(codex!.code).toContain(`base_url = "${opts.baseUrl}/v1"`);
    expect(codex!.code).toContain('wire_api = "responses"');
  });

  it("includes a Claude Code config example for claude-opus-4.8 pointing at the proxy", () => {
    const groups = buildExamples(opts);
    const cc = groups
      .flatMap((g) => g.snippets)
      .find((s) => s.code.includes("ANTHROPIC_BASE_URL"));
    expect(cc, "missing claude code config snippet").toBeTruthy();
    expect(cc!.code).toContain(`ANTHROPIC_BASE_URL=${opts.baseUrl}`);
    expect(cc!.code).toContain(`ANTHROPIC_AUTH_TOKEN=${opts.apiKey}`);
    expect(cc!.code).toContain("unset ANTHROPIC_API_KEY");
    expect(cc!.code).toContain("claude-opus-4.8");
  });

  it("gives every snippet a unique id (needed for per-snippet copy state)", () => {
    const ids = buildExamples(opts)
      .flatMap((g) => g.snippets)
      .map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("attaches a replayable request to every curl snippet that matches the curl", () => {
    const curls = buildExamples(opts)
      .flatMap((g) => g.snippets)
      .filter((s) => s.code.startsWith("curl"));
    expect(curls.length).toBe(EXAMPLE_MODELS.length);
    for (const s of curls) {
      expect(s.request, `${s.id} should carry a request`).toBeTruthy();
      const req = s.request!;
      // the curl must hit the same URL and (for POST) the same body the request uses
      expect(s.code).toContain(req.url);
      if (req.method === "POST") {
        expect(req.body).toBeTruthy();
        expect(s.code).toContain(req.body!);
      }
      // headers in the request appear in the curl as -H lines
      for (const [k, v] of Object.entries(req.headers)) {
        expect(s.code).toContain(`${k}: ${v}`);
      }
    }
  });

  it("routes each request descriptor to the upstream-served endpoint and dialect", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    const reqOf = (model: string) =>
      snippets.find((s) => s.code.includes(`"model":"${model}"`))!.request!;
    // responses dialect: /v1/responses + Bearer + input
    const gpt = reqOf("gpt-5.5");
    expect(gpt.url).toBe(`${opts.baseUrl}/v1/responses`);
    expect(gpt.headers.authorization).toContain("Bearer");
    expect(gpt.body).toContain('"input"');
    // chat dialect: /v1/chat/completions + Bearer + messages
    const gem = reqOf("gemini-3.5-flash");
    expect(gem.url).toBe(`${opts.baseUrl}/v1/chat/completions`);
    expect(gem.body).toContain('"messages"');
    // anthropic dialect: /v1/messages + x-api-key + max_tokens
    const claude = reqOf("claude-opus-4.8");
    expect(claude.url).toBe(`${opts.baseUrl}/v1/messages`);
    expect(claude.headers["x-api-key"]).toBeTruthy();
    expect(claude.body).toContain("max_tokens");
  });

  it("attaches a Browser Test request to every snippet, including configs", () => {
    const snippets = buildExamples(opts).flatMap((g) => g.snippets);
    for (const s of snippets) {
      expect(s.request, `${s.id} should carry a request`).toBeTruthy();
    }

    const codex = snippets.find((s) => s.id === "config-codex")!;
    expect(codex.request!.url).toBe(`${opts.baseUrl}/v1/responses`);
    expect(codex.request!.body).toContain('"model":"gpt-5.5"');

    const claudeCode = snippets.find((s) => s.id === "config-claude-code")!;
    expect(claudeCode.request!.url).toBe(`${opts.baseUrl}/v1/messages`);
    expect(claudeCode.request!.body).toContain('"model":"claude-opus-4.8"');
  });
});

describe("DEFAULT_BASE_URL", () => {
  it("is the project's actual default local proxy address", () => {
    expect(DEFAULT_BASE_URL).toBe("http://127.0.0.1:8080");
  });

  it("is what buildExamples uses when given the default base", () => {
    const groups = buildExamples({ baseUrl: DEFAULT_BASE_URL, apiKey: "ghcp_x" });
    const first = groups[0].snippets[0];
    expect(first.request!.url.startsWith(DEFAULT_BASE_URL)).toBe(true);
  });
});

describe("prettyPrintBody", () => {
  it("re-indents JSON for readability", () => {
    const out = prettyPrintBody('{"a":1,"b":{"c":2}}', "application/json");
    expect(out).toBe('{\n  "a": 1,\n  "b": {\n    "c": 2\n  }\n}');
  });

  it("detects JSON even without a content-type", () => {
    expect(prettyPrintBody('[1,2,3]')).toBe("[\n  1,\n  2,\n  3\n]");
  });

  it("passes non-JSON text through trimmed", () => {
    expect(prettyPrintBody("  not json  ", "text/plain")).toBe("not json");
  });

  it("falls back to raw text when content-type lies about JSON", () => {
    expect(prettyPrintBody("oops not json", "application/json")).toBe("oops not json");
  });
});

describe("formatBrowserTestResult", () => {
  it("marks 2xx as ok with a checkmark summary", () => {
    const r = formatBrowserTestResult(200, "OK", '{"hello":"world"}', "application/json");
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
    expect(r.summary).toContain("200");
    expect(r.formattedBody).toContain('"hello": "world"');
  });

  it("marks non-2xx as not ok and still formats the body", () => {
    const r = formatBrowserTestResult(401, "Unauthorized", '{"error":"nope"}');
    expect(r.ok).toBe(false);
    expect(r.summary).toContain("401");
    expect(r.formattedBody).toContain('"error": "nope"');
  });

  it("shows a placeholder for an empty body", () => {
    const r = formatBrowserTestResult(204, "No Content", "");
    expect(r.formattedBody).toContain("empty");
  });
});

describe("formatBrowserTestError", () => {
  it("reports a non-completing request with guidance and null status", () => {
    const r = formatBrowserTestError(new TypeError("Failed to fetch"));
    expect(r.ok).toBe(false);
    expect(r.status).toBeNull();
    expect(r.formattedBody).toContain("Failed to fetch");
    expect(r.formattedBody.toLowerCase()).toContain("cors");
  });
});
