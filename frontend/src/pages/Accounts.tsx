import { useEffect, useState } from "react";
import { api, AccountRow, CreatedAccount, DeviceFlowStart, NewAccountInput } from "../api";
import { Badge, ErrorLine, Modal, copyText, fmtTime } from "../components";
import { buildReloginEmail } from "../email";

// One editable row in the Create Account form. A credential may be left blank —
// the account is then stored as quarantined, awaiting a device-flow Re-login.
interface DraftAccount {
  login: string;
  oauth_token: string;
}

const blankDraft = (): DraftAccount => ({ login: "", oauth_token: "" });

export default function Accounts() {
  const [rows, setRows] = useState<AccountRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceFlowStart | null>(null);
  const [pollMsg, setPollMsg] = useState<string | null>(null);
  const [copyMsg, setCopyMsg] = useState<string | null>(null);

  // create-account form
  const [showCreate, setShowCreate] = useState(false);
  const [drafts, setDrafts] = useState<DraftAccount[]>([blankDraft()]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAccount[] | null>(null);

  const load = async () => {
    setError(null);
    try {
      setRows(await api.listAccounts());
    } catch (e) {
      setError(e instanceof Error ? e.message : "failed to load accounts");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const guard = async (fn: () => Promise<void>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "action failed");
    }
  };

  const setStatus = (id: string, status: string) =>
    guard(() => api.setAccountStatus(id, status).then(() => undefined));

  const removeAccount = async (id: string) => {
    if (!confirm("Delete this account? Its bound user will be disabled and their keys revoked.")) {
      return;
    }
    await guard(() => api.deleteAccount(id));
  };

  const startLogin = async (login: string) => {
    setError(null);
    setPollMsg(null);
    setCopyMsg(null);
    try {
      setDevice(await api.startLogin(login));
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not start device flow");
    }
  };

  const copyEmail = async (text: string) => {
    setCopyMsg(
      (await copyText(text))
        ? "Email copied to clipboard."
        : "Copy failed — select the text above and copy manually.",
    );
  };

  const poll = async (login: string) => {
    setPollMsg("Polling…");
    try {
      const res = await api.pollLogin(login);
      if (res.status === "pending") {
        const hint = res.interval ? ` Try again in about ${res.interval}s.` : "";
        const reason = res.reason ? ` (${res.reason})` : "";
        setPollMsg(`Still pending${reason}.${hint}`);
        return;
      }
      setPollMsg("Authorized - account is back online.");
      await load();
    } catch (e) {
      setPollMsg(
        e instanceof Error ? `Polling failed: ${e.message}` : "polling failed",
      );
    }
  };

  const openCreate = () => {
    setDrafts([blankDraft()]);
    setCreateError(null);
    setCreated(null);
    setShowCreate(true);
  };

  const updateDraft = (i: number, patch: Partial<DraftAccount>) =>
    setDrafts((ds) => ds.map((d, idx) => (idx === i ? { ...d, ...patch } : d)));
  const addDraftRow = () => setDrafts((ds) => [...ds, blankDraft()]);
  const removeDraftRow = (i: number) =>
    setDrafts((ds) => (ds.length === 1 ? ds : ds.filter((_, idx) => idx !== i)));

  const submitCreate = async () => {
    const accounts: NewAccountInput[] = drafts
      .map((d) => ({ login: d.login.trim(), oauth_token: d.oauth_token.trim() }))
      .filter((d) => d.login)
      .map((d) => ({ login: d.login, oauth_token: d.oauth_token || undefined }));
    if (accounts.length === 0) {
      setCreateError("Enter at least one GitHub login.");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await api.createAccounts(accounts);
      setCreated(res.accounts);
      await load();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "could not create accounts");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div>
      <h2>Backend GHC Accounts</h2>
      <ErrorLine error={error} />
      <div className="row" style={{ marginBottom: 12 }}>
        <button onClick={openCreate}>+ Create Account</button>
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Login</th>
              <th>Plan</th>
              <th>API base</th>
              <th>Status</th>
              <th>Last error</th>
              <th>Last seen</th>
              <th>Next refresh</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td>{a.login}</td>
                <td className="muted">{a.plan || "—"}</td>
                <td className="muted mono" style={{ fontSize: 11 }}>
                  {a.api_base || "—"}
                </td>
                <td>
                  <Badge value={a.status} />
                </td>
                <td className="muted">{a.last_error || "—"}</td>
                <td className="muted">{fmtTime(a.last_seen_at)}</td>
                <td className="muted">{fmtTime(a.refresh_at)}</td>
                <td>
                  <div className="row">
                    {a.status === "quarantined" && (
                      <button onClick={() => setStatus(a.id, "idle")}>Un-quarantine</button>
                    )}
                    {a.status !== "disabled" ? (
                      <button className="warn" onClick={() => setStatus(a.id, "disabled")}>
                        Disable
                      </button>
                    ) : (
                      <button onClick={() => setStatus(a.id, "idle")}>Enable</button>
                    )}
                    <button className="secondary" onClick={() => startLogin(a.login)}>
                      Re-login
                    </button>
                    <button className="danger" onClick={() => removeAccount(a.id)}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  No accounts yet. Click “Create Account” to add one or more.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <Modal onClose={() => setShowCreate(false)}>
          <h3>Create backend GHC accounts</h3>
          <p className="muted">
            Add one or more accounts by GitHub login. The long-lived credential
            (<span className="mono">gho_</span>/<span className="mono">ghu_</span>) is
            optional — leave it blank to add the account and authorize it later via
            Re-login. On submit the server validates each credential and marks the
            account <Badge value="idle" /> (valid), or <Badge value="quarantined" />{" "}
            (empty/invalid — Re-login needed). Credentials are never displayed again.
          </p>

          {!created && (
            <>
              {drafts.map((d, i) => (
                <div className="row" key={i} style={{ alignItems: "flex-end" }}>
                  <div className="field" style={{ margin: "0 0 8px", flex: "0 0 180px" }}>
                    <label>GitHub login</label>
                    <input
                      value={d.login}
                      autoFocus={i === 0}
                      placeholder="octocat"
                      onChange={(e) => updateDraft(i, { login: e.target.value })}
                      style={{ width: "100%" }}
                    />
                  </div>
                  <div className="field" style={{ margin: "0 0 8px", flex: 1 }}>
                    <label>Long-lived credential (optional)</label>
                    <input
                      value={d.oauth_token}
                      type="password"
                      placeholder="gho_… / ghu_…  (blank → Re-login later)"
                      onChange={(e) => updateDraft(i, { oauth_token: e.target.value })}
                      style={{ width: "100%" }}
                    />
                  </div>
                  <button
                    className="secondary"
                    style={{ marginBottom: 8 }}
                    disabled={drafts.length === 1}
                    title="Remove this row"
                    onClick={() => removeDraftRow(i)}
                  >
                    ✕
                  </button>
                </div>
              ))}
              <div className="row">
                <button className="secondary" onClick={addDraftRow}>
                  + Add another
                </button>
              </div>
              {createError && <div className="error">{createError}</div>}
              <div className="row" style={{ marginTop: 16 }}>
                <button onClick={submitCreate} disabled={creating}>
                  {creating ? "Validating…" : "Create & validate"}
                </button>
                <button className="secondary" onClick={() => setShowCreate(false)}>
                  Cancel
                </button>
              </div>
            </>
          )}

          {created && (
            <>
              <table style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>Login</th>
                    <th>Result</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {created.map((c) => (
                    <tr key={c.id}>
                      <td>{c.login}</td>
                      <td>
                        <Badge value={c.status} />
                      </td>
                      <td className="muted">
                        {c.valid ? "Credential valid" : c.last_error || "Re-login needed"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">
                Accounts marked <Badge value="quarantined" /> need a Re-login: close
                this dialog and click <strong>Re-login</strong> on the account row.
              </p>
              <div className="row" style={{ marginTop: 12 }}>
                <button onClick={() => setShowCreate(false)}>Done</button>
              </div>
            </>
          )}
        </Modal>
      )}

      {device && (() => {
        const email = buildReloginEmail(device);
        return (
          <Modal onClose={() => setDevice(null)}>
            <h3>Device Flow login — {device.login}</h3>
            <p className="muted">
              Device Flow started. Copy the email below and send it to the user so they can
              complete the GitHub authorization in their browser. Then click Poll until the
              account comes back online.
            </p>

            <div className="field">
              <label>Email to send to the user</label>
              <div className="keybox mono email-preview">
                <div style={{ fontWeight: 600 }}>Subject: {email.subject}</div>
                <pre style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", fontFamily: "inherit" }}>
                  {email.body}
                </pre>
              </div>
            </div>

            <div className="row">
              <button onClick={() => copyEmail(email.asPlainText())}>Copy email</button>
              <button onClick={() => poll(device.login)}>Poll</button>
              <button className="secondary" onClick={() => setDevice(null)}>
                Close
              </button>
            </div>
            {copyMsg && <p className="muted">{copyMsg}</p>}

            <div className="field" style={{ marginTop: 16 }}>
              <label>Quick reference (also embedded in the email)</label>
              <div className="keybox mono">
                <a href={device.verification_uri} target="_blank" rel="noreferrer">
                  {device.verification_uri}
                </a>
                {"  —  code "}
                <span style={{ letterSpacing: 2 }}>{device.user_code}</span>
              </div>
            </div>

            {pollMsg && <p className="muted">{pollMsg}</p>}
          </Modal>
        );
      })()}
    </div>
  );
}
