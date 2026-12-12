/**
 * DID Core representation negotiation for a driver result (ThisDID).
 *
 * `accept` names the representation the caller wants. `application/did+json`
 * strips the JSON-LD context; `application/did+ld+json` keeps it, adding the
 * DID Core context to a plain-JSON document as DID Core's JSON → JSON-LD
 * production rule defines. Anything else is `representationNotSupported`.
 * Errors and empty results pass through untouched, and an absent `accept`
 * leaves the driver's own choice — previously every request succeeded with
 * that choice whatever the caller asked for.
 */
import type { DIDResolutionResult } from "did-resolver";
export declare const DID_JSON = "application/did+json";
export declare const DID_LD_JSON = "application/did+ld+json";
export declare const DID_CORE_CONTEXT = "https://www.w3.org/ns/did/v1";
export declare function applyRepresentation(result: DIDResolutionResult, accept: unknown): DIDResolutionResult;
//# sourceMappingURL=representation.d.ts.map