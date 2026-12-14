/**
 * Every served document passes DID Core 1.0, whichever step answered (open
 * item O1 of the CRD conformance check, owner's go 2026-12-13; DID Resolution
 * §4, statement 4 (6)), and is labelled with the representation it conforms
 * to (owner's decision, 2026-12-13).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemFor, statusForCode } from "./did-errors";
import { resolveDid } from "./resolve";
import { resetHealthCache } from "./routing/health";
import type { Env } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  resetHealthCache();
});

const DID = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
const KEY = "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";

const valid = {
  "@context": "https://www.w3.org/ns/did/v1",
  id: DID,
  verificationMethod: [
    {
      id: `${DID}#${KEY}`,
      type: "Multikey",
      controller: DID,
      publicKeyMultibase: KEY,
    },
  ],
  authentication: [`${DID}#${KEY}`],
};
/** DID Core §5.2: a verification method MUST have a controller. */
const noController = {
  ...valid,
  verificationMethod: [
    { id: `${DID}#${KEY}`, type: "Multikey", publicKeyMultibase: KEY },
  ],
};
/** DID Core §5.4: an endpoint string MUST be a URI (the suite's cheqd testnet DID). */
const nameEndpoint = {
  ...valid,
  service: [
    {
      id: "#org",
      type: "LinkedOrganization",
      serviceEndpoint: "A Registry (GRID)",
    },
  ],
};

function driver(document: unknown, contentType?: string) {
  return {
    fetch: async () =>
      Response.json({
        protocol: 1,
        result: {
          didResolutionMetadata: contentType ? { contentType } : {},
          didDocument: document,
          didDocumentMetadata: {},
        },
        driver: {
          method: "key",
          packageName: "test",
          packageVersion: "0",
          durationMs: 1,
        },
      }),
  };
}

function upstreams(
  byHost: Record<string, { document: unknown; contentType?: string }>,
) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).host;
      calls.push(host);
      const answer = byHost[host];
      if (!answer) return new Response("{}", { status: 503 });
      return Response.json({
        didResolutionMetadata: answer.contentType
          ? { contentType: answer.contentType }
          : {},
        didDocument: answer.document,
        didDocumentMetadata: {},
      });
    }),
  );
  return calls;
}

const env = (localDocument: unknown, contentType?: string) =>
  ({
    GODIDDY_RESOLVER: "https://godiddy.test",
    ARCHON_RESOLVER: "https://archon.test",
    GOPLAUSIBLE_RESOLVER: "https://goplausible.test",
    RESOLVER_LABEL: "test",
    DRIVER_KEY: driver(localDocument, contentType),
  }) as unknown as Env;

describe("the document check at the gateway (statement 4 (6))", () => {
  it("treats a driver's invalid document as that step's INVALID_DID_DOCUMENT and moves on", async () => {
    const calls = upstreams({ "godiddy.test": { document: valid } });
    const result = await resolveDid(DID, env(noController));
    expect(result.didResolutionMetadata.provider).toBe("godiddy");
    expect(result.didResolutionMetadata.attempted).toEqual([
      "local",
      "godiddy",
    ]);
    expect(result.didDocument).toEqual(valid);
    expect(calls).toEqual(["godiddy.test"]);
  });

  it("treats an upstream's invalid document the same way", async () => {
    upstreams({
      "godiddy.test": { document: nameEndpoint },
      "archon.test": { document: valid },
    });
    const result = await resolveDid(DID, env(null));
    expect(result.didResolutionMetadata.provider).toBe("archon");
    expect(result.didDocument).toEqual(valid);
  });

  it("answers INVALID_DID_DOCUMENT, naming the rule, when no step has a DID document", async () => {
    upstreams({
      "godiddy.test": { document: nameEndpoint },
      "archon.test": { document: nameEndpoint },
    });
    const result = await resolveDid(DID, env(noController));
    const meta = result.didResolutionMetadata as Record<string, unknown>;
    expect(meta.error).toBe("invalidDidDocument");
    // The HTTP binding's RFC 9457 object and status (DID Resolution §8, §9.1).
    const problem = problemFor("invalidDidDocument", meta.message as string);
    expect(problem.type).toBe("https://www.w3.org/ns/did#INVALID_DID_DOCUMENT");
    expect(problem.detail).toBe(
      "The DID document verificationMethod[0].controller must be a DID (§5.2, §3.1).",
    );
    expect(statusForCode("invalidDidDocument")).toBe(500);
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata).toEqual({});
    expect(meta.attempts).toEqual([
      expect.objectContaining({ step: "local", error: "invalidDidDocument" }),
      expect.objectContaining({
        step: "godiddy",
        error: "invalidDidDocument",
        message:
          "The DID document service[0].serviceEndpoint must be a URI (§5.4).",
      }),
      expect.objectContaining({ step: "archon", error: "invalidDidDocument" }),
    ]);
  });

  it("serves a document labelled application/did (DID 1.1) as application/did+json, unchanged", async () => {
    const v11 = { ...valid, "@context": ["https://www.w3.org/TR/did-1.1"] };
    upstreams({
      "godiddy.test": { document: v11, contentType: "application/did" },
    });
    const result = await resolveDid(DID, env(null));
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+json",
    );
    expect(result.didDocument).toEqual(v11);
  });

  it("serves a JSON-LD label without the DID Core context as application/did+json, unchanged", async () => {
    // ThisDID's did:sol driver writes the old context.
    const legacy = {
      ...valid,
      "@context": ["https://w3id.org/did/v1.0", "https://w3id.org/sol/v1"],
    };
    const result = await resolveDid(
      DID,
      env(legacy, "application/did+ld+json"),
    );
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+json",
    );
    expect(result.didDocument).toEqual(legacy);
  });

  it("keeps application/did+ld+json for a document with the DID Core context", async () => {
    const result = await resolveDid(DID, env(valid));
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+ld+json",
    );
  });

  it("does not check a deactivated DID's document, which is never served (D19)", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const deactivated = {
      fetch: async () =>
        Response.json({
          protocol: 1,
          result: {
            didResolutionMetadata: {},
            didDocument: noController,
            didDocumentMetadata: { deactivated: true },
          },
          driver: {
            method: "key",
            packageName: "test",
            packageVersion: "0",
            durationMs: 1,
          },
        }),
    };
    const result = await resolveDid(DID, {
      ...env(null),
      DRIVER_KEY: deactivated,
    } as unknown as Env);
    expect(result.didDocumentMetadata.deactivated).toBe(true);
    expect(result.didDocument).toBeNull();
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
  });
});
