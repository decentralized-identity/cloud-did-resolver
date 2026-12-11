/**
 * Content negotiation for the HTTP(S) binding — Phase 1, decision D18 of
 * .notes/did-url-dereferencing-plan.md (owner, 2026-12-11), per DID
 * Resolution CRD 2026-11-30 §9.1 and RFC 9110 §12.5.1:
 *
 * - `Accept: application/did-resolution` asks for the whole DID resolution
 *   result (§7), served with that Content-Type.
 * - Any other Accept value is the `accept` resolution option: it asks for the
 *   bare DID document in that representation, served with the result's
 *   `contentType` as Content-Type.
 * - An absent Accept, or one that only matches through wildcards, gets the
 *   whole result (gap G19 of the plan).
 * - `application/ld+json` (with or without the DIF profile) and
 *   `application/json` keep today's whole result and Content-Type for
 *   existing clients — the SPA and DIF Universal Resolver clients.
 * - `application/did` is not offered until a driver produces DID 1.1
 *   documents, so asking for it alone is REPRESENTATION_NOT_SUPPORTED (406).
 */

export const RESULT_MEDIA_TYPE = "application/did-resolution";
export const LEGACY_RESULT_MEDIA_TYPE =
  'application/ld+json;profile="https://w3id.org/did-resolution"';
export const PROBLEM_MEDIA_TYPE = "application/problem+json";

export type Representation =
  /** The whole resolution result, served with `contentType`. */
  | { kind: "result"; contentType: string }
  /** The bare DID document in `accept` (the `accept` resolution option). */
  | { kind: "document"; accept: string }
  /** Nothing the client accepts can be served (406). */
  | { kind: "none"; requested: string };

interface Offer {
  type: string;
  representation: Representation;
}

/** What ThisDID can serve, in its order of preference. */
const OFFERS: readonly Offer[] = [
  {
    type: RESULT_MEDIA_TYPE,
    representation: { kind: "result", contentType: RESULT_MEDIA_TYPE },
  },
  {
    type: "application/ld+json",
    representation: { kind: "result", contentType: LEGACY_RESULT_MEDIA_TYPE },
  },
  {
    type: "application/json",
    representation: { kind: "result", contentType: LEGACY_RESULT_MEDIA_TYPE },
  },
  {
    type: "application/did+ld+json",
    representation: { kind: "document", accept: "application/did+ld+json" },
  },
  {
    type: "application/did+json",
    representation: { kind: "document", accept: "application/did+json" },
  },
];

/** Media types a client names when it wants JSON rather than the SPA. */
const MACHINE_TYPES = new Set([
  ...OFFERS.map((o) => o.type),
  "application/did",
]);

interface MediaRange {
  type: string;
  subtype: string;
  q: number;
}

/** Split on commas outside quoted strings (RFC 9110 §5.6.4). */
function splitList(header: string): string[] {
  const items: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === '"' && header[i - 1] !== "\\") quoted = !quoted;
    if (ch === "," && !quoted) {
      items.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  items.push(current);
  return items.map((s) => s.trim()).filter(Boolean);
}

function parseAccept(header: string): MediaRange[] {
  const ranges: MediaRange[] = [];
  for (const item of splitList(header)) {
    const [range, ...params] = item.split(";").map((s) => s.trim());
    const [type, subtype] = range.toLowerCase().split("/");
    if (!type || !subtype) continue;
    let q = 1;
    for (const param of params) {
      const [name, value] = param.split("=").map((s) => s.trim());
      if (name?.toLowerCase() === "q") {
        const n = Number(value);
        q = Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : 0;
      }
    }
    ranges.push({ type, subtype, q });
  }
  return ranges;
}

/** The base media type, lower-cased, without parameters. */
export function baseType(mediaType: string): string {
  return mediaType.split(";")[0].trim().toLowerCase();
}

/**
 * The q-value a client gives one media type: the most specific matching range
 * decides (type/subtype, then type/*, then *\/*); null when none matches.
 */
function qualityOf(ranges: MediaRange[], mediaType: string): number | null {
  const [type, subtype] = mediaType.split("/");
  let best: { q: number; specificity: number } | null = null;
  for (const range of ranges) {
    const specificity =
      range.type === type && range.subtype === subtype
        ? 2
        : range.type === type && range.subtype === "*"
          ? 1
          : range.type === "*" && range.subtype === "*"
            ? 0
            : -1;
    if (specificity < 0) continue;
    if (!best || specificity > best.specificity) {
      best = { q: range.q, specificity };
    }
  }
  return best ? best.q : null;
}

/** Choose what to serve for an Accept header (D18). */
export function negotiate(accept: string | undefined | null): Representation {
  const header = accept?.trim();
  if (!header) return OFFERS[0].representation;
  const ranges = parseAccept(header);
  if (ranges.length === 0) return OFFERS[0].representation;
  let chosen: { offer: Offer; q: number } | null = null;
  for (const offer of OFFERS) {
    const q = qualityOf(ranges, offer.type);
    if (q === null || q <= 0) continue;
    // Strictly greater: on a tie, ThisDID's order of preference decides.
    if (!chosen || q > chosen.q) chosen = { offer, q };
  }
  return chosen
    ? chosen.offer.representation
    : { kind: "none", requested: header };
}

/**
 * True when the client names a machine-readable type explicitly (not only
 * through a wildcard). The `/did:…` deep link serves the SPA otherwise:
 * browsers send `*\/*` too.
 */
export function wantsMachineReadable(accept: string | undefined): boolean {
  if (!accept) return false;
  return parseAccept(accept).some(
    (r) => r.q > 0 && MACHINE_TYPES.has(`${r.type}/${r.subtype}`),
  );
}
