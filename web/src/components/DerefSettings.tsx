import { useState } from "react";
import {
  choiceLabel,
  DEFAULT_SETTINGS,
  DIF_RESOLVER,
  endpointProblem,
  type DerefSettings as Settings,
  type ResolverChoice,
} from "../lib/dereference";
import * as Icon from "../icons";

const label = { fontSize: 13.5, fontWeight: 700, marginBottom: 6 } as const;
const hint = { fontSize: 12.5, color: "var(--dim)", marginTop: 4 } as const;
const input = {
  flex: 1,
  minWidth: 0,
  padding: "8px 10px",
  borderRadius: 9,
  border: "1px solid var(--border2)",
  background: "var(--surface2)",
  color: "var(--text)",
  fontFamily: "'IBM Plex Mono'",
  fontSize: 12.5,
} as const;
const button = {
  border: "1px solid var(--border)",
  background: "var(--surface2)",
  color: "var(--dim)",
  borderRadius: 9,
  padding: "7px 12px",
  fontWeight: 600,
  fontSize: 12.5,
  cursor: "pointer",
} as const;

const METHOD_NAME = /^[a-z0-9]{1,64}$/;

/** One resolver choice: ThisDID, DIF's Universal Resolver, or an endpoint. */
function ChoiceEditor({
  value,
  onChange,
}: {
  value: ResolverChoice;
  onChange: (choice: ResolverChoice) => void;
}) {
  const initial = value === "thisdid" || value === "dif" ? value : "custom";
  const [kind, setKind] = useState(initial);
  const [custom, setCustom] = useState(initial === "custom" ? value : "");
  const problem =
    kind === "custom"
      ? custom
        ? endpointProblem(custom)
        : "Type the resolver's HTTPS endpoint."
      : null;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        alignItems: "center",
        flex: 1,
      }}
    >
      <select
        value={kind}
        onChange={(e) => {
          setKind(e.target.value);
          onChange(e.target.value === "custom" ? custom : e.target.value);
        }}
        style={{ ...input, flex: "none", fontFamily: "inherit" }}
      >
        <option value="thisdid">ThisDID</option>
        <option value="dif">DIF Universal Resolver</option>
        <option value="custom">Another resolver (HTTPS endpoint)</option>
      </select>
      {kind === "custom" && (
        <input
          value={custom}
          placeholder="https://resolver.example/1.0/identifiers"
          onChange={(e) => {
            setCustom(e.target.value.trim());
            onChange(e.target.value.trim());
          }}
          style={input}
          spellCheck={false}
        />
      )}
      {problem && (
        <div style={{ ...hint, width: "100%", color: "var(--accent-bright)" }}>
          {problem}
        </div>
      )}
    </div>
  );
}

/** Whether a choice can be saved. */
const usable = (choice: ResolverChoice) =>
  choice === "thisdid" || choice === "dif" || !endpointProblem(choice);

/**
 * The DID URL settings (plan R2, R3): kept in this browser only. Changes
 * apply from the next dereference.
 */
export function DerefSettingsDialog({
  settings,
  onSave,
  onClose,
}: {
  settings: Settings;
  onSave: (settings: Settings) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [method, setMethod] = useState("");
  // Bumped by "Defaults", so the choice editors start again from the draft.
  const [generation, setGeneration] = useState(0);
  const methods = Object.keys(draft.byMethod).sort();
  const set = (patch: Partial<Settings>) =>
    setDraft((d) => ({ ...d, ...patch }));
  const methodOk = METHOD_NAME.test(method) && !(method in draft.byMethod);
  const saveable =
    usable(draft.resolver) && Object.values(draft.byMethod).every(usable);

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        background: "rgba(8,6,4,0.6)",
        backdropFilter: "blur(6px)",
        display: "grid",
        placeItems: "center",
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="DID URL settings"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(640px, 100%)",
          maxHeight: "90vh",
          overflow: "auto",
          padding: 24,
          borderRadius: 18,
          border: "1px solid var(--border2)",
          background: "var(--surface)",
          boxShadow: "var(--shadow)",
          color: "var(--text)",
        }}
      >
        <div
          style={{ display: "flex", alignItems: "center", marginBottom: 14 }}
        >
          <div style={{ fontWeight: 800, fontSize: 17, flex: 1 }}>
            DID URL settings
          </div>
          <button
            onClick={onClose}
            title="Close"
            style={{ ...button, border: 0, background: "transparent" }}
          >
            <Icon.Close />
          </button>
        </div>
        <div style={{ ...hint, marginTop: 0, marginBottom: 16 }}>
          A DID URL is dereferenced in your browser (DID Resolution v1.0 §5).
          These settings stay in this browser and are sent nowhere.
        </div>

        <div style={{ marginBottom: 18 }}>
          <div style={label}>Resolver you trust, for every DID method</div>
          <ChoiceEditor
            key={`all-${generation}`}
            value={draft.resolver}
            onChange={(resolver) => set({ resolver })}
          />
          <div style={hint}>
            ThisDID's resolution runs on thisdid.com. DIF's Universal Resolver
            is{" "}
            <span style={{ fontFamily: "'IBM Plex Mono'" }}>
              {DIF_RESOLVER}
            </span>
            . Another resolver must offer the HTTPS binding (§9.1) and allow
            this page to read its answers (CORS).
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <div style={label}>A different resolver for some methods</div>
          {methods.map((m) => (
            <div
              key={m}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginBottom: 8,
              }}
            >
              <span
                style={{
                  fontFamily: "'IBM Plex Mono'",
                  fontSize: 13,
                  width: 110,
                }}
              >
                did:{m}
              </span>
              <ChoiceEditor
                key={`${m}-${generation}`}
                value={draft.byMethod[m]}
                onChange={(choice) =>
                  set({ byMethod: { ...draft.byMethod, [m]: choice } })
                }
              />
              <button
                style={button}
                title={`Use the default resolver for did:${m}`}
                onClick={() => {
                  const next = { ...draft.byMethod };
                  delete next[m];
                  set({ byMethod: next });
                }}
              >
                Remove
              </button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span style={{ fontFamily: "'IBM Plex Mono'", fontSize: 13 }}>
              did:
            </span>
            <input
              value={method}
              onChange={(e) => setMethod(e.target.value.trim().toLowerCase())}
              placeholder="method"
              style={{ ...input, flex: "none", width: 140 }}
              spellCheck={false}
            />
            <button
              style={{ ...button, opacity: methodOk ? 1 : 0.5 }}
              disabled={!methodOk}
              onClick={() => {
                set({ byMethod: { ...draft.byMethod, [method]: "dif" } });
                setMethod("");
              }}
            >
              Add
            </button>
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <div style={label}>Service resources</div>
          <label
            style={{ display: "flex", gap: 8, fontSize: 13.5, marginBottom: 6 }}
          >
            <input
              type="radio"
              checked={draft.fetchResources}
              onChange={() => set({ fetchResources: true })}
            />
            Fetch them in this browser
          </label>
          <label style={{ display: "flex", gap: 8, fontSize: 13.5 }}>
            <input
              type="radio"
              checked={!draft.fetchResources}
              onChange={() => set({ fetchResources: false })}
            />
            Only show their URLs; I open them myself
          </label>
          <div style={hint}>
            Fetching a resource tells the host of the service endpoint, which
            the DID's controller chose, that it was asked for and when. Requests
            carry no cookies and no referrer.
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <label
            style={{ display: "flex", gap: 8, fontSize: 13.5, marginBottom: 8 }}
          >
            <input
              type="checkbox"
              checked={draft.relativeRef}
              onChange={(e) => set({ relativeRef: e.target.checked })}
            />
            Apply the relativeRef parameter to the service endpoint (§5.3)
          </label>
          <label style={{ display: "flex", gap: 8, fontSize: 13.5 }}>
            <input
              type="checkbox"
              checked={draft.promoteVersions}
              onChange={(e) => set({ promoteVersions: e.target.checked })}
            />
            Pass versionId and versionTime to the resolver (§5.1.1)
          </label>
        </div>

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button
            style={button}
            onClick={() => {
              setDraft({ ...DEFAULT_SETTINGS });
              setGeneration((g) => g + 1);
            }}
          >
            Defaults
          </button>
          <button
            style={{
              ...button,
              color: "#fff",
              border: 0,
              background:
                "linear-gradient(135deg,var(--accent),var(--accent-bright))",
              opacity: saveable ? 1 : 0.5,
            }}
            disabled={!saveable}
            onClick={() => onSave(draft)}
          >
            Save
          </button>
        </div>
        <div style={{ ...hint, textAlign: "right" }}>
          Currently: {choiceLabel(draft.resolver)} for every method
          {methods.length
            ? `, except ${methods.map((m) => `did:${m}`).join(", ")}`
            : ""}
          .
        </div>
      </div>
    </div>
  );
}
