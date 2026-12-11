/**
 * Resolution options from the HTTP(S) binding's query string — Phase 1,
 * decisions D20 and D21 of .notes/did-url-dereferencing-plan.md (owner,
 * 2026-12-11), per DID Resolution CRD 2026-11-30:
 *
 * - §9.1: options other than `accept` travel as query parameters; `accept`
 *   is the HTTP Accept header.
 * - §4.4: step 3 answers FEATURE_NOT_SUPPORTED for options the resolver does
 *   not support, BEFORE step 4 answers INVALID_OPTIONS for invalid ones.
 * - §10.4: `versionId` and `versionTime` are mutually exclusive.
 * - §3.1: `versionTime` is an XML datetime in UTC without fractional seconds.
 *   D21 reads that as exactly `YYYY-MM-DDThh:mm:ssZ` on a real calendar date.
 * - §10.2: a resolver that cannot resolve without a cache answers
 *   FEATURE_NOT_SUPPORTED to `noCache`. ThisDID's drivers keep no document
 *   cache; an upstream's caching is unknown, so `noCache=true` goes only to
 *   ThisDID's own drivers (the capability rule of src/resolvers/capabilities.ts).
 *
 * Errors here are client errors: like an invalid DID, they are not recorded
 * in the resolution analytics, so a misused option never lowers a method's
 * availability score.
 */

export type OptionError = "featureNotSupported" | "invalidOptions";

export type OptionsOutcome =
  | { ok: true; options: Record<string, string> }
  | { ok: false; error: OptionError; message: string };

/** Options ThisDID understands for every method. */
export const COMMON_OPTIONS: readonly string[] = ["noCache"];

/** D21: exactly YYYY-MM-DDThh:mm:ssZ, and a date that exists. */
export function isUtcDatetime(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

function invalid(message: string): OptionsOutcome {
  return { ok: false, error: "invalidOptions", message };
}

/**
 * Check the query's options for one method, in the spec's order. `supported`
 * is every option name ThisDID can honour for the method on some route;
 * whether a route is usable right now is decided later, when the chain is
 * planned. `noCache=false` is the default behaviour and is not forwarded.
 */
export function checkOptions(
  query: Record<string, readonly string[]>,
  method: string,
  supported: ReadonlySet<string>,
): OptionsOutcome {
  const names = Object.keys(query);
  // §4.4 step 3. `accept` is a defined option, only misplaced: step 4.
  for (const name of names) {
    if (name === "accept") continue;
    if (!supported.has(name)) {
      return {
        ok: false,
        error: "featureNotSupported",
        message: `The resolution option "${name}" is not supported for did:${method}.`,
      };
    }
  }
  // §4.4 step 4.
  if (names.includes("accept")) {
    return invalid(
      'The "accept" option is sent as the HTTP Accept header, not as a query parameter (DID Resolution §9.1).',
    );
  }
  for (const name of names) {
    if (query[name].length !== 1) {
      return invalid(`The resolution option "${name}" appears more than once.`);
    }
  }
  const value = (name: string) => query[name]?.[0];
  if (value("versionId") !== undefined && value("versionTime") !== undefined) {
    return invalid(
      "versionId and versionTime are mutually exclusive (DID Resolution §10.4).",
    );
  }
  const versionTime = value("versionTime");
  if (versionTime !== undefined && !isUtcDatetime(versionTime)) {
    return invalid(
      `versionTime must be an XML datetime in UTC without fractional seconds, YYYY-MM-DDThh:mm:ssZ, on a calendar date (DID Resolution §3.1); got ${JSON.stringify(versionTime)}.`,
    );
  }
  const options: Record<string, string> = {};
  for (const name of names) {
    const v = value(name) as string;
    if (name === "noCache") {
      if (v !== "true" && v !== "false") {
        return invalid(
          `noCache must be "true" or "false"; got ${JSON.stringify(v)}.`,
        );
      }
      if (v === "false") continue;
    } else if (v === "") {
      return invalid(`The resolution option "${name}" is empty.`);
    }
    options[name] = v;
  }
  return { ok: true, options };
}
