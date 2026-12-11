/**
 * Daily contract checks of the upstream option capabilities — guarantee G7 of
 * Phase 1 step 0 (owner decision, 2026-12-11).
 *
 * For each capability declared in src/resolvers/capabilities.ts, the probe asks
 * the upstream for a version that cannot exist. An upstream that honours the
 * option answers notFound; one that drops it answers with the latest document,
 * and the capability is withdrawn at once. Any other answer (throttling, an
 * outage) is inconclusive: the previous result stands and ages out after
 * CAPABILITY_MAX_AGE_MS, so the gateway falls back to fail-closed by itself.
 *
 * The results go only to the KV snapshot the gateway reads. They are kept out
 * of the D1 `probes` table and the status journal, so the directory's provider
 * scores are computed exactly as before.
 */
import {
  CAPABILITIES_KEY,
  capabilityKey,
  UPSTREAM_OPTION_CAPABILITIES,
  type CapabilityCheck,
  type CapabilitySnapshot,
  type OptionCapability,
} from "../../src/resolvers/capabilities";

/** The check runs at minute 0 of this UTC hour (07:00 GMT+3). */
export const CONTRACT_HOUR_UTC = 4;

const TIMEOUT_MS = 10_000;

export interface ContractEnv {
  STATS_KV?: KVNamespace;
  GODIDDY_RESOLVER?: string;
  ARCHON_RESOLVER?: string;
  GOPLAUSIBLE_RESOLVER?: string;
  OYD_RESOLVER?: string;
  GODIDDY_API_KEY?: string;
}

function baseFor(step: OptionCapability["step"], env: ContractEnv) {
  switch (step) {
    case "godiddy":
      return env.GODIDDY_RESOLVER;
    case "archon":
      return env.ARCHON_RESOLVER;
    case "goplausible":
      return env.GOPLAUSIBLE_RESOLVER;
    case "oyd":
      return env.OYD_RESOLVER;
  }
}

function isNotFound(error: unknown): boolean {
  const raw =
    typeof error === "string"
      ? error
      : error && typeof error === "object"
        ? (error as Record<string, unknown>).type
        : undefined;
  if (typeof raw !== "string") return false;
  const name = raw.includes("#") ? raw.slice(raw.lastIndexOf("#") + 1) : raw;
  return name.replace(/[_\s-]/g, "").toLowerCase() === "notfound";
}

/**
 * One contract request. Returns the check, or null when the answer proves
 * nothing either way (the previous result then stands).
 */
export async function checkCapability(
  capability: OptionCapability,
  env: ContractEnv,
  now: number,
  doFetch: typeof fetch = fetch,
): Promise<CapabilityCheck | null> {
  const base = baseFor(capability.step, env);
  if (!base) return null;
  const url =
    `${base.replace(/\/+$/, "")}/${encodeURIComponent(capability.contract.did)}` +
    `?${capability.option}=${encodeURIComponent(capability.contract.value)}`;
  const headers: Record<string, string> = {
    accept: "application/did-resolution",
  };
  if (capability.step === "godiddy" && env.GODIDDY_API_KEY) {
    headers.authorization = `Bearer ${env.GODIDDY_API_KEY}`;
  }
  let res: Response;
  try {
    res = await doFetch(url, {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  const metadata = body?.didResolutionMetadata as
    Record<string, unknown> | undefined;
  if (res.status === 404 || isNotFound(metadata?.error)) {
    return { ok: true, at: now, detail: `notFound (HTTP ${res.status})` };
  }
  const document = body?.didDocument;
  if (
    res.ok &&
    document &&
    typeof document === "object" &&
    Object.keys(document).length > 0
  ) {
    return {
      ok: false,
      at: now,
      detail: `returned a document (HTTP ${res.status}): the option was dropped`,
    };
  }
  return null;
}

/** Run every declared check and write the snapshot the gateway reads. */
export async function runContractChecks(
  env: ContractEnv,
  now: number = Date.now(),
  doFetch: typeof fetch = fetch,
): Promise<CapabilitySnapshot | null> {
  if (!env.STATS_KV) return null;
  let previous: CapabilitySnapshot | null = null;
  try {
    const raw = await env.STATS_KV.get(CAPABILITIES_KEY);
    if (raw) previous = JSON.parse(raw) as CapabilitySnapshot;
  } catch {
    previous = null;
  }
  const checks: CapabilitySnapshot["checks"] = {};
  for (const capability of UPSTREAM_OPTION_CAPABILITIES) {
    const key = capabilityKey(
      capability.step,
      capability.method,
      capability.option,
    );
    const result = await checkCapability(capability, env, now, doFetch);
    const kept = result ?? previous?.checks?.[key];
    if (kept) checks[key] = kept;
    console.log(
      JSON.stringify({
        event: "probe.contract",
        capability: key,
        result: result
          ? result.ok
            ? "confirmed"
            : "withdrawn"
          : "inconclusive",
        detail: result?.detail,
      }),
    );
  }
  const snapshot: CapabilitySnapshot = { v: 1, updatedTs: now, checks };
  await env.STATS_KV.put(CAPABILITIES_KEY, JSON.stringify(snapshot));
  return snapshot;
}
