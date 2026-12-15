import { useCallback, useEffect, useRef, useState } from "react";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Results } from "./components/Results";
import {
  HowItWorks,
  Methods,
  ResolverProviders,
  NetworkCTA,
  Footer,
} from "./components/Sections";
import { LiveStats } from "./components/LiveStats";
import { ScanModal } from "./components/ScanModal";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { DerefResults } from "./components/DerefResults";
import { DerefSettingsDialog } from "./components/DerefSettings";
import { resolveDid, validateDid, type ResolveOk } from "./lib/api";
import {
  choiceLabel,
  dereferenceInBrowser,
  isDidUrlInput,
  loadSettings,
  saveSettings,
  type DerefSettings,
} from "./lib/dereference";
import { parseDidUrl, type Outcome } from "@thisdid/did-url-dereferencer";
import { fetchStats, type LiveStatsData } from "./lib/stats";
import { useCopy, useTheme } from "./hooks";

/**
 * What each error type means to a visitor, keyed by the fragment of its URL
 * (W3C DID Resolution §8 types, and ThisDID's own at /errors).
 */
const ERROR_COPY: Record<string, string> = {
  INVALID_DID: "That doesn’t look like a DID. Format: did:<method>:<id>",
  NOT_FOUND: "No DID document was found for this identifier.",
  METHOD_NOT_SUPPORTED: "That DID method isn’t supported yet — try another.",
  REPRESENTATION_NOT_SUPPORTED:
    "This DID document is not available in the requested representation.",
  INVALID_DID_DOCUMENT:
    "A resolver returned a DID document that is not valid for this DID, so ThisDID rejected it.",
  INTERNAL_ERROR: "The resolver hit an unexpected error. Try again shortly.",
  PROVIDERS_UNAVAILABLE:
    "No resolver could answer right now (a network failure or a timeout), so nothing is known about this DID yet. Try again shortly.",
  PROVIDERS_RATE_LIMITED:
    "Every resolver for this method is limiting requests right now, so nothing is known about this DID yet. Try again shortly.",
  RATE_LIMIT_EXCEEDED:
    "Too many requests from this connection. Wait a minute and try again.",
};

export function App() {
  const { mode, resolved, set: setMode } = useTheme();
  const { copied, copy } = useCopy();

  const [query, setQuery] = useState("");
  const [resolving, setResolving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ResolveOk | null>(null);
  const [tab, setTab] = useState<"overview" | "json" | "qr">("overview");
  const [scan, setScan] = useState(false);
  const [deref, setDeref] = useState<{
    outcome: Outcome;
    resolverLabel: string;
  } | null>(null);
  const [derefSettings, setDerefSettings] =
    useState<DerefSettings>(loadSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stats, setStats] = useState<LiveStatsData | null>(null);
  const [statsPending, setStatsPending] = useState(true);

  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const request = useRef<AbortController | null>(null);
  const settingsRef = useRef(derefSettings);
  useEffect(() => {
    settingsRef.current = derefSettings;
  }, [derefSettings]);

  const focusSearch = useCallback(() => {
    setTimeout(() => inputRef.current?.focus(), 120);
  }, []);

  const startProgress = useCallback(() => {
    setProgress(8);
    if (progressTimer.current) clearInterval(progressTimer.current);
    progressTimer.current = setInterval(() => {
      setProgress((p) => Math.min(92, p + 8 + Math.random() * 14));
    }, 120);
  }, []);

  const scrollToResults = useCallback(() => {
    setTimeout(() => {
      const el = resultsRef.current;
      if (el)
        window.scrollTo({
          top: el.getBoundingClientRect().top + window.scrollY - 74,
          behavior: "smooth",
        });
    }, 60);
  }, []);

  // A DID URL is dereferenced in the browser (DID Resolution §5), with the
  // GoPlausible DID URL Dereferencer and the user's settings.
  const runDereference = useCallback(
    async (didUrl: string) => {
      setQuery(didUrl);
      setError("");
      setResult(null);
      setDeref(null);
      setResolving(true);
      startProgress();
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const settings = settingsRef.current;
      const method = parseDidUrl(didUrl)?.method ?? "";
      const resolverLabel = choiceLabel(
        settings.byMethod[method] ?? settings.resolver,
      );
      const outcome = await dereferenceInBrowser(didUrl, settings);
      if (request.current !== controller) return;
      if (progressTimer.current) clearInterval(progressTimer.current);
      setProgress(100);
      setResolving(false);
      setDeref({ outcome, resolverLabel });
      scrollToResults();
    },
    [startProgress, scrollToResults],
  );

  const runResolve = useCallback(
    async (value: string) => {
      const did = value.trim();
      if (isDidUrlInput(did)) {
        void runDereference(did);
        return;
      }
      const invalid = validateDid(did);
      if (invalid) {
        setError(invalid);
        return;
      }
      setQuery(did);
      setError("");
      setResult(null);
      setDeref(null);
      setResolving(true);
      startProgress();

      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      try {
        const outcome = await resolveDid(did, controller.signal);
        if (request.current !== controller) return;
        if (progressTimer.current) clearInterval(progressTimer.current);
        setProgress(100);
        if (!outcome.ok) {
          setError(
            ERROR_COPY[outcome.error] ??
              outcome.detail ??
              `Resolution failed (${outcome.error}).`,
          );
          setResolving(false);
          return;
        }
        setResult(outcome);
        setTab("overview");
        setResolving(false);
        scrollToResults();
      } catch {
        if (controller.signal.aborted) return;
        if (progressTimer.current) clearInterval(progressTimer.current);
        setResolving(false);
        setError(
          "Could not reach the resolver. Check your connection and try again.",
        );
      }
    },
    [runDereference, startProgress, scrollToResults],
  );

  // Clear button: reset the page to its initial state and drop the result.
  const onClear = useCallback(() => {
    request.current?.abort();
    if (progressTimer.current) clearInterval(progressTimer.current);
    setQuery("");
    setError("");
    setResult(null);
    setDeref(null);
    setResolving(false);
    setProgress(0);
    setTab("overview");
    // A `/did:...` deep link stays in the address bar after it resolved; drop
    // it so the bar reads https://thisdid.com and a reload starts clean.
    if (window.location.pathname !== "/") {
      window.history.replaceState(null, "", "/");
    }
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  // Resolve a `/did:...` deep link on first load.
  useEffect(() => {
    const raw = window.location.pathname.replace(/^\//, "");
    // Decode defensively: a malformed percent-sequence in the URL (e.g. a lone
    // `%`) makes decodeURIComponent throw, which would otherwise blank the app.
    let path = raw;
    try {
      path = decodeURIComponent(raw);
    } catch {
      // Keep the raw path; the server validates the DID authoritatively.
    }
    // A DID URL's query and fragment are the page URL's own (thisdid.com/
    // did:example:123?service=files#x): they belong to the DID URL.
    const input = path + window.location.search + window.location.hash;
    // The URL is an external system; defer its stateful resolution until after the effect setup.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (path.toLowerCase().startsWith("did:")) void runResolve(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (progressTimer.current) clearInterval(progressTimer.current);
      request.current?.abort();
    },
    [],
  );

  // All-time stats for the KPI strip and the routing animation, once per page
  // load. Never poll: an open tab would keep re-running the D1 stats queries.
  useEffect(() => {
    let alive = true;
    void fetchStats().then((s) => {
      if (!alive) return;
      if (s) setStats(s);
      setStatsPending(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div
      data-theme={resolved}
      style={{
        minHeight: "100vh",
        background:
          "radial-gradient(1200px 600px at 78% -8%, var(--glow), transparent 60%), radial-gradient(900px 500px at 0% 12%, rgba(181,135,240,0.08), transparent 55%), var(--bg)",
        color: "var(--text)",
        position: "relative",
        overflowX: "hidden",
      }}
    >
      <Header mode={mode} setMode={setMode} onScan={() => setScan(true)} />
      {scan && (
        <ScanModal
          onClose={() => setScan(false)}
          onResolve={(did) => {
            setScan(false);
            void runResolve(did);
          }}
        />
      )}

      <LiveStats stats={stats} loading={statsPending} />

      <Hero
        query={query}
        setQuery={(v) => {
          setQuery(v);
          setError("");
        }}
        onClear={onClear}
        onResolve={() => void runResolve(query)}
        onExample={(did) => void runResolve(did)}
        resolving={resolving}
        progress={progress}
        error={error}
        inputRef={inputRef}
        dark={resolved === "dark"}
        stats={stats}
        didUrlMode={isDidUrlInput(query)}
        onOpenDerefSettings={() => setSettingsOpen(true)}
      />

      {settingsOpen && (
        <DerefSettingsDialog
          settings={derefSettings}
          onClose={() => setSettingsOpen(false)}
          onSave={(next) => {
            setDerefSettings(next);
            saveSettings(next);
            setSettingsOpen(false);
          }}
        />
      )}

      <div ref={resultsRef} />
      {deref && (
        <ErrorBoundary key={deref.outcome.didUrl}>
          <DerefResults
            outcome={deref.outcome}
            resolverLabel={deref.resolverLabel}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </ErrorBoundary>
      )}
      {result && (
        <ErrorBoundary key={result.view.did}>
          <Results
            view={result.view}
            tab={tab}
            setTab={setTab}
            copy={copy}
            copied={copied}
          />
        </ErrorBoundary>
      )}

      <HowItWorks />
      <Methods onResolve={(did) => void runResolve(did)} />
      <ResolverProviders />
      <NetworkCTA onResolveCta={focusSearch} />
      <Footer />
    </div>
  );
}
