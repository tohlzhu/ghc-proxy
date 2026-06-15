import { useMemo, useState } from "react";
import { CopyButton } from "../components";
import { buildExamples } from "../examples";

// Static reference page: ready-to-copy curl commands for every documented
// model, plus local client configs for Codex and Claude Code. The base URL and
// key fields are editable so an operator can paste their own values and copy a
// runnable command — these stay entirely in the browser and are never sent
// anywhere (the page makes no API calls).
// Shell-safe placeholder: no angle brackets, so a copied command fails loudly
// on auth rather than on a shell-redirection syntax error.
const PLACEHOLDER_KEY = "ghcp_YOUR_KEY";

function defaultBaseUrl(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://<proxy-host>:8080";
}

export default function Examples() {
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl());
  const [apiKey, setApiKey] = useState("");

  const groups = useMemo(
    () => buildExamples({ baseUrl: baseUrl.trim() || "http://<proxy-host>:8080", apiKey: apiKey.trim() || PLACEHOLDER_KEY }),
    [baseUrl, apiKey],
  );

  return (
    <div>
      <h2>Client Examples</h2>
      <p className="muted">
        Example invocations for the proxy endpoint. Set your proxy base URL and a
        proxy key below to copy runnable commands. Values stay in your browser —
        nothing is sent.
      </p>

      <div className="card">
        <div className="row">
          <div className="field" style={{ margin: 0, flex: 1 }}>
            <label>Proxy base URL</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://<proxy-host>:8080"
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
                <CopyButton text={s.code} className="secondary" />
              </div>
              <pre className="codeblock mono">
                <code>{s.code}</code>
              </pre>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
