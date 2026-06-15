import { ReactNode, useEffect, useRef, useState } from "react";

export function Badge({ value }: { value: string | null }) {
  const v = value || "—";
  return <span className={`badge ${value || ""}`}>{v}</span>;
}

export function fmtNum(n: number): string {
  return n.toLocaleString();
}

export function fmtTime(s: string | null): string {
  if (!s) return "—";
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleString();
}

export function Modal({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

// Write text to the clipboard, returning true on success. Prefers the async
// Clipboard API, but falls back to the legacy execCommand path on non-secure
// (plain-HTTP) origins where navigator.clipboard is undefined — which is the
// normal case for this console (served over HTTP on an internal network). The
// optional-chain-only approach silently "succeeds" there without copying, so we
// must detect the missing API and fall back instead.
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to legacy path */
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// Copy-to-clipboard button with transient success/failure feedback. The label
// flips to "Copied!" for ~1.5s so the user can feel the action took effect
// (clipboard writes are otherwise silent). Used by KeyDialog and the Examples
// page; the timer is cleared on unmount to avoid setting state on a dead node.
export function CopyButton({
  text,
  label = "Copy",
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    setState((await copyText(text)) ? "copied" : "error");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };

  const text_ = state === "copied" ? "Copied!" : state === "error" ? "Copy failed" : label;
  return (
    <button
      type="button"
      className={className}
      onClick={copy}
      aria-live="polite"
      data-state={state}
    >
      {text_}
    </button>
  );
}

// Copy-once dialog: the plaintext key is shown exactly once after create/rotate.
// It cannot be retrieved again — the backend only stores the hash.
export function KeyDialog({ apiKey, onClose }: { apiKey: string; onClose: () => void }) {
  return (
    <Modal onClose={onClose}>
      <h3>API key issued</h3>
      <p className="muted">
        Copy this key now — it is shown only once and cannot be retrieved later.
      </p>
      <div className="keybox mono">{apiKey}</div>
      <div className="row">
        <CopyButton text={apiKey} />
        <button className="secondary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="error">{error}</div>;
}
