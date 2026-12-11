/**
 * Who is served when a probation double-check disagrees — guarantee G4 of
 * Phase 1 step 0 (owner decision, 2026-12-11: option "b").
 *
 * 1. Deactivation conflict (one side says deactivated, the other active):
 *    the deactivated answer is served, whichever side gave it. Trusting the
 *    keys of a DID that may be deactivated is the costlier mistake.
 * 2. Adjudicated divergence (listed below): the side the method's normative
 *    text supports is served.
 * 3. Any other core mismatch: ThisDID's own driver answer is served.
 *
 * In every case the result stays marked `mismatch` and is logged with both
 * documents, so match and mismatch counts — and the directory scores built on
 * them — are what they would be under any serving rule. Only the served
 * document and the `reason` differ: `coreMismatch`, `deactivationConflict`,
 * or `adjudicated:<id>`.
 *
 * Until 2026-12-11 the upstream was served on every mismatch. The mismatch
 * log of the 90 days before showed that rule serving the wrong side, for
 * example Godiddy's did:webvh `#files` endpoint without the trailing slash
 * that the did:webvh specification derives (entry below).
 */
import type { DIDDocument, DIDResolutionResult } from "did-resolver";
import { compareCores } from "./verify";

export interface Adjudication {
  /** Stable id, recorded as `adjudicated:<id>`. */
  id: string;
  method: string;
  winner: "local" | "upstream";
  summary: string;
  /** The normative text that decides it. */
  citation: string;
  /**
   * The losing document rewritten into the winner's form for this one
   * divergence, or null when the divergence is absent. The adjudication
   * applies only when that rewrite makes the two cores match: any other
   * difference keeps the comparison an ordinary core mismatch.
   */
  reconcile(winner: DIDDocument, loser: DIDDocument): DIDDocument | null;
}

function serviceList(doc: DIDDocument): Record<string, unknown>[] {
  return Array.isArray(doc.service)
    ? (doc.service as unknown as Record<string, unknown>[])
    : [];
}

function isFilesService(
  service: Record<string, unknown>,
  did: string,
): boolean {
  const types = Array.isArray(service.type) ? service.type : [service.type];
  return (
    (service.id === "#files" || service.id === `${did}#files`) &&
    types.includes("relativeRef")
  );
}

export const ADJUDICATIONS: readonly Adjudication[] = [
  {
    id: "webvh-files-trailing-slash",
    method: "webvh",
    winner: "local",
    summary:
      "The implicit #files serviceEndpoint keeps its trailing slash: it is the DID-to-HTTPS URL with the final segment (did.jsonl) removed. Godiddy's answer drops the slash.",
    citation: "https://identity.foundation/didwebvh/v1.0/#did-url-resolution",
    reconcile(winner, loser) {
      const winnerFiles = serviceList(winner).find((s) =>
        isFilesService(s, winner.id),
      );
      const endpoint = winnerFiles?.serviceEndpoint;
      if (typeof endpoint !== "string" || !endpoint.endsWith("/")) return null;
      let changed = false;
      const service = serviceList(loser).map((s) => {
        if (
          isFilesService(s, loser.id) &&
          typeof s.serviceEndpoint === "string" &&
          `${s.serviceEndpoint}/` === endpoint
        ) {
          changed = true;
          return { ...s, serviceEndpoint: endpoint };
        }
        return s;
      });
      return changed ? ({ ...loser, service } as unknown as DIDDocument) : null;
    },
  },
];

export type MismatchReason =
  "coreMismatch" | "deactivationConflict" | `adjudicated:${string}`;

export interface MismatchDecision {
  serve: "local" | "upstream";
  reason: MismatchReason;
}

/** Decide which side a probation mismatch serves (see the rules above). */
export function decideMismatch(
  method: string,
  local: DIDResolutionResult,
  upstream: DIDResolutionResult,
): MismatchDecision {
  const localDeactivated = local.didDocumentMetadata?.deactivated === true;
  const upstreamDeactivated =
    upstream.didDocumentMetadata?.deactivated === true;
  if (localDeactivated !== upstreamDeactivated) {
    return {
      serve: localDeactivated ? "local" : "upstream",
      reason: "deactivationConflict",
    };
  }
  const localDoc = local.didDocument;
  const upstreamDoc = upstream.didDocument;
  if (localDoc && upstreamDoc) {
    for (const entry of ADJUDICATIONS) {
      if (entry.method !== method) continue;
      const rewritten =
        entry.winner === "local"
          ? entry.reconcile(localDoc, upstreamDoc)
          : entry.reconcile(upstreamDoc, localDoc);
      if (!rewritten) continue;
      const verdict =
        entry.winner === "local"
          ? compareCores(local, { ...upstream, didDocument: rewritten })
          : compareCores({ ...local, didDocument: rewritten }, upstream);
      if (verdict === "match") {
        return { serve: entry.winner, reason: `adjudicated:${entry.id}` };
      }
    }
  }
  return { serve: "local", reason: "coreMismatch" };
}
