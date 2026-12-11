/**
 * Which resolution options each upstream honours, per method — guarantee G2
 * of Phase 1 step 0 (owner decision, 2026-12-11).
 *
 * An upstream that drops an option answers with the wrong version, and the
 * answer looks valid: on 2026-12-11 Archon, OYD and GoPlausible returned the
 * latest document with 200 for a nonexistent versionId and for a versionTime
 * before the DID existed (.notes/other/upstream-conformance-2026-12-11/). So a
 * request carrying options goes only to an upstream listed here for EVERY
 * option it carries, and ThisDID validates the options itself before any step
 * runs (Phase 1, decisions D20 and D21).
 *
 * A declaration alone is not enough: the probe's daily contract check
 * (guarantee G7, probe/src/contracts.ts) must have confirmed it within
 * CAPABILITY_MAX_AGE_MS. Anything else — no snapshot, a stale or failed
 * check — keeps the upstream out of option-carrying requests (fail-closed).
 * Plain requests, without options, are not affected.
 *
 * Whether ThisDID's own driver honours an option is the per-method support
 * table of decision D20 (src/methods.ts), not this file.
 */
import type { Step } from "./registry";

export type ResolutionOption = "versionId" | "versionTime";

export interface OptionCapability {
  step: Exclude<Step, "local">;
  method: string;
  option: ResolutionOption;
  /** How the claim was established, with its date. */
  evidence: string;
  /**
   * The probe's contract request: `option=value` on `did` must come back
   * notFound when the option is honoured. An upstream that drops the option
   * answers with the latest document instead.
   */
  contract: { did: string; value: string };
}

const CHEQD_SUITE_DID =
  "did:cheqd:mainnet:8c5ed308-8695-41fe-9750-4c5b2a714cff";

export const UPSTREAM_OPTION_CAPABILITIES: readonly OptionCapability[] = [
  {
    step: "godiddy",
    method: "cheqd",
    option: "versionId",
    evidence:
      "2026-12-11: a nonexistent versionId gave NOT_FOUND on dev.uniresolver.io, which shares Godiddy's backend; Godiddy's own answer to that request was its free-tier limit",
    contract: { did: CHEQD_SUITE_DID, value: "999999" },
  },
  {
    step: "godiddy",
    method: "cheqd",
    option: "versionTime",
    evidence:
      "2026-12-11: a versionTime before the DID existed gave NOT_FOUND on Godiddy",
    contract: { did: CHEQD_SUITE_DID, value: "2000-01-01T00:00:00Z" },
  },
];

/** Every option some upstream is declared to honour for the method. */
export function declaredOptions(method: string): string[] {
  return [
    ...new Set(
      UPSTREAM_OPTION_CAPABILITIES.filter((c) => c.method === method).map(
        (c) => c.option,
      ),
    ),
  ];
}

/** KV key of the probe's contract-check snapshot (shared STATS_KV namespace). */
export const CAPABILITIES_KEY = "routing:capabilities:v1";

/** A confirmation older than this no longer counts (the check runs daily). */
export const CAPABILITY_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export interface CapabilityCheck {
  /** True when the upstream answered notFound, as an honoured option must. */
  ok: boolean;
  /** When the check ran (epoch ms). */
  at: number;
  /** What the upstream answered, for /status and diagnosis. */
  detail: string;
}

export interface CapabilitySnapshot {
  v: 1;
  updatedTs: number;
  /** Keyed by capabilityKey(step, method, option). */
  checks: Record<string, CapabilityCheck | undefined>;
}

export function capabilityKey(
  step: string,
  method: string,
  option: string,
): string {
  return `${step}|${method}|${option}`;
}

/**
 * Whether an upstream may be sent a request carrying these options: every
 * option must be declared above AND confirmed by a fresh contract check.
 * With no options, every step qualifies.
 */
export function upstreamHonours(
  step: Exclude<Step, "local">,
  method: string,
  options: readonly string[],
  snapshot: CapabilitySnapshot | null,
  now: number,
): boolean {
  for (const option of options) {
    const declared = UPSTREAM_OPTION_CAPABILITIES.some(
      (c) => c.step === step && c.method === method && c.option === option,
    );
    if (!declared) return false;
    const check = snapshot?.checks[capabilityKey(step, method, option)];
    if (!check || !check.ok || now - check.at > CAPABILITY_MAX_AGE_MS) {
      return false;
    }
  }
  return true;
}

/**
 * The chain steps that may serve a request carrying these options. The local
 * step stays (its support is the method table of D20); upstreams that do not
 * honour every option are dropped, so they are never asked.
 */
export function stepsForOptions(
  chain: readonly Step[],
  method: string,
  options: readonly string[],
  snapshot: CapabilitySnapshot | null,
  now: number,
): Step[] {
  if (options.length === 0) return [...chain];
  return chain.filter(
    (step) =>
      step === "local" || upstreamHonours(step, method, options, snapshot, now),
  );
}

let cache: { snap: CapabilitySnapshot | null; fetchedTs: number } | null = null;
const CACHE_MS = 60_000;

/** Test-only: clear the per-isolate snapshot cache. */
export function resetCapabilityCache(): void {
  cache = null;
}

/** Read the probe's contract-check snapshot. Never throws; null when absent. */
export async function getCapabilities(env: {
  STATS_KV?: KVNamespace;
}): Promise<CapabilitySnapshot | null> {
  const now = Date.now();
  if (cache && now - cache.fetchedTs < CACHE_MS) return cache.snap;
  let snap: CapabilitySnapshot | null = null;
  try {
    const raw = env.STATS_KV ? await env.STATS_KV.get(CAPABILITIES_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as CapabilitySnapshot;
      if (parsed?.v === 1 && parsed.checks && typeof parsed.checks === "object")
        snap = parsed;
    }
  } catch {
    snap = null;
  }
  cache = { snap, fetchedTs: now };
  return snap;
}
