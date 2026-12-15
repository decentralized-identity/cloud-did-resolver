import type { ReactNode } from "react";
import type {
  DerefError,
  Outcome,
  TraceEntry,
} from "@thisdid/did-url-dereferencer";
import { safeExternalUrl } from "../lib/api";
import { previewOf, unreadEndpoints } from "../lib/dereference";
import * as Icon from "../icons";

const card = {
  padding: 22,
  borderRadius: 18,
  border: "1px solid var(--border)",
  background: "var(--surface)",
  boxShadow: "var(--shadow)",
  marginBottom: 18,
} as const;

const eyebrow = {
  fontSize: 11,
  color: "var(--faint)",
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: ".05em",
  marginBottom: 10,
} as const;

const mono = {
  fontFamily: "'IBM Plex Mono'",
  fontSize: 12.5,
  wordBreak: "break-all",
} as const;

const pre = {
  margin: 0,
  padding: 14,
  borderRadius: 12,
  background: "var(--surface2)",
  border: "1px solid var(--border)",
  fontFamily: "'IBM Plex Mono'",
  fontSize: 12.5,
  maxHeight: 520,
  overflow: "auto",
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
} as const;

/** The largest preview shown; the rest is cut, with a note. */
const PREVIEW_LIMIT = 200_000;

const STATUS = {
  dereferenced: { title: "DID URL dereferenced", color: "var(--accent)" },
  "not-fetched": {
    title: "Resource URL ready, not fetched",
    color: "var(--twist)",
  },
  failed: { title: "Dereferencing ended with an error", color: "#d9534f" },
} as const;

/** The spec's names for the two strategies it defines (§5.3, §5.5). */
const STRATEGY_NAMES: Record<string, string> = {
  "default-service": "Default Service Handler (§5.3)",
  "return-did-document": "Return DID Document (§5.5)",
};

/** A link that leaves ThisDID: http(s) only, no referrer, a new tab. */
function OutLink({ href, children }: { href: string; children: ReactNode }) {
  const safe = safeExternalUrl(href);
  if (!safe) return <span style={mono}>{children}</span>;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      style={{ ...mono, color: "var(--accent-bright)" }}
    >
      {children} <Icon.ExternalArrow />
    </a>
  );
}

function ErrorRow({ error }: { error: DerefError }) {
  const cause = error.cause as Record<string, unknown> | undefined;
  const problem =
    cause && typeof cause === "object" && typeof cause.type === "string"
      ? cause
      : undefined;
  return (
    <li style={{ marginBottom: 10 }}>
      <div style={{ ...mono, fontWeight: 700 }}>{error.name}</div>
      <div style={{ fontSize: 13, color: "var(--dim)", marginTop: 2 }}>
        {error.step}
        {error.detail ? `: ${error.detail}` : ""}
        {error.hardening
          ? " (one of the checks stricter than the spec text)"
          : ""}
      </div>
      {problem && (
        <div style={{ fontSize: 13, color: "var(--dim)", marginTop: 2 }}>
          The resolver answered{" "}
          <span style={mono}>
            {String(problem.type).slice(
              String(problem.type).lastIndexOf("#") + 1,
            )}
          </span>
          {typeof problem.detail === "string" ? `: ${problem.detail}` : ""}
        </div>
      )}
    </li>
  );
}

function TraceRow({ entry }: { entry: TraceEntry }) {
  return (
    <li style={{ marginBottom: 9 }}>
      <div style={{ fontSize: 13, fontWeight: 700 }}>
        {entry.spec && safeExternalUrl(entry.spec) ? (
          <a
            href={entry.spec}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--text)" }}
          >
            {entry.step}
          </a>
        ) : (
          entry.step
        )}
      </div>
      <div style={{ fontSize: 13, color: "var(--dim)" }}>{entry.result}</div>
      {entry.data && Object.keys(entry.data).length > 0 && (
        <details style={{ marginTop: 4 }}>
          <summary
            style={{ fontSize: 12, color: "var(--faint)", cursor: "pointer" }}
          >
            details
          </summary>
          <pre style={{ ...pre, maxHeight: 260, marginTop: 6 }}>
            {JSON.stringify(entry.data, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

function Content({ outcome }: { outcome: Outcome }) {
  if (outcome.status !== "dereferenced") return null;
  const preview = previewOf(outcome.content, outcome.contentType);
  if (preview.kind === "none") return null;
  let body: ReactNode;
  if (preview.kind === "binary") {
    body = (
      <div style={{ fontSize: 13.5, color: "var(--dim)" }}>
        {preview.byteLength} bytes
        {outcome.contentType ? ` of ${outcome.contentType}` : ""}: not shown.
        Open the resource URL to see it.
      </div>
    );
  } else {
    const text = preview.text;
    const cut = text.length > PREVIEW_LIMIT;
    body = (
      <>
        {preview.kind === "text" && preview.html && (
          <div style={{ fontSize: 13, color: "var(--dim)", marginBottom: 8 }}>
            HTML, shown as text: nothing fetched is ever run.
          </div>
        )}
        <pre style={pre}>{cut ? text.slice(0, PREVIEW_LIMIT) : text}</pre>
        {cut && (
          <div style={{ fontSize: 12.5, color: "var(--faint)", marginTop: 6 }}>
            Cut at {PREVIEW_LIMIT.toLocaleString()} characters of{" "}
            {text.length.toLocaleString()}.
          </div>
        )}
      </>
    );
  }
  return (
    <div style={card}>
      <div style={eyebrow}>
        {outcome.fragment?.applied
          ? `The fragment #${outcome.fragment.value}`
          : outcome.strategy === "return-did-document"
            ? "The DID document"
            : "The resource"}
        {outcome.contentType ? ` · ${outcome.contentType}` : ""}
      </div>
      {body}
    </div>
  );
}

/** Resource URLs to open by navigation, labelled as unobserved (plan D24). */
function OpenByNavigation({
  title,
  urls,
  note,
}: {
  title: string;
  urls: string[];
  note: string;
}) {
  if (urls.length === 0) return null;
  return (
    <div style={card}>
      <div style={eyebrow}>{title}</div>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {urls.map((url) => (
          <li key={url} style={{ marginBottom: 6 }}>
            <OutLink href={url}>{url}</OutLink>
          </li>
        ))}
      </ul>
      <div style={{ fontSize: 13, color: "var(--dim)", marginTop: 8 }}>
        {note}
      </div>
    </div>
  );
}

export function DerefResults({
  outcome,
  resolverLabel,
  onOpenSettings,
}: {
  outcome: Outcome;
  resolverLabel: string;
  onOpenSettings: () => void;
}) {
  const status = STATUS[outcome.status];
  const errors: DerefError[] =
    outcome.status === "failed"
      ? [...outcome.errors, outcome.error]
      : outcome.errors;
  const unread = unreadEndpoints(outcome);
  return (
    <section
      style={{ maxWidth: 1240, margin: "0 auto", padding: "16px 26px 8px" }}
    >
      <div
        className="fu"
        style={{
          ...card,
          border: "1px solid var(--border2)",
          background: `linear-gradient(120deg,color-mix(in srgb,${status.color} 12%,transparent),var(--surface))`,
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 12,
            alignItems: "center",
          }}
        >
          <div
            style={{ fontWeight: 800, fontSize: 16, flex: 1, minWidth: 220 }}
          >
            {status.title}
          </div>
          <button
            onClick={onOpenSettings}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              border: "1px solid var(--border)",
              background: "var(--surface2)",
              color: "var(--dim)",
              borderRadius: 10,
              padding: "6px 11px",
              fontWeight: 600,
              fontSize: 12.5,
              cursor: "pointer",
            }}
          >
            <Icon.Gear size={15} /> DID URL settings
          </button>
        </div>
        <div style={{ ...mono, marginTop: 8 }}>{outcome.didUrl}</div>
        <div style={{ fontSize: 13.5, color: "var(--dim)", marginTop: 8 }}>
          Dereferenced in your browser by the{" "}
          <a
            href="https://github.com/GoPlausible/did-url-dereferencer"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent-bright)" }}
          >
            GoPlausible DID URL Dereferencer
          </a>
          , following{" "}
          <a
            href="https://www.w3.org/TR/2026/CRD-did-resolution-1.0-20261130/#dereferencing"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent-bright)" }}
          >
            DID Resolution v1.0 §5
          </a>
          . The DID was resolved by {resolverLabel}.
          {outcome.status !== "failed" &&
            ` Strategy: ${STRATEGY_NAMES[outcome.strategy] ?? outcome.strategy}.`}
          {outcome.promoted.length > 0 &&
            ` Passed to the resolver: ${outcome.promoted.join(", ")}.`}
        </div>
        {outcome.status === "dereferenced" && outcome.fallback && (
          <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 8 }}>
            This is the DID document, returned only because a step raised an
            error (§5.5): it is not the resource the DID URL asked for.
            {outcome.fragment && !outcome.fragment.applied
              ? ` The fragment #${outcome.fragment.value} was not applied to it.`
              : ""}
          </div>
        )}
        {outcome.status === "dereferenced" && outcome.resourceUrl && (
          <div style={{ fontSize: 13.5, marginTop: 8 }}>
            Resource URL:{" "}
            <OutLink href={outcome.resourceUrl}>{outcome.resourceUrl}</OutLink>
            {outcome.finalUrl && outcome.finalUrl !== outcome.resourceUrl && (
              <>
                {" "}
                (answered at{" "}
                <OutLink href={outcome.finalUrl}>{outcome.finalUrl}</OutLink>)
              </>
            )}
            {outcome.integrity === "not-performed" && (
              <span style={{ color: "var(--dim)" }}>
                . Nothing in the DID document vouches for these bytes: the spec
                defines no integrity check for service resources.
              </span>
            )}
          </div>
        )}
      </div>

      {errors.length > 0 && (
        <div style={card}>
          <div style={eyebrow}>Errors (DID Resolution §5.6)</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {errors.map((error, i) => (
              <ErrorRow key={i} error={error} />
            ))}
          </ul>
        </div>
      )}

      {outcome.status === "not-fetched" && (
        <OpenByNavigation
          title="Resource URLs (not fetched, as your settings ask)"
          urls={outcome.resourceUrls}
          note="Dereferencing stopped before Dereference Resource URL (§5.3). Opening a link fetches it by navigation: success is not observed here."
        />
      )}

      <OpenByNavigation
        title="Not readable from this page"
        urls={unread.map((u) => u.resourceUrl)}
        note="The browser refused to let this page read these responses (often CORS, or a network error; the browser does not say which). Open one to fetch it by navigation: success is not observed here."
      />

      <Content outcome={outcome} />

      {outcome.warnings.length > 0 && (
        <div style={card}>
          <div style={eyebrow}>Warnings</div>
          <ul
            style={{
              margin: 0,
              paddingLeft: 18,
              fontSize: 13.5,
              color: "var(--dim)",
            }}
          >
            {outcome.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div style={card}>
        <div style={eyebrow}>Every step</div>
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          {outcome.trace.map((entry, i) => (
            <TraceRow key={i} entry={entry} />
          ))}
        </ol>
      </div>
    </section>
  );
}
