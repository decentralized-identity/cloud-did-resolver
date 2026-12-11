/**
 * Error objects at the public boundary — Phase 1, decision D16 of
 * .notes/did-url-dereferencing-plan.md (owner, 2026-12-11), per DID
 * Resolution CRD 2026-11-30:
 *
 * - §4.2: `didResolutionMetadata.error` is an RFC 9457 error data structure.
 * - §8: its `type` MUST be a URL; `title` SHOULD be short and specific;
 *   `detail` SHOULD be longer (for FEATURE_NOT_SUPPORTED it SHOULD name the
 *   feature). A specification that defines another error type MUST define its
 *   URL and MAY declare which §8 type it refines.
 * - §9.1: the HTTP status follows the type; other types are
 *   implementation-defined.
 *
 * Inside ThisDID — the orchestrator, analytics, the probe and D1 — errors stay
 * the DIF camelCase codes they have always been (`notFound`, `rateLimited`, …).
 * Only the HTTP binding and MCP convert them, with `toPublicResult()`.
 *
 * ThisDID's own operational errors are documented at /errors (src/errors-page.ts),
 * each refining INTERNAL_ERROR.
 */
import type { ThisDidResolution } from "./types";

/** The detail of INVALID_DID for a DID URL (Phase 1, D15). */
export const DID_URL_NOT_A_DID =
  "This is a DID URL, not a DID. Resolution takes a DID alone: remove the path, query and fragment, or dereference the DID URL instead.";

/** An RFC 9457 error data structure as DID Resolution §8 uses it. */
export interface DidProblem {
  type: string;
  title: string;
  detail?: string;
}

export const SPEC_ERROR_BASE = "https://www.w3.org/ns/did#";
export const THISDID_ERROR_PAGE = "https://thisdid.com/errors";

interface ErrorType {
  type: string;
  title: string;
  status: number;
  /** The specification's description, used when there is no better detail. */
  description: string;
}

const spec = (
  name: string,
  title: string,
  status: number,
  description: string,
): ErrorType => ({
  type: SPEC_ERROR_BASE + name,
  title,
  status,
  description,
});

/** DID Resolution §8 error types, with the §9.1 status for each. */
const INVALID_DID = spec(
  "INVALID_DID",
  "Invalid DID",
  400,
  "An invalid DID was detected during DID Resolution.",
);
const INVALID_DID_URL = spec(
  "INVALID_DID_URL",
  "Invalid DID URL",
  400,
  "An invalid DID URL was detected during DID URL dereferencing.",
);
const INVALID_OPTIONS = spec(
  "INVALID_OPTIONS",
  "Invalid resolution options",
  400,
  "One or more of the options provided for DID Resolution are invalid.",
);
const NOT_FOUND = spec(
  "NOT_FOUND",
  "DID not found",
  404,
  "The DID resolver was unable to find the DID document resulting from this resolution request.",
);
const REPRESENTATION_NOT_SUPPORTED = spec(
  "REPRESENTATION_NOT_SUPPORTED",
  "Representation not supported",
  406,
  "The requested representation of the DID document is not supported.",
);
const INVALID_DID_DOCUMENT = spec(
  "INVALID_DID_DOCUMENT",
  "Invalid DID document",
  500,
  "The DID document was malformed.",
);
const METHOD_NOT_SUPPORTED = spec(
  "METHOD_NOT_SUPPORTED",
  "DID method not supported",
  501,
  "The DID method of the DID is not supported by the DID resolver.",
);
const FEATURE_NOT_SUPPORTED = spec(
  "FEATURE_NOT_SUPPORTED",
  "Feature not supported",
  501,
  "The DID resolver does not support the requested feature.",
);
const INTERNAL_ERROR = spec(
  "INTERNAL_ERROR",
  "Internal error",
  500,
  "An unexpected error occurred during DID Resolution.",
);

/**
 * ThisDID's operational error types (D16, D17). Each refines INTERNAL_ERROR
 * (DID Resolution §8) and is documented at THISDID_ERROR_PAGE.
 */
export const THISDID_ERROR_TYPES = {
  RATE_LIMIT_EXCEEDED: {
    type: `${THISDID_ERROR_PAGE}#RATE_LIMIT_EXCEEDED`,
    title: "Too many requests",
    status: 429,
    description:
      "This client sent more resolution requests than ThisDID accepts in a minute. Retry after a minute.",
  },
  PROVIDERS_RATE_LIMITED: {
    type: `${THISDID_ERROR_PAGE}#PROVIDERS_RATE_LIMITED`,
    title: "Every route was rate-limited",
    status: 503,
    description:
      "Every route that can resolve this DID refused the request because of its own rate limit or quota, so nothing is known about the DID. Retry later.",
  },
  PROVIDERS_UNAVAILABLE: {
    type: `${THISDID_ERROR_PAGE}#PROVIDERS_UNAVAILABLE`,
    title: "No route could answer",
    status: 503,
    description:
      "Every route that can resolve this DID failed before giving an answer (a network failure, a timeout, or an unexpected reply), so nothing is known about the DID. Retry later.",
  },
} as const satisfies Record<string, ErrorType>;

/** Internal codes → error types. */
const BY_CODE: Record<string, ErrorType> = {
  invalidDid: INVALID_DID,
  invalidDidUrl: INVALID_DID_URL,
  invalidOptions: INVALID_OPTIONS,
  notFound: NOT_FOUND,
  representationNotSupported: REPRESENTATION_NOT_SUPPORTED,
  invalidDidDocument: INVALID_DID_DOCUMENT,
  methodNotSupported: METHOD_NOT_SUPPORTED,
  unsupportedDidMethod: METHOD_NOT_SUPPORTED,
  featureNotSupported: FEATURE_NOT_SUPPORTED,
  internalError: INTERNAL_ERROR,
  rateLimitExceeded: THISDID_ERROR_TYPES.RATE_LIMIT_EXCEEDED,
  rateLimited: THISDID_ERROR_TYPES.PROVIDERS_RATE_LIMITED,
  providersUnavailable: THISDID_ERROR_TYPES.PROVIDERS_UNAVAILABLE,
};

/**
 * Method-specific codes registered in DID Resolution Extensions for invalid
 * key material (did:key and others): the document the method would produce
 * is malformed, so INVALID_DID_DOCUMENT, with the code kept in `detail`
 * (plan §8, item 1).
 */
const KEY_MATERIAL_CODES = new Set([
  "invalidPublicKey",
  "invalidPublicKeyLength",
  "invalidPublicKeyType",
  "unsupportedPublicKeyType",
]);

function typeFor(code: string): { kind: ErrorType; keepCode: boolean } {
  const known = BY_CODE[code];
  if (known) return { kind: known, keepCode: false };
  if (KEY_MATERIAL_CODES.has(code)) {
    return { kind: INVALID_DID_DOCUMENT, keepCode: true };
  }
  // Any other code is not a §8 type and has no URL of its own: the
  // unexpected-error type, with the code kept in `detail`.
  return { kind: INTERNAL_ERROR, keepCode: true };
}

/** The RFC 9457 object for an internal code and optional message. */
export function problemFor(code: string, message?: string): DidProblem {
  const { kind, keepCode } = typeFor(code);
  const text = message?.trim() || kind.description;
  return {
    type: kind.type,
    title: kind.title,
    detail: keepCode ? `${code}: ${text}` : text,
  };
}

/** The HTTP status for an internal code (DID Resolution §9.1 table). */
export function statusForCode(code: string): number {
  return typeFor(code).kind.status;
}

/**
 * The HTTP status for a resolution result. A deactivated DID is 410, whatever
 * else the result says (§9.1).
 */
export function statusForResult(result: ThisDidResolution): number {
  if (result.didDocumentMetadata?.deactivated === true) return 410;
  const code = result.didResolutionMetadata.error;
  return code ? statusForCode(code) : 200;
}

/** The result as the public sees it: `error` as an RFC 9457 object. */
export type PublicResolution = Omit<
  ThisDidResolution,
  "didResolutionMetadata"
> & {
  didResolutionMetadata: Omit<
    ThisDidResolution["didResolutionMetadata"],
    "error" | "message"
  > & { error?: DidProblem };
};

/**
 * Convert an internal result for the public boundary (HTTP binding, MCP).
 * The internal `message` becomes the error's `detail`.
 */
export function toPublicResult(result: ThisDidResolution): PublicResolution {
  const { error, message, ...rest } = result.didResolutionMetadata as Record<
    string,
    unknown
  > & { error?: string; message?: string };
  if (!error) {
    return {
      ...result,
      didResolutionMetadata: rest as PublicResolution["didResolutionMetadata"],
    };
  }
  return {
    ...result,
    didResolutionMetadata: {
      ...(rest as PublicResolution["didResolutionMetadata"]),
      error: problemFor(
        error,
        typeof message === "string" ? message : undefined,
      ),
    },
  };
}

/** An error-only result in public form (no resolution ran). */
export function publicErrorResult(
  code: string,
  message?: string,
): PublicResolution {
  return {
    didResolutionMetadata: { error: problemFor(code, message) },
    didDocument: null,
    didDocumentMetadata: {},
  };
}
