import { describe, it, expect } from "vitest";
import { EXAMPLE_MODELS, buildExamples } from "./examples";

const opts = { baseUrl: "http://proxy.example:8080", apiKey: "ghcp_PLACEHOLDER_KEY" };

// The exact model set the console must document (todo.md task 3).
const REQUIRED_MODELS = [
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.3-codex",
  "claude-opus-4.8",
  "claude-sonnet-4.6",
  "gemini-3.5-flash",
  "mai-code-1-flash-internal",
];

// Endpoint each model actually serves, verified live against the deployed proxy
// (rg-dev2) on 2026-06-15: the GPT-5.x family and mai-code only accept
// /v1/responses (they 4xx on /chat/completions), gemini only accepts
// /chat/completions, and Claude uses the Anthropic /v1/messages dialect.
const EXPECTED_PATH: Record<string, string> = {
  "gpt-5.5": "/v1/responses",
  "gpt-5.4": "/v1/responses",
  "gpt-5.4-mini": "/v1/responses",
  "gpt-5.4-nano": "/v1/responses",
  "gpt-5.3-codex": "/v1/responses",
  "mai-code-1-flash-internal": "/v1/responses",
  "gemini-3.5-flash": "/v1/chat/completions",
  "claude-opus-4.8": "/v1/messages",
  "claude-sonnet-4.6": "/v1/messages",
};

describe("EXAMPLE_MODELS", () => {
  it("lists exactly the models required by the spec", () => {
    expect(EXAMPLE_MODELS.map((m) => m.model)).toEqual(REQUIRED_MODELS);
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
    expect(cc!.code).toContain("ANTHROPIC_API_KEY=");
    expect(cc!.code).toContain("claude-opus-4.8");
  });

  it("gives every snippet a unique id (needed for per-snippet copy state)", () => {
    const ids = buildExamples(opts)
      .flatMap((g) => g.snippets)
      .map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
