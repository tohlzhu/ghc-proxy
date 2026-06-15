import { useMemo, useState } from "react";
import { CopyButton, Modal } from "../components";
import {
  BrowserTestResult,
  DEFAULT_BASE_URL,
  PLACEHOLDER_KEY,
  Snippet,
  SnippetRequest,
  buildExamples,
  formatBrowserTestError,
  formatBrowserTestResult,
} from "../examples";

// Reference page: ready-to-copy curl commands for every documented model, plus
// local client configs for Codex and Claude Code. The base URL and key fields
// are editable so an operator can paste their own values and copy a runnable
// command. Each snippet also has a "Browser Test" button that replays either the
// exact curl request or the representative request for the shown client config —
// values stay in the browser; the only network call is the test itself.

// Replay a snippet's request from the browser and format the outcome.
async function runBrowserTest(req: SnippetRequest): Promise<BrowserTestResult> {
  try {
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
    });
    const text = await resp.text();
    return formatBrowserTestResult(
      resp.status,
      resp.statusText,
      text,
      resp.headers.get("content-type") || "",
    );
  } catch (e) {
    return formatBrowserTestError(e);
  }
}

export default function Examples() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [apiKey, setApiKey] = useState("");

  // Browser Test popup state.
  const [testTitle, setTestTitle] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<BrowserTestResult | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const groups = useMemo(
    () =>
      buildExamples({
        baseUrl: baseUrl.trim() || DEFAULT_BASE_URL,
        apiKey: apiKey.trim() || PLACEHOLDER_KEY,
      }),
    [baseUrl, apiKey],
  );

  const test = async (s: Snippet) => {
    if (!s.request) return;
    setTestingId(s.id);
    setTestTitle(s.title);
    setTestResult(null);
    const result = await runBrowserTest(s.request);
    setTestResult(result);
    setTestingId(null);
  };

  return (
    <div>
      <h2>Client Examples</h2>
      <p className="muted">
        Example invocations for the proxy endpoint. Set your proxy base URL and a
        proxy key below to copy runnable commands, or hit <strong>Browser Test</strong>{" "}
        to fire the request from this page and see the formatted response. Values
        stay in your browser — nothing is sent except the test you trigger.
      </p>

      <div className="card">
        <div className="row">
          <div className="field" style={{ margin: 0, flex: 1 }}>
            <label>Proxy base URL</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={DEFAULT_BASE_URL}
              style={{ width: "100%" }}
            />
          </div>
          <div className="field" style={{ margin: 0, flex: 1 }}>
            <label>Proxy key (optional — placeholder used if blank)</label>
            <input
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={PLACEHOLDER_KEY}
              style={{ width: "100%" }}
            />
          </div>
        </div>
      </div>

      {groups.map((g) => (
        <div className="card" key={g.title}>
          <h3>{g.title}</h3>
          <p className="muted">{g.description}</p>
          {g.snippets.map((s) => (
            <div className="snippet" key={s.id}>
              <div className="snippet-head">
                <span className="muted mono">{s.title}</span>
                <div className="row" style={{ margin: 0 }}>
                  {s.request && (
                    <button
                      onClick={() => test(s)}
                      disabled={testingId === s.id}
                      title="Send this request from your browser"
                    >
                      {testingId === s.id ? "Testing…" : "Browser Test"}
                    </button>
                  )}
                  <CopyButton text={s.code} className="secondary" />
                </div>
              </div>
              <pre className="codeblock mono">
                <code>{s.code}</code>
              </pre>
            </div>
          ))}
        </div>
      ))}

      {testTitle && (
        <Modal
          onClose={() => {
            setTestTitle(null);
            setTestResult(null);
          }}
        >
          <h3>Browser Test — {testTitle}</h3>
          {!testResult ? (
            <p className="muted">Sending request…</p>
          ) : (
            <>
              <p className={testResult.ok ? "muted" : "error"} style={{ fontWeight: 600 }}>
                {testResult.summary}
              </p>
              <div className="keybox mono email-preview">
                <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>
                  {testResult.formattedBody}
                </pre>
              </div>
            </>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            {testResult && (
              <CopyButton text={testResult.formattedBody} label="Copy response" />
            )}
            <button
              className="secondary"
              onClick={() => {
                setTestTitle(null);
                setTestResult(null);
              }}
            >
              Close
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
