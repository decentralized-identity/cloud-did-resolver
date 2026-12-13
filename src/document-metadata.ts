/**
 * DID document metadata as DID Resolution v1.0 (CRD 2026-11-30) requires it,
 * whichever source wrote it: ThisDID's drivers or an upstream resolver. Step 0
 * guarantee G1 ("one format out"), applied when a result is served.
 *
 * - §3.1: "All datetime values in this specification MUST be an ASCII string
 *   which is a valid XML datetime value", and "timestamps used in DID
 *   Resolution MUST be adjusted to UTC without sub-second decimal precision".
 *   §4.3 applies this to `created`, `updated` and `nextUpdate`. A value with
 *   a fraction or a UTC offset is adjusted: converted to UTC, the fraction cut
 *   (the second it falls in). A value without a time zone cannot be adjusted
 *   to UTC, and a value that is not a datetime cannot be repaired: both are
 *   left as they are.
 * - §4.3: `versionId` and `nextVersionId` "MUST be an ASCII string". A number
 *   (seen from Archon for did:btcr2, 2026-12-12) is written as its decimal
 *   string, which loses nothing.
 *
 * Only the properties DID Resolution defines are touched; method-specific
 * metadata (did:webvh's `versionTime`, for example) is the method's own.
 */

const DATETIME_PROPERTIES = ["created", "updated", "nextUpdate"] as const;
const STRING_PROPERTIES = ["versionId", "nextVersionId"] as const;

/** An XML datetime with a time zone: Z or ±hh:mm. */
const XML_DATETIME_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** What §3.1 asks for: UTC, whole seconds. */
const UTC_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** One datetime value in §3.1's form, or the value unchanged when it cannot be. */
export function toUtcSeconds(value: unknown): unknown {
  if (typeof value !== "string" || UTC_SECONDS.test(value)) return value;
  if (!XML_DATETIME_WITH_ZONE.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  const seconds = Math.floor(time / 1000) * 1000;
  return new Date(seconds).toISOString().replace(/\.000Z$/, "Z");
}

/**
 * Bring the metadata properties DID Resolution defines into their required
 * form, in place. Returns the same object for convenience.
 */
export function normalizeDocumentMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata || typeof metadata !== "object") return metadata;
  for (const name of DATETIME_PROPERTIES) {
    if (name in metadata) metadata[name] = toUtcSeconds(metadata[name]);
  }
  for (const name of STRING_PROPERTIES) {
    const value = metadata[name];
    if (typeof value === "number" && Number.isFinite(value)) {
      metadata[name] = String(value);
    }
  }
  return metadata;
}
