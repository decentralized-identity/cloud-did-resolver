/**
 * An Alchemy RPC URL can carry the API token in its path, so any string that
 * embeds one (ethers error messages, upstream failure text) may be a secret.
 * The driver Workers send their own token as an `Authorization` header and
 * keep it out of the URL (`alchemyRpc` in driver-workers/runtime.ts), and no
 * driver reads a complete URL from a secret; this scrub stays as a second
 * guard, and for a third-party provider's URL leaking through an upstream
 * resolution result.
 * Truncating right after the host keeps the provider identifiable while
 * guaranteeing a token never reaches a log line or a response body.
 */
const ALCHEMY_HOST = "alchemy.com";

export function scrubAlchemy(value: string): string {
  const at = value.toLowerCase().indexOf(ALCHEMY_HOST);
  return at === -1 ? value : value.slice(0, at + ALCHEMY_HOST.length);
}

export function scrubAlchemyDeep<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return scrubAlchemy(value) as unknown as T;
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]" as unknown as T;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => scrubAlchemyDeep(item, seen)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[scrubAlchemy(key)] = scrubAlchemyDeep(item, seen);
  }
  return out as T;
}
