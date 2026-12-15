/**
 * Resolution orchestrator. Parses the DID, walks its routing chain (ThisDID
 * local + redundant upstreams in a method-specific order), and returns the first
 * successful result annotated with ThisDID route metadata for the UI banner.
 */
import { normalizeDocumentMetadata } from "./document-metadata";
import { didDocumentProblem, servedContentType } from "./did-document";
import { parse, type DIDResolutionResult } from "did-resolver";
import { isDid, isDidOrDidUrl } from "./did-syntax";
import { DID_URL_NOT_A_DID } from "./did-errors";
import {
  canVerify,
  chainFor,
  NOT_VERIFIERS,
  stepAllowed,
  providerTag,
  stepRoute,
  type Step,
} from "./resolvers/registry";
import { resolveLocal } from "./resolvers/local";
import {
  fetchUpstream,
  isRegisteredCode,
  type UpstreamFailure,
} from "./resolvers/upstream";
import {
  isSupportedMethod,
  LOCAL_DRIVER_METHODS,
  LOCAL_DRIVER_OPTIONS,
  networkFor,
  PROBATION_METHODS,
} from "./methods";
import { checkOptions, COMMON_OPTIONS } from "./options";
import {
  compareCores,
  isVerificationExempt,
  type ResolveHooks,
  type VerificationMeta,
} from "./resolvers/verify";
import { getHealth, type HealthSnapshot } from "./routing/health";
import { decideMismatch } from "./resolvers/adjudications";
import {
  declaredOptions,
  getCapabilities,
  stepsForOptions,
  upstreamHonours,
  type CapabilitySnapshot,
} from "./resolvers/capabilities";
import { scrubAlchemyDeep } from "./scrub";
import type { Env, ThisDidResolution } from "./types";

export type { ResolveHooks } from "./resolvers/verify";

function errorResult(error: string, message?: string): ThisDidResolution {
  return {
    didResolutionMetadata: message ? { error, message } : { error },
    didDocument: null,
    didDocumentMetadata: {},
  };
}

/** The endpoint/base a step routes to (also the `via` metadata field). */
function upstreamBase(step: Step, env: Env, method?: string): string {
  switch (step) {
    case "godiddy":
      return env.GODIDDY_RESOLVER;
    case "archon":
      // did:cid lives ONLY behind Archon's Gatekeeper API; the Universal
      // Resolver deployment times out on it (founder-confirmed 2026-08).
      return method === "cid"
        ? env.ARCHON_CID_RESOLVER || env.ARCHON_RESOLVER
        : env.ARCHON_RESOLVER;
    case "goplausible":
      return env.GOPLAUSIBLE_RESOLVER;
    case "oyd":
      return env.OYD_RESOLVER;
    default:
      return "";
  }
}

function resolverLabel(step: Step, method: string): string {
  if (step === "local") return `ThisDID (${method} driver)`;
  if (step === "goplausible") return "GoPlausible universal-resolver";
  if (step === "oyd") return "OYDID Resolver (OwnYourData)";
  return `${step} universal-resolver`;
}

/** Run one chain step; null means "failed, try the next step". Never throws. */
type Attempt = {
  step: Step;
  result?: DIDResolutionResult;
  failure?: UpstreamFailure;
};

async function runStep(
  step: Step,
  did: string,
  env: Env,
  signal: AbortSignal,
  options: Record<string, string> = {},
  /** The representation a bare-document request asked for (D18); local only. */
  accept?: string,
): Promise<Attempt> {
  return checkDocument(
    await runStepUnchecked(step, did, env, signal, options, accept),
    did,
  );
}

/**
 * DID Resolution §4, statement 4 (6) (open item O1 of the CRD conformance
 * check, owner's go 2026-12-13): a document any step answers must be a DID
 * document DID Core 1.0 can represent (src/did-document.ts). One that is not
 * is that step's INVALID_DID_DOCUMENT, and the chain moves on. One that is
 * gets the label of the DID Core 1.0 representation it conforms to. A
 * deactivated DID's document is never served (D19), so it is not checked.
 */
function checkDocument(attempt: Attempt, did: string): Attempt {
  const result = attempt.result;
  if (
    !result?.didDocument ||
    result.didDocumentMetadata?.deactivated === true
  ) {
    return attempt;
  }
  const problem = didDocumentProblem(result.didDocument, did);
  if (problem) {
    return {
      step: attempt.step,
      failure: {
        error: "invalidDidDocument",
        detail: problem,
        metadata: { error: "invalidDidDocument" },
      },
    };
  }
  result.didResolutionMetadata = {
    ...result.didResolutionMetadata,
    contentType: servedContentType(
      result.didDocument as unknown as Record<string, unknown>,
      result.didResolutionMetadata?.contentType,
    ),
  };
  return attempt;
}

async function runStepUnchecked(
  step: Step,
  did: string,
  env: Env,
  signal: AbortSignal,
  options: Record<string, string>,
  accept: string | undefined,
): Promise<Attempt> {
  try {
    if (step === "local") {
      const r = await resolveLocal(
        did,
        env,
        signal,
        accept ? { ...options, accept } : options,
      );
      const error = r.didResolutionMetadata.error;
      // A deactivated DID is an answer, not a failure (DID Resolution §4.4),
      // whichever way the driver says so (D19).
      if (
        r.didDocumentMetadata?.deactivated === true ||
        error === "deactivated"
      ) {
        return {
          step,
          result: {
            ...r,
            didDocumentMetadata: {
              ...r.didDocumentMetadata,
              deactivated: true,
            },
          },
        };
      }
      if (r.didDocument && !error) return { step, result: r };
      // D17: only a registered code is a verdict about the DID. Anything else
      // a driver reports — and a reply with neither a document nor an error —
      // says nothing about the DID, so the chain moves on.
      if (!error || (!isRegisteredCode(error) && !isTransport(error))) {
        return {
          step,
          failure: {
            error: "internalError",
            metadata: {
              ...r.didResolutionMetadata,
              error: "internalError",
              ...(error ? { driverCode: error } : {}),
            },
          },
        };
      }
      return {
        step,
        failure: { error, metadata: r.didResolutionMetadata },
      };
    }
    // godiddy / archon / goplausible are all DIF Universal Resolver GET
    // endpoints (Archon's cid Gatekeeper speaks the same result shape).
    const method = parse(did)?.method ?? "";
    // Hard stop, independent of how the chain was built: GoPlausible serves
    // did:algo and did:nfd only, so no other DID is ever sent to it.
    if (!stepAllowed(step, method)) {
      return {
        step,
        failure: {
          error: "methodNotSupported",
          metadata: {
            error: "methodNotSupported",
            message: `${resolverLabel(step, method)} does not serve did:${method}; step skipped without a request`,
          },
        },
      };
    }
    const token = step === "godiddy" ? env.GODIDDY_API_KEY : undefined;
    const upstream = await fetchUpstream(
      did,
      upstreamBase(step, env, method),
      token,
      signal,
      step,
      options,
    );
    return upstream.ok
      ? { step, result: upstream.result }
      : { step, failure: upstream.failure };
  } catch {
    return { step, failure: { error: "internalError" } };
  }
}

/** Bound a step's wall-clock so a hung driver fails over instead of stalling. */
const STEP_TIMEOUT_MS = 8000;
async function withTimeout(
  step: Step,
  run: (signal: AbortSignal) => Promise<Attempt>,
): Promise<Attempt> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<Attempt>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ step, failure: { error: "timeout" } });
        }, STEP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Move routes tripped `down` to the end, preserving baseline preference and failing open. */
export function planChain(
  baseline: Step[],
  health: HealthSnapshot | null,
  method?: string,
): Step[] {
  if (!health) return [...baseline];
  const key = (step: Step) =>
    step === "local" && method ? `local:${method}` : step;
  return [
    ...baseline.filter((s) => health.providers[key(s)]?.status !== "down"),
    ...baseline.filter((s) => health.providers[key(s)]?.status === "down"),
  ];
}

/** Case/underscore-tolerant normalization for upstream error codes (godiddy
 * emits `INTERNAL_ERROR` / `METHOD_NOT_SUPPORTED`; DIF style is camelCase). */
const normalizeCode = (error: string): string =>
  error.replace(/[_\s-]/g, "").toLowerCase();

/** Failure codes that mean "transport problem", not "the DID does not resolve".
 * `rateLimited` (upstream HTTP 429) belongs here: the provider is alive and
 * merely throttling our quota, so it must never masquerade as a resolution
 * verdict. */
const TRANSPORT_CODES = new Set(
  [
    "networkError",
    "timeout",
    "internalError",
    "notConfigured",
    "invalidResponse",
    "upstreamError",
    "rateLimited",
  ].map(normalizeCode),
);

/** The provider cannot serve this method at all — no opinion about the DID. */
const UNSUPPORTED_CODES = new Set(
  [
    "methodNotSupported",
    "unsupportedDidMethod",
    "representationNotSupported",
    // A step that cannot honour the request's options has no opinion about
    // the DID; the chain moves on (Phase 1, D20).
    "featureNotSupported",
  ].map(normalizeCode),
);

const isTransport = (error: string): boolean =>
  TRANSPORT_CODES.has(normalizeCode(error));
const isUnsupported = (error: string): boolean =>
  UNSUPPORTED_CODES.has(normalizeCode(error));

interface ResolveContext {
  /** The DID being resolved, as asked. */
  did: string;
  method: string;
  chainLabel: string;
  started: number;
  attempts: Attempt[];
  env: Env;
  /** Validated resolution options, forwarded to every step (D20). */
  options: Record<string, string>;
  /** The representation a bare-document request asked for (D18). */
  accept?: string;
}

/** Ledger spellings for the `network` label when a driver reports one. */
const NETWORK_STYLES: Record<string, string> = {
  mainnet: "MainNet",
  testnet: "TestNet",
  betanet: "BetaNet",
  devnet: "DevNet",
};

/**
 * The `network` label for the banner. Drivers that know which ledger they
 * answered from report it under `didDocumentMetadata.method`
 * (`{ type, blockchain, network }` — the DID Resolution 1.0 method-specific
 * slot; GoPlausible's did:algo / did:nfd resolver does this). Prefer that over
 * the static per-method label so a TestNet identifier is not labelled
 * MainNet; fall back to the method's default label otherwise.
 */
function networkLabel(
  method: string,
  did: string,
  result: DIDResolutionResult,
): string {
  // This extension is currently defined only by GoPlausible's Algorand
  // methods. Do not let arbitrary resolver metadata relabel another method's
  // trust domain in the public response.
  if (method !== "algo" && method !== "nfd") return networkFor(method);

  const slot = result.didDocumentMetadata?.method;
  if (slot && typeof slot === "object") {
    const { blockchain, network } = slot as Record<string, unknown>;
    if (
      typeof blockchain === "string" &&
      typeof network === "string" &&
      blockchain.trim().toLowerCase() === "algorand"
    ) {
      const ledger = NETWORK_STYLES[network.trim().toLowerCase()];
      if (ledger !== undefined) return `Algorand ${ledger}`;
    }
  }
  return networkFor(method, did);
}

/** Stamp the winning attempt with ThisDID route metadata. */
function finalize(
  attempt: Attempt,
  ctx: ResolveContext,
  verification?: VerificationMeta,
): ThisDidResolution {
  const result = attempt.result as ThisDidResolution;
  result.didResolutionMetadata = {
    contentType: "application/did+ld+json",
    ...result.didResolutionMetadata,
    route: stepRoute(attempt.step),
    provider: providerTag(attempt.step),
    resolver: resolverLabel(attempt.step, ctx.method),
    network: networkLabel(ctx.method, ctx.did, result),
    durationMs: Math.max(1, Date.now() - ctx.started),
    chain: ctx.chainLabel,
    attempted: ctx.attempts.map((a) => a.step),
    ...(attempt.step === "local"
      ? {}
      : { via: upstreamBase(attempt.step, ctx.env, ctx.method) }),
    ...(verification ? { verification } : {}),
  };
  // DID Resolution §3.1/§4.3: datetimes in UTC without fractions, versionIds
  // as strings, whichever step answered (src/document-metadata.ts).
  normalizeDocumentMetadata(
    result.didDocumentMetadata as Record<string, unknown> | undefined,
  );
  if (result.didDocumentMetadata?.deactivated === true) {
    // D19 (DID Resolution §4.4): a deactivated DID has no document, and
    // deactivation is not an error. No document, so no contentType either.
    // Until w3c/did-resolution#397 settles this holds for a version-selected
    // request too.
    result.didDocument = null;
    const meta = result.didResolutionMetadata as Record<string, unknown>;
    delete meta.contentType;
    delete meta.error;
    delete meta.message;
  }
  return result;
}

const isCode = (failure: UpstreamFailure, code: string): boolean =>
  normalizeCode(failure.error) === normalizeCode(code);

/**
 * Aggregate a fully failed chain into one error (Phase 1, D17). In order:
 * 1. a verdict about the DID or its document other than notFound
 *    (invalidDid, invalidDidDocument, invalidOptions, a method-specific code);
 * 2. notFound — only when a step said so;
 * 3. when no step could serve the request at all: featureNotSupported if
 *    every step said so, otherwise the first other "not supported" code;
 * 4. when every step that could serve it was throttled: rateLimited;
 * 5. otherwise providersUnavailable. A network failure, a timeout or an
 *    unexpected reply says nothing about the DID, so it is never notFound.
 * Within each rule the chain order decides.
 */
function finalizeFailure(
  ctx: ResolveContext,
  verification?: VerificationMeta,
): ThisDidResolution {
  const failures = ctx.attempts.flatMap((a) => (a.failure ? [a.failure] : []));
  const answerable = failures.filter((f) => !isUnsupported(f.error));
  const unsupported = failures.filter((f) => isUnsupported(f.error));
  const chosen =
    failures.find(
      (f) =>
        !isTransport(f.error) &&
        !isUnsupported(f.error) &&
        !isCode(f, "notFound"),
    ) ??
    failures.find((f) => isCode(f, "notFound")) ??
    (failures.length > 0 && answerable.length === 0
      ? unsupported.every((f) => isCode(f, "featureNotSupported"))
        ? unsupported[0]
        : unsupported.find((f) => !isCode(f, "featureNotSupported"))
      : undefined);
  const attemptsText = ctx.attempts
    .map((a) => `${a.step} (${a.failure?.error ?? "unknown"})`)
    .join(", ");
  const fail = chosen
    ? errorResult(chosen.error, chosen.detail)
    : answerable.length > 0 && answerable.every((f) => isCode(f, "rateLimited"))
      ? errorResult(
          "rateLimited",
          `Every route was rate-limited: ${attemptsText}.`,
        )
      : errorResult(
          "providersUnavailable",
          `No route could answer: ${attemptsText}.`,
        );
  const chosenMeta = { ...(chosen?.metadata ?? {}) } as Record<string, unknown>;
  // The failing step's own metadata is kept for diagnosis, but not a
  // contentType: there is no document.
  delete chosenMeta.contentType;
  fail.didResolutionMetadata = {
    ...chosenMeta,
    ...fail.didResolutionMetadata,
    network: networkFor(ctx.method, ctx.did),
    durationMs: Math.max(1, Date.now() - ctx.started),
    chain: ctx.chainLabel,
    attempted: ctx.attempts.map((a) => a.step),
    attempts: ctx.attempts.map((a) => ({
      step: a.step,
      error: a.failure?.error ?? "unknown",
      ...(a.failure?.status ? { status: a.failure.status } : {}),
      // Our own drivers' diagnostic messages, and ThisDID's own `detail`,
      // are safe to surface and make the public API self-diagnosing.
      ...(a.failure?.detail
        ? { message: a.failure.detail.slice(0, 160) }
        : a.step === "local" && typeof a.failure?.metadata?.message === "string"
          ? { message: a.failure.metadata.message.slice(0, 160) }
          : {}),
    })),
    ...(verification ? { verification } : {}),
  };
  // DID Resolution §4: on failure, document metadata MUST be empty.
  fail.didDocumentMetadata = {};
  return fail;
}

/** Whether ThisDID's own driver for the method honours every option (D20). */
export function localHonours(
  method: string,
  names: readonly string[],
): boolean {
  if (!LOCAL_DRIVER_METHODS.includes(method)) return false;
  const own = LOCAL_DRIVER_OPTIONS[method] ?? [];
  return names.every((n) => COMMON_OPTIONS.includes(n) || own.includes(n));
}

/**
 * Whether the two sides answered different versions: both report a
 * didDocumentMetadata.versionId and the values differ (guarantee G3).
 */
export function differentVersions(
  local: DIDResolutionResult,
  upstream: DIDResolutionResult,
): boolean {
  const a = local.didDocumentMetadata?.versionId;
  const b = upstream.didDocumentMetadata?.versionId;
  const present = (v: unknown) =>
    typeof v === "string" || typeof v === "number";
  return present(a) && present(b) && String(a) !== String(b);
}

/**
 * The probation verifier for a request (guarantees G2 and G3): an upstream
 * that resolves the method, may verify it (not one that runs a copy of
 * ThisDID's own driver: NOT_VERIFIERS), is not tripped `down`, and — when the
 * request carries options — is confirmed to honour every one of them. Without
 * a verifier, the reason the result goes unverified.
 */
export function pickVerifier(
  chain: readonly Step[],
  method: string,
  options: readonly string[],
  health: HealthSnapshot | null,
  capabilities: CapabilitySnapshot | null,
  now: number,
): { verifier?: Step; alternates?: Step[]; skipped?: VerificationMeta } {
  const speaks = chain.filter(
    (s): s is Exclude<Step, "local"> => s !== "local" && canVerify(s, method),
  );
  const capable = speaks.filter((s) =>
    upstreamHonours(s, method, options, capabilities, now),
  );
  const up = capable.filter((s) => health?.providers[s]?.status !== "down");
  // The first verifier, then the others in chain order, asked only when the
  // one before them gives no answer (owner, 2026-12-12: "archon will be
  // fallback if GoPlausible was not available or did not answer").
  if (up[0]) return { verifier: up[0], alternates: up.slice(1) };
  if (capable[0]) {
    return {
      skipped: {
        status: "unverified",
        provider: providerTag(capable[0]),
        reason: "upstreamUnavailable",
      },
    };
  }
  if (speaks[0]) {
    return {
      skipped: {
        status: "unverified",
        provider: providerTag(speaks[0]),
        reason: "upstreamLacksOption",
      },
    };
  }
  return { skipped: { status: "unverified", reason: "upstreamUnsupported" } };
}

/**
 * Probation path: run the local driver and one redundant upstream in parallel
 * and compare security cores.
 * - Match → the local result, badged.
 * - Different versions on the two sides (both report a versionId) → they
 *   answered different questions: `unverified`, reason `differentVersions`
 *   (guarantee G3). A deactivation conflict is never excused this way.
 * - Core mismatch → decideMismatch (guarantee G4, src/resolvers/adjudications.ts):
 *   the deactivated side on a deactivation conflict, the winner of an
 *   adjudicated divergence, otherwise ThisDID's own answer. Always marked
 *   `mismatch` and logged with both documents.
 * - A verifier that gives no answer (transport failure, throttled, method not
 *   supported) hands over to the next capable verifier of the chain, while
 *   the local driver has a document; a verdict (notFound, deactivated, …) is
 *   an answer and ends the check.
 * - Any remaining upstream failure means the verifier has no opinion: the
 *   local result is served unbadged (`unverified`, reason recorded).
 * The guarantee never becomes a new point of failure (G8) and never counts an
 * unanswerable upstream as a disagreement.
 */
async function resolveWithVerification(
  did: string,
  verifyStep: Step,
  ctx: ResolveContext,
  chain: Step[],
  hooks?: ResolveHooks,
  alternates: readonly Step[] = [],
): Promise<ThisDidResolution> {
  const [local, first] = await Promise.all([
    withTimeout("local", (signal) =>
      runStep("local", did, ctx.env, signal, ctx.options, ctx.accept),
    ),
    withTimeout(verifyStep, (signal) =>
      runStep(verifyStep, did, ctx.env, signal, ctx.options),
    ),
  ]);
  ctx.attempts.push(local, first);
  const tried = new Set<Step>(["local", verifyStep]);
  let upstream = first;
  let verifier = verifyStep;
  if (local.result) {
    for (const next of alternates) {
      const failure = upstream.failure;
      if (
        !failure ||
        !(isTransport(failure.error) || isUnsupported(failure.error))
      ) {
        break;
      }
      const attempt = await withTimeout(next, (signal) =>
        runStep(next, did, ctx.env, signal, ctx.options),
      );
      ctx.attempts.push(attempt);
      tried.add(next);
      upstream = attempt;
      verifier = next;
    }
  }
  const provider = providerTag(verifier);

  if (local.result && upstream.result) {
    const deactivationConflict =
      (local.result.didDocumentMetadata?.deactivated === true) !==
      (upstream.result.didDocumentMetadata?.deactivated === true);
    if (
      !deactivationConflict &&
      differentVersions(local.result, upstream.result)
    ) {
      return finalize(local, ctx, {
        status: "unverified",
        provider,
        reason: "differentVersions",
      });
    }
    const verdict = compareCores(local.result, upstream.result);
    if (verdict === "match") {
      return finalize(local, ctx, { status: "match", provider });
    }
    if (verdict === "incomparable") {
      // A document carried verification material the comparator does not
      // understand — the guarantee cannot be given either way, so serve the
      // local result unbadged rather than fabricate a match or a mismatch.
      return finalize(local, ctx, {
        status: "unverified",
        provider,
        reason: "unverifiableMaterial",
      });
    }
    const decision = decideMismatch(ctx.method, local.result, upstream.result);
    hooks?.onMismatch?.({
      did,
      method: ctx.method,
      provider,
      reason: decision.reason,
      localDocument: scrubAlchemyDeep(local.result.didDocument),
      upstreamDocument: scrubAlchemyDeep(upstream.result.didDocument),
      options: ctx.options,
    });
    return finalize(decision.serve === "local" ? local : upstream, ctx, {
      status: "mismatch",
      provider,
      reason: decision.reason,
    });
  }

  if (local.result && upstream.failure) {
    // A verifier that cannot answer — transport failure, throttled quota,
    // unsupported method, or a failed resolution (notFound, deactivated, …) —
    // has no opinion to disagree with. Only two resolved-but-differing
    // documents count as a mismatch; everything else is UNVERIFIED, with the
    // reason recorded (rate limiting gets its own reason so quota exhaustion
    // is distinguishable from an outage in the verification metadata).
    const reason =
      upstream.failure.error === "rateLimited"
        ? "upstreamRateLimited"
        : isTransport(upstream.failure.error)
          ? "upstreamUnavailable"
          : isUnsupported(upstream.failure.error)
            ? "upstreamUnsupported"
            : `upstream:${upstream.failure.error}`;
    return finalize(local, ctx, { status: "unverified", provider, reason });
  }

  // Local failed. An upstream that comes before the verifier in the chain but
  // may not verify the method (NOT_VERIFIERS) keeps its place as a fallback:
  // it is asked before the verifier's answer is served (did:nfd: GoPlausible,
  // then Archon's answer, already in hand; owner, 2026-12-14).
  for (const step of chain) {
    if (step === verifier) break;
    if (step === "local" || tried.has(step)) continue;
    if (!NOT_VERIFIERS[ctx.method]?.has(step)) continue;
    const attempt = await withTimeout(step, (signal) =>
      runStep(step, did, ctx.env, signal, ctx.options, ctx.accept),
    );
    ctx.attempts.push(attempt);
    tried.add(step);
    if (attempt.result) return finalize(attempt, ctx);
  }

  if (upstream.result) {
    // Local failed — the verifier's answer doubles as the normal fallback.
    return finalize(upstream, ctx);
  }

  // Both failed: continue down the remaining chain, then aggregate.
  for (const step of chain) {
    if (tried.has(step)) continue;
    const attempt = await withTimeout(step, (signal) =>
      runStep(step, did, ctx.env, signal, ctx.options, ctx.accept),
    );
    ctx.attempts.push(attempt);
    if (attempt.result) return finalize(attempt, ctx);
  }
  return finalizeFailure(ctx);
}

export async function resolveDid(
  did: string,
  env: Env,
  hooks?: ResolveHooks,
  /** The request's query parameters: the HTTP binding's resolution options (§9.1). */
  query: Record<string, readonly string[]> = {},
  /**
   * The `accept` resolution option: the representation a bare-document
   * request asked for (D18). Handed to ThisDID's drivers; the caller checks
   * the returned contentType.
   */
  accept?: string,
): Promise<ThisDidResolution> {
  // Upstream providers run their own token-in-URL RPC endpoints; their
  // metadata and documents pass through finalize()/finalizeFailure() verbatim,
  // so the whole result is scrubbed at this single exit before it can reach
  // API responses, MCP, or analytics.
  return scrubAlchemyDeep(
    await resolveDidInner(did, env, hooks, query, accept),
  );
}

async function resolveDidInner(
  did: string,
  env: Env,
  hooks: ResolveHooks | undefined,
  query: Record<string, readonly string[]>,
  accept: string | undefined,
): Promise<ThisDidResolution> {
  const trimmed = (did || "").trim();
  // DID Resolution §4.4 step 1: the input must match DID Core's `did` rule. A
  // DID URL — a path, a query or a fragment — is not a DID (D15).
  const parsed = isDid(trimmed) ? parse(trimmed) : null;
  if (!parsed) {
    return errorResult(
      "invalidDid",
      isDidOrDidUrl(trimmed) ? DID_URL_NOT_A_DID : undefined,
    );
  }

  const method = parsed.method;
  if (!isSupportedMethod(method)) return errorResult("unsupportedDidMethod");

  // Resolution options (Phase 1, D20 and D21): checked after the DID and its
  // method, FEATURE_NOT_SUPPORTED before INVALID_OPTIONS (DID Resolution §4.4).
  let options: Record<string, string> = {};
  let capabilities: CapabilitySnapshot | null = null;
  if (Object.keys(query).length > 0) {
    const supported = new Set([
      ...COMMON_OPTIONS,
      ...(LOCAL_DRIVER_OPTIONS[method] ?? []),
      ...declaredOptions(method),
    ]);
    const checked = checkOptions(query, method, supported);
    if (!checked.ok) return errorResult(checked.error, checked.message);
    options = checked.options;
  }
  const optionNames = Object.keys(options);
  if (optionNames.length > 0) capabilities = await getCapabilities(env);

  const health = await getHealth(env);
  const now = Date.now();
  const planned = planChain(chainFor(method), health, method);
  let chain = planned;
  if (optionNames.length > 0) {
    // Only steps that honour every option may answer: ThisDID's driver when
    // its table lists them, an upstream when its capability is confirmed.
    chain = stepsForOptions(
      chain,
      method,
      optionNames,
      capabilities,
      now,
    ).filter((step) => step !== "local" || localHonours(method, optionNames));
    if (chain.length === 0) {
      // DID Resolution §10.2: a refused noCache must make clear that bypassing
      // the cache was not permitted, so the caller can resolve without it.
      const others = optionNames.filter((name) => name !== "noCache");
      const onlyNoCacheBlocks =
        others.length < optionNames.length &&
        (others.length === 0 ||
          stepsForOptions(planned, method, others, capabilities, now).filter(
            (step) => step !== "local" || localHonours(method, others),
          ).length > 0);
      return errorResult(
        "featureNotSupported",
        onlyNoCacheBlocks
          ? `Bypassing caches (noCache) is not permitted for did:${method}: ThisDID honours noCache only through its own drivers, which keep no document cache, and none can answer this method now. Resolve again without noCache.`
          : `No route for did:${method} can honour ${optionNames.join(", ")} at present.`,
      );
    }
  }
  const chainLabel = chain.join("→");
  const ctx: ResolveContext = {
    did: trimmed,
    method,
    chainLabel,
    options,
    accept,
    started: Date.now(),
    attempts: [],
    env,
  };

  // Probation double-check: only when the local driver is the planned first
  // step and an upstream CAPABLE of the method is healthy enough to verify.
  // A verifier that cannot speak the method, or is tripped `down`, is never
  // consulted — the edge result is served immediately, stamped unverified.
  let skippedVerification: VerificationMeta | undefined;
  if (
    !hooks?.skipProbation &&
    PROBATION_METHODS.has(method) &&
    chain[0] === "local" &&
    !isVerificationExempt(method, trimmed)
  ) {
    // The planned chain, before the option filter: pickVerifier applies the
    // options itself and can then tell "speaks the method but not the
    // option" (upstreamLacksOption) from "speaks no such method".
    const pick = pickVerifier(
      planned,
      method,
      optionNames,
      health,
      capabilities,
      now,
    );
    if (pick.verifier) {
      return resolveWithVerification(
        trimmed,
        pick.verifier,
        ctx,
        chain,
        hooks,
        pick.alternates,
      );
    }
    skippedVerification = pick.skipped;
  }

  for (const step of chain) {
    const attempt = await withTimeout(step, (signal) =>
      runStep(step, trimmed, env, signal, ctx.options, ctx.accept),
    );
    ctx.attempts.push(attempt);
    if (attempt.result) {
      return finalize(
        attempt,
        ctx,
        attempt.step === "local" ? skippedVerification : undefined,
      );
    }
  }
  return finalizeFailure(ctx);
}
