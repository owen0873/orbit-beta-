import { useEffect, useMemo, useState } from "react";
import { useConnect } from "../../api/hooks";
import type { Integration } from "../../api/types";
import type { FieldInfo, MethodInfo, ProviderInfo } from "../../api/server";
import { Banner, Button, Field, Modal, cx } from "../../components/ui";
import { connectErrorText } from "./problems";
import { useSync } from "./SyncProvider";

const initial = (fields: FieldInfo[]) => Object.fromEntries(fields.map((f) => [f.name, f.type === "select" ? f.options?.[0]?.value ?? "" : ""]));

/**
 * The connect dialog, built from what the server says each provider needs: which ways of connecting there are, what
 * to type for each, and whether this server is set up for it. Secrets typed here go straight to the server over HTTPS
 * and are never kept in the browser.
 */
export function ConnectModal({ ws, provider, reconnect, serverReady, serverMissing, onClose, onConnected }: {
  ws: string;
  provider: ProviderInfo;
  reconnect?: Integration;
  serverReady: boolean;
  serverMissing: string[];
  onClose: () => void;
  onConnected: (provider: ProviderInfo) => void;
}) {
  const connect = useConnect(ws);
  const sync = useSync();
  const usable = provider.methods.filter((m) => m.configured);
  const first = provider.methods.find((m) => m.id === reconnect?.method && m.configured) ?? usable[0] ?? provider.methods[0];
  const [methodId, setMethodId] = useState(first?.id ?? "");
  const method: MethodInfo | undefined = provider.methods.find((m) => m.id === methodId);
  const [values, setValues] = useState<Record<string, string>>(() => initial(first?.fields ?? []));
  const [redirecting, setRedirecting] = useState(false);

  // another way of connecting has other fields
  useEffect(() => { setValues(initial(method?.fields ?? [])); connect.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [methodId]);

  const ready = serverReady && !!method?.configured && (method?.fields ?? []).every((f) => f.type === "select" || (values[f.name] ?? "").trim() !== "");
  const error = connect.isError ? connectErrorText(connect.error, provider.label) : null;
  const blocker = useMemo(() => {
    if (!serverReady) return `This BLOOM server isn't set up yet. Missing: ${serverMissing.join(", ")}. See docs/INTEGRATIONS.md.`;
    if (!usable.length) return `${provider.label} isn't set up on this BLOOM server yet. See docs/INTEGRATIONS.md for what to add.`;
    return null;
  }, [serverReady, serverMissing, usable.length, provider.label]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!method || !ready || connect.isPending || redirecting) return;
    const fields = Object.fromEntries((method.fields).map((f) => [f.name, (values[f.name] ?? "").trim()]));
    connect.mutate({ provider: provider.id, method: method.id, fields }, {
      onSuccess: (r) => {
        if ("redirect_url" in r) { setRedirecting(true); window.location.assign(r.redirect_url); return; }
        setValues(initial(method.fields)); // forget what was typed
        onConnected(provider);
        sync.kick();
      },
    });
  }

  return (
    <Modal open onClose={onClose} title={`${reconnect ? "Reconnect" : "Connect"} ${provider.label}`}>
      {blocker && <Banner kind="bad">{blocker}</Banner>}
      {provider.methods.length > 1 && (
        <div className="methods" role="radiogroup" aria-label="How to connect">
          {provider.methods.map((m) => (
            <label key={m.id} className={cx("method", m.id === methodId && "on", !m.configured && "off")}>
              <input type="radio" name="method" value={m.id} checked={m.id === methodId} disabled={!m.configured || connect.isPending} onChange={() => setMethodId(m.id)} />
              <span><b>{m.label}</b>{!m.configured && <small>Not set up on this server yet (needs {m.missing.join(", ")}).</small>}</span>
            </label>
          ))}
        </div>
      )}
      {method && (
        <form className="stack" onSubmit={submit} autoComplete="off">
          {method.steps.length > 0 && <ol className="steps">{method.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
          {method.fields.map((f) => (
            <Field key={f.name} label={f.label}>
              {(id) => f.type === "select" ? (
                <select id={id} className="select" value={values[f.name] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}>
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input id={id} className="input" type={f.type === "password" ? "password" : "text"} name={`bloom-${f.name}`} value={values[f.name] ?? ""} placeholder={f.placeholder}
                  autoComplete={f.type === "password" ? "new-password" : "off"} autoCapitalize="off" autoCorrect="off" spellCheck={false}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} />
              )}
            </Field>
          ))}
          {method.note && <p className="faint" style={{ fontSize: 12.5 }}>{method.note}</p>}
          {provider.id === "youtube" && (
            <p className="faint" style={{ fontSize: 12.5 }}>
              BLOOM uses YouTube API Services. By connecting you agree to be bound by the{" "}
              <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>, and Google's{" "}
              <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a> applies to data Google holds.
              You can remove BLOOM's access at any time in your{" "}
              <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noopener noreferrer">Google security settings</a>.
              How BLOOM handles your data: <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.
            </p>
          )}
          {error && <p className="neg" role="alert">{error}</p>}
          <div className="row">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button className="right" variant="primary" type="submit" disabled={!ready} loading={connect.isPending || redirecting}>
              {redirecting ? `Taking you to ${provider.label}…` : method.kind === "oauth" ? `Continue to ${provider.label}` : `Connect ${provider.label}`}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
