import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { planChain, resolveDid } from "./resolve";
import {
  canVerify,
  chainFor,
  GOPLAUSIBLE_METHODS,
  ROUTE_CHAINS,
  UPSTREAM_METHOD_SUPPORT,
} from "./resolvers/registry";
import { ALL_METHODS } from "./methods";
import type { Env } from "./types";
import { resetHealthCache, type HealthSnapshot } from "./routing/health";
import { fetchUpstream } from "./resolvers/upstream";

const env = {
  GODIDDY_RESOLVER: "https://godiddy.test",
  ARCHON_RESOLVER: "https://archon.test",
  ARCHON_CID_RESOLVER: "https://gatekeeper.test/api/v1/did",
  GOPLAUSIBLE_RESOLVER: "https://goplausible.test",
  RESOLVER_LABEL: "test",
} as Env;

afterEach(() => {
  vi.unstubAllGlobals();
  resetHealthCache();
});

it("normalizes non-conformant upstream error objects", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          didResolutionMetadata: {
            error: { type: "INTERNAL_ERROR", detail: "private diagnostic" },
          },
          didDocument: null,
          didDocumentMetadata: {},
        },
        { status: 500 },
      ),
    ),
  );
  const result = await fetchUpstream("did:jwk:test", "https://resolver.test");
  expect(result).toMatchObject({
    ok: false,
    failure: {
      error: "internalError",
      metadata: { error: "internalError" },
    },
  });
});

it("canonicalizes upstream problem-details error casing to DIF camelCase", async () => {
  for (const [upstream, expected] of [
    ["METHOD_NOT_SUPPORTED", "methodNotSupported"],
    ["https://w3id.org/security#NOT_FOUND", "notFound"],
    ["INVALID_DID", "invalidDid"],
    // Unregistered codes say nothing about the DID: transport (G5, 2026-12-11).
    ["someVendorSpecificCode", "upstreamError"],
  ] as const) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: { error: { type: upstream } },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 500 },
        ),
      ),
    );
    const result = await fetchUpstream("did:jwk:test", "https://resolver.test");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.error).toBe(expected);
  }
});

it("treats an empty didDocument object as absent so upstream notFound surfaces", async () => {
  // Archon's cid Gatekeeper reports misses as HTTP 200 + `didDocument: {}`.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        didResolutionMetadata: { error: "notFound" },
        didDocument: {},
        didDocumentMetadata: {},
      }),
    ),
  );
  const result = await fetchUpstream(
    "did:cid:missing",
    "https://resolver.test",
  );
  expect(result).toMatchObject({ ok: false, failure: { error: "notFound" } });
});

it("maps an upstream HTTP 429 to a rateLimited transport failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("slow down", { status: 429 })),
  );
  const result = await fetchUpstream("did:jwk:test", "https://resolver.test");
  expect(result).toMatchObject({
    ok: false,
    failure: { error: "rateLimited", status: 429 },
  });
});

describe("resolveDid", () => {
  it("rejects malformed DIDs before routing", async () => {
    expect(
      (await resolveDid("not-a-did", env)).didResolutionMetadata.error,
    ).toBe("invalidDid");
  });

  it("rejects DID URLs that did-resolver's parser accepts but DID Core forbids", async () => {
    for (const input of [
      "did:web:example.com?q=<script>",
      "did:web:example.com#a#b",
      "did:web:example.com/a b",
    ]) {
      expect(
        (await resolveDid(input, env)).didResolutionMetadata.error,
        input,
      ).toBe("invalidDid");
    }
  });

  it("returns unsupportedDidMethod for methods outside the advertised catalog", async () => {
    expect(
      (await resolveDid("did:unknown:123", env)).didResolutionMetadata.error,
    ).toBe("unsupportedDidMethod");
  });

  it("preserves and stops on an authoritative deactivated outcome", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: {
              error: "deactivated",
              upstreamField: "retained",
            },
            didDocument: null,
            didDocumentMetadata: { deactivated: true },
          },
          { status: 410 },
        ),
      ),
    );
    const result = await resolveDid("did:algo:abc", env);
    // D19, DID Resolution §4.4: deactivation is an answer, not an error — no
    // error, a null document, `deactivated: true`, and no contentType.
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didResolutionMetadata.contentType).toBeUndefined();
    expect(
      (result.didResolutionMetadata as Record<string, unknown>).upstreamField,
    ).toBe("retained");
    expect(result.didResolutionMetadata.attempted).toEqual(["goplausible"]);
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata).toEqual({ deactivated: true });
  });

  it("scrubs Alchemy URLs leaking through a successful upstream result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {
            message:
              "resolved via https://eth-mainnet.g.alchemy.com/v2/secret-token",
          },
          didDocument: {
            id: "did:algo:abc",
            service: [
              {
                id: "did:algo:abc#rpc",
                type: "Endpoint",
                serviceEndpoint:
                  "https://polygon-mainnet.g.alchemy.com/v2/secret-token",
              },
            ],
          },
          didDocumentMetadata: {},
        }),
      ),
    );
    const result = await resolveDid("did:algo:abc", env);
    expect(result.didResolutionMetadata.message).toBe(
      "resolved via https://eth-mainnet.g.alchemy.com",
    );
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("scrubs Alchemy URLs leaking through an aggregated upstream failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: {
              error: "notFound",
              message:
                "could not detect network at https://polygon-amoy.g.alchemy.com/v2/secret-token (retry)",
            },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 404 },
        ),
      ),
    );
    const result = await resolveDid("did:algo:abc", env);
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didResolutionMetadata.message).toBe(
      "could not detect network at https://polygon-amoy.g.alchemy.com",
    );
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("rejects an upstream document for a different DID", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: { id: "did:algo:different" },
          didDocumentMetadata: {},
        }),
      ),
    );
    const result = await resolveDid("did:algo:requested", env);
    expect(result.didDocument).toBeNull();
    expect(
      result.didResolutionMetadata.attempts?.every(
        (a) => a.error === "invalidDidDocument",
      ),
    ).toBe(true);
  });

  it("fails over when an upstream returns JSON null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(null)),
    );
    const result = await resolveDid("did:algo:requested", env);
    expect(result.didDocument).toBeNull();
    expect(
      result.didResolutionMetadata.attempts?.every(
        (attempt) => attempt.error === "invalidResponse",
      ),
    ).toBe(true);
  });

  it("routes did:cid through Archon's Gatekeeper endpoint, not its Universal Resolver", async () => {
    const CID_DID =
      "did:cid:bagaaieraoqzjgi6537vyu3h3rtetki5g4bk6stzyqplcmwpqgqxp7fewowcq";
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        return url.startsWith("https://gatekeeper.test/api/v1/did/")
          ? Response.json({
              didDocument: { id: CID_DID, verificationMethod: [] },
              didDocumentMetadata: { versionSequence: "18" },
              didResolutionMetadata: {},
            })
          : new Response("wrong endpoint", { status: 404 });
      }),
    );
    const result = await resolveDid(CID_DID, env);
    expect(result.didDocument?.id).toBe(CID_DID);
    expect(result.didResolutionMetadata.provider).toBe("archon");
    expect(result.didResolutionMetadata.via).toBe(
      "https://gatekeeper.test/api/v1/did",
    );
    expect(result.didResolutionMetadata.network).toBe("IPFS (Archon)");
    expect(urls[0]).toBe(
      `https://gatekeeper.test/api/v1/did/${encodeURIComponent(CID_DID)}`,
    );
  });

  it("labels the network from didDocumentMetadata.method when the driver reports one", async () => {
    // GoPlausible's did:algo resolver reports the ledger it answered from
    // under the DID Resolution method-specific slot.
    const ALGO_DID =
      "did:algo:testnet:addr:GOPLAUSIBLETESTNETADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const answer = (methodSlot?: Record<string, unknown>) =>
      vi.fn(async () =>
        Response.json({
          didDocument: { id: ALGO_DID, verificationMethod: [] },
          didDocumentMetadata: {
            created: "2026-09-08T00:00:00Z",
            ...(methodSlot ? { method: methodSlot } : {}),
          },
          didResolutionMetadata: {},
        }),
      );

    vi.stubGlobal(
      "fetch",
      answer({ type: "addr", blockchain: "Algorand", network: "testnet" }),
    );
    let result = await resolveDid(ALGO_DID, env);
    expect(result.didResolutionMetadata.provider).toBe("GoPlausible");
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");
    // The slot itself is passed through untouched for clients.
    expect(result.didDocumentMetadata.method).toEqual({
      type: "addr",
      blockchain: "Algorand",
      network: "testnet",
    });

    // Without the slot (or with an incomplete one), the network the DID names
    // (did:algo:testnet:…, served since 2026-12-14).
    vi.stubGlobal("fetch", answer());
    result = await resolveDid(ALGO_DID, env);
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");
    vi.stubGlobal("fetch", answer({ type: "addr", network: "" }));
    result = await resolveDid(ALGO_DID, env);
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");

    // Method metadata crosses a resolver trust boundary. Unknown ledgers and
    // blockchain names cannot inject an arbitrary network label.
    vi.stubGlobal(
      "fetch",
      answer({ type: "addr", blockchain: "Algorand", network: "evilnet" }),
    );
    result = await resolveDid(ALGO_DID, env);
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");
    vi.stubGlobal(
      "fetch",
      answer({ type: "addr", blockchain: "Ethereum", network: "testnet" }),
    );
    result = await resolveDid(ALGO_DID, env);
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");
  });

  it("labels a bare did:algo account MainNet, and a testnet DID's error TestNet (2026-12-14)", async () => {
    const ACCOUNT =
      "did:algo:UTI7PAASILRDA3ISHY5M7J7LNRX2AIVQJWI7ZKCCGKVLMFD3VPR5PWSZ4I";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didDocument: { id: ACCOUNT },
          didDocumentMetadata: {},
          didResolutionMetadata: {},
        }),
      ),
    );
    let result = await resolveDid(ACCOUNT, env);
    expect(result.didResolutionMetadata.network).toBe("Algorand MainNet");

    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Response.json(
          {
            didDocument: null,
            didDocumentMetadata: {},
            didResolutionMetadata: {
              error: {
                type: "https://www.w3.org/ns/did#NOT_FOUND",
                title: "DID not found",
              },
            },
          },
          { status: 404 },
        );
      }),
    );
    const TESTNET_APP = "did:algo:testnet:app:999999999999";
    result = await resolveDid(TESTNET_APP, env);
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didResolutionMetadata.network).toBe("Algorand TestNet");
    // GoPlausible is did:algo's one route, for both networks.
    expect(urls).toEqual([
      `https://goplausible.test/${encodeURIComponent(TESTNET_APP)}`,
    ]);
  });

  it("labels a did:algo DID by the network it names, betanet and custom included, and asks GoPlausible (2026-12-15)", async () => {
    // did:algo[:network]:app:<app id>:<64-hex key> (algorandfoundation/did-algo SPEC.md §3).
    const KEY =
      "da490f2d15a625459bf970a3d55e1a646dfd3a956d011546e953e945d39fdada";
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Response.json(
          {
            didDocument: null,
            didDocumentMetadata: {},
            didResolutionMetadata: {
              error: {
                type: "https://www.w3.org/ns/did#NOT_FOUND",
                title: "DID not found",
              },
            },
          },
          { status: 404 },
        );
      }),
    );
    const cases: Array<[string, string]> = [
      [`did:algo:mainnet:app:1845671812:${KEY}`, "Algorand MainNet"],
      [`did:algo:app:1845671812:${KEY}`, "Algorand MainNet"],
      [`did:algo:testnet:app:1845671812:${KEY}`, "Algorand TestNet"],
      [`did:algo:betanet:app:1845671812:${KEY}`, "Algorand BetaNet"],
      [`did:algo:custom:app:1:${KEY}`, "Algorand custom network"],
    ];
    for (const [did, label] of cases) {
      const result = await resolveDid(did, env);
      expect(result.didResolutionMetadata.error).toBe("notFound");
      expect(result.didResolutionMetadata.network).toBe(label);
    }
    expect(urls).toEqual(
      cases.map(
        ([did]) => `https://goplausible.test/${encodeURIComponent(did)}`,
      ),
    );
  });

  it("probation-verifies the local cid driver against Archon's Gatekeeper", async () => {
    const CID_DID =
      "did:cid:bagaaieraoqzjgi6537vyu3h3rtetki5g4bk6stzyqplcmwpqgqxp7fewowcq";
    const doc = {
      id: CID_DID,
      verificationMethod: [
        {
          id: "#key-1",
          controller: CID_DID,
          type: "EcdsaSecp256k1VerificationKey2019",
          publicKeyJwk: { kty: "EC", crv: "secp256k1", x: "xVal", y: "yVal" },
        },
      ],
      authentication: ["#key-1"],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        expect(String(input)).toBe(
          `https://gatekeeper.test/api/v1/did/${encodeURIComponent(CID_DID)}`,
        );
        return Response.json({
          didResolutionMetadata: {},
          didDocument: doc,
          didDocumentMetadata: {},
        });
      }),
    );
    const probationEnv = { ...env, DRIVER_CID: fakeDriver("cid", doc) } as Env;
    const result = await resolveDid(CID_DID, probationEnv);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.route).toBe("local");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "match",
      provider: "archon",
    });
  });

  it("keeps non-cid Archon traffic on the Universal Resolver base", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response("miss", { status: 404 });
      }),
    );
    await resolveDid(
      "did:iden3:polygon:amoy:xC8VZLUUfo5p9DWUawReh7QSstmYN6zR7qsQhQCsw",
      env,
    );
    expect(urls[0]).toMatch(/^https:\/\/archon\.test\//);
  });

  it("falls through a rate-limited provider to the next chain step", async () => {
    ROUTE_CHAINS.nfd = ["goplausible", "godiddy", "archon"];
    onTestFinished(() => {
      ROUTE_CHAINS.nfd = ["local", "goplausible", "archon"];
    });
    const doc = { id: "did:nfd:abc.algo" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).startsWith("https://archon.test")
          ? Response.json({
              didResolutionMetadata: {},
              didDocument: doc,
              didDocumentMetadata: {},
            })
          : new Response("slow down", { status: 429 }),
      ),
    );
    const result = await resolveDid("did:nfd:abc.algo", env);
    expect(result.didDocument).toEqual(doc);
    expect(result.didResolutionMetadata.provider).toBe("archon");
    expect(result.didResolutionMetadata.attempted).toEqual([
      "goplausible",
      "godiddy",
      "archon",
    ]);
  });

  it("reports rateLimited, not notFound, when every provider is throttled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("slow down", { status: 429 })),
    );
    const result = await resolveDid("did:algo:abc", env);
    expect(result.didDocument).toBeNull();
    expect(result.didResolutionMetadata.error).toBe("rateLimited");
    expect(
      result.didResolutionMetadata.attempts?.every(
        (attempt) => attempt.error === "rateLimited" && attempt.status === 429,
      ),
    ).toBe(true);
  });

  it("passes an abort signal to every upstream request", async () => {
    ROUTE_CHAINS.nfd = ["goplausible", "godiddy", "archon"];
    onTestFinished(() => {
      ROUTE_CHAINS.nfd = ["local", "goplausible", "archon"];
    });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return Response.json(null);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await resolveDid("did:nfd:requested.algo", env);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects oversized upstream bodies without trusting Content-Length", async () => {
    ROUTE_CHAINS.nfd = ["goplausible", "godiddy", "archon"];
    onTestFinished(() => {
      ROUTE_CHAINS.nfd = ["local", "goplausible", "archon"];
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: "did:nfd:requested.algo",
              padding: "x".repeat(1024 * 1024),
            }),
            { headers: { "content-type": "application/json" } },
          ),
      ),
    );

    const result = await resolveDid("did:nfd:requested.algo", env);
    expect(result.didResolutionMetadata.attempts).toHaveLength(3);
    expect(
      result.didResolutionMetadata.attempts?.every(
        (attempt) => attempt.error === "invalidResponse",
      ),
    ).toBe(true);
  });
});

it("moves down providers behind healthy fallbacks without deleting them", () => {
  const health: HealthSnapshot = {
    v: 2,
    updatedTs: Date.now(),
    providers: {
      local: {
        status: "down",
        ewmaMs: null,
        successRate: 0,
        consecutiveFails: 3,
        lastOkTs: null,
        lastProbeTs: Date.now(),
      },
    },
  };
  expect(planChain(["local", "godiddy", "archon"], health)).toEqual([
    "godiddy",
    "archon",
    "local",
  ]);
});

// ── Probation double-check (guarantee mechanism for new drivers) ────────────

function fakeDriver(
  method: string,
  doc: Record<string, unknown> | null,
  documentMetadata: Record<string, unknown> = {},
) {
  return {
    fetch: async () =>
      Response.json({
        protocol: 1,
        result: {
          didResolutionMetadata:
            doc || documentMetadata.deactivated ? {} : { error: "notFound" },
          didDocument: doc,
          didDocumentMetadata: documentMetadata,
        },
        driver: {
          method,
          packageName: "test-driver",
          packageVersion: "1.0.0",
          durationMs: 1,
        },
      }),
  };
}

describe("probation verification", () => {
  const DID = "did:webvh:QmTestScid1234:probation.example";
  const doc = (key: string) => ({
    id: DID,
    verificationMethod: [
      {
        id: `${DID}#atproto`,
        controller: DID,
        type: "Multikey",
        publicKeyMultibase: key,
      },
    ],
  });

  it("badges a core match and serves the edge result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: doc("zSameKey"),
          didDocumentMetadata: {},
        }),
      ),
    );
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zSameKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.route).toBe("local");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "match",
      provider: "godiddy",
    });
  });

  it("serves ThisDID's own answer on a core mismatch, marked and logged (G4)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: doc("zRotatedKey"),
          didDocumentMetadata: {},
        }),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zDriverKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.route).toBe("local");
    expect(result.didDocument).toEqual(doc("zDriverKey"));
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "mismatch",
      provider: "godiddy",
      reason: "coreMismatch",
    });
    expect(onMismatch).toHaveBeenCalledOnce();
    expect(onMismatch.mock.calls[0][0]).toMatchObject({
      did: DID,
      method: "webvh",
      provider: "godiddy",
      reason: "coreMismatch",
      // G6: the request's options travel with the evidence; none here.
      options: {},
    });
  });

  it("skips probation when asked (ResolverBinding's calls): no upstream asked, no verification metadata", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zDriverKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, {
      skipProbation: true,
      onMismatch,
    });
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.route).toBe("local");
    expect(result.didDocument).toEqual(doc("zDriverKey"));
    expect(result.didResolutionMetadata.verification).toBeUndefined();
    expect(result.didResolutionMetadata.attempted).toEqual(["local"]);
    expect(upstream).not.toHaveBeenCalled();
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("serves the deactivated side of a deactivation conflict (upstream deactivated)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: { error: "deactivated" },
            didDocument: null,
            didDocumentMetadata: { deactivated: true },
          },
          { status: 410 },
        ),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zDriverKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata.deactivated).toBe(true);
    expect(result.didResolutionMetadata.provider).toBe("godiddy");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "mismatch",
      provider: "godiddy",
      reason: "deactivationConflict",
    });
    expect(onMismatch).toHaveBeenCalledOnce();
  });

  it("serves the deactivated side of a deactivation conflict (local deactivated)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: doc("zKey"),
          didDocumentMetadata: {},
        }),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", null, { deactivated: true }),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata.deactivated).toBe(true);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "mismatch",
      provider: "godiddy",
      reason: "deactivationConflict",
    });
    expect(onMismatch).toHaveBeenCalledOnce();
  });

  const withFiles = (endpoint: string, key = "zKey") => ({
    ...doc(key),
    service: [
      { id: `${DID}#files`, type: "relativeRef", serviceEndpoint: endpoint },
    ],
  });

  it("serves the side the did:webvh spec supports on an adjudicated divergence, still counted as a mismatch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          // Godiddy's form: relative id, no trailing slash.
          didDocument: {
            ...doc("zKey"),
            service: [
              {
                id: "#files",
                type: "relativeRef",
                serviceEndpoint: "https://probation.example/demo",
              },
            ],
          },
          didDocumentMetadata: {},
        }),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver(
        "webvh",
        withFiles("https://probation.example/demo/"),
      ),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "mismatch",
      provider: "godiddy",
      reason: "adjudicated:webvh-files-trailing-slash",
    });
    expect(onMismatch.mock.calls[0][0].reason).toBe(
      "adjudicated:webvh-files-trailing-slash",
    );
  });

  it("does not adjudicate when anything besides the known divergence differs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: withFiles("https://probation.example/demo", "zAnother"),
          didDocumentMetadata: {},
        }),
      ),
    );
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver(
        "webvh",
        withFiles("https://probation.example/demo/"),
      ),
    } as Env;
    const result = await resolveDid(DID, probationEnv);
    expect(result.didResolutionMetadata.verification?.reason).toBe(
      "coreMismatch",
    );
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
  });

  it("marks different versions unverified, not a mismatch (G3)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: doc("zNewerKey"),
          didDocumentMetadata: { versionId: "5-QmNewer" },
        }),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey"), {
        versionId: "4-QmOlder",
      }),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "godiddy",
      reason: "differentVersions",
    });
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("never excuses a deactivation conflict as different versions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: {},
            didDocument: null,
            didDocumentMetadata: { deactivated: true, versionId: "5-QmGone" },
          },
          { status: 410 },
        ),
      ),
    );
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey"), {
        versionId: "4-QmOlder",
      }),
    } as Env;
    const result = await resolveDid(DID, probationEnv);
    expect(result.didDocumentMetadata.deactivated).toBe(true);
    expect(result.didResolutionMetadata.verification?.reason).toBe(
      "deactivationConflict",
    );
  });

  it("serves the edge result unbadged when the upstream is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    // Godiddy gave no answer, so the next verifier, Archon, was asked too.
    expect(result.didResolutionMetadata.attempted).toEqual([
      "local",
      "godiddy",
      "archon",
    ]);
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "archon",
      reason: "upstreamUnavailable",
    });
  });

  it("serves the edge result unbadged when the verifier is rate-limited", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("slow down", { status: 429 })),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didDocument?.id).toBe(DID);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "archon",
      reason: "upstreamRateLimited",
    });
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("treats upstream notFound as unverified, never a mismatch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didDocument: null,
            didResolutionMetadata: { error: "notFound" },
            didDocumentMetadata: {},
          },
          { status: 404 },
        ),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didDocument?.id).toBe(DID);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "godiddy",
      reason: "upstream:notFound",
    });
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("verifies did:plc against archon, its only capable verifier", async () => {
    // Godiddy does not speak plc, but Archon does (resolution-verified) — the
    // capability map routes the double-check straight to Archon.
    const did = "did:plc:z72i7hdynmk6r22z27h6tvur";
    const plcDoc = {
      id: did,
      verificationMethod: [
        {
          id: `${did}#atproto`,
          controller: did,
          type: "Multikey",
          publicKeyMultibase: "zPLCKey",
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        expect(String(input)).toContain("archon.test");
        return Response.json({
          didResolutionMetadata: {},
          didDocument: plcDoc,
          didDocumentMetadata: {},
        });
      }),
    );
    const probationEnv = {
      ...env,
      DRIVER_PLC: fakeDriver("plc", plcDoc),
    } as Env;
    const result = await resolveDid(did, probationEnv);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "match",
      provider: "archon",
    });
  });

  it("skips the double-check when the only capable verifier is down", async () => {
    // did:jwk's only capable verifier is Godiddy (Archon's jwk driver is
    // broken); with Godiddy down, no redundant call is made at all.
    const snapshot: HealthSnapshot = {
      v: 2,
      updatedTs: Date.now(),
      providers: {
        godiddy: {
          status: "down",
          ewmaMs: null,
          successRate: 0,
          consecutiveFails: 5,
          lastOkTs: null,
          lastProbeTs: Date.now(),
        },
      },
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const jwkDid = "did:jwk:dGVzdA";
    const probationEnv = {
      ...env,
      STATS_KV: { get: async () => JSON.stringify(snapshot) },
      DRIVER_JWK: fakeDriver("jwk", {
        id: jwkDid,
        verificationMethod: [
          {
            id: `${jwkDid}#0`,
            type: "Multikey",
            controller: jwkDid,
            publicKeyMultibase: "zK",
          },
        ],
      }),
    } as unknown as Env;
    const result = await resolveDid(jwkDid, probationEnv);
    // No wasted call to an incapable or down upstream — served at edge speed.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "godiddy",
      reason: "upstreamUnavailable",
    });
  });

  it("exempts NEAR implicit accounts from the double-check", async () => {
    const implicit = `did:near:${"a1".repeat(32)}`;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const probationEnv = {
      ...env,
      DRIVER_NEAR: fakeDriver("near", {
        id: implicit,
        verificationMethod: [
          {
            id: `${implicit}#owner`,
            type: "Ed25519VerificationKey2018",
            controller: implicit,
            publicKeyBase58: "Key",
          },
        ],
      }),
    } as Env;
    const result = await resolveDid(implicit, probationEnv);
    expect(fetchMock).not.toHaveBeenCalled(); // no upstream consulted
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.verification).toBeUndefined();
  });

  it("treats verifier method-unsupported as unverifiable, not a mismatch", async () => {
    // Godiddy answers 501 METHOD_NOT_SUPPORTED for did:plc — the verifier has
    // no opinion about the DID, so the edge result must be served unbadged.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didDocument: null,
            didResolutionMetadata: {
              error: {
                type: "METHOD_NOT_SUPPORTED",
                title: "The DID method is not supported.",
              },
            },
            didDocumentMetadata: {},
          },
          { status: 501 },
        ),
      ),
    );
    const onMismatch = vi.fn();
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv, { onMismatch });
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didDocument?.id).toBe(DID);
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "archon",
      reason: "upstreamUnsupported",
    });
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("treats an upstream INTERNAL_ERROR as transport, not a mismatch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didDocument: null,
            didResolutionMetadata: {
              error: { type: "INTERNAL_ERROR", title: "internal" },
            },
            didDocumentMetadata: {},
          },
          { status: 500 },
        ),
      ),
    );
    const probationEnv = {
      ...env,
      DRIVER_WEBVH: fakeDriver("webvh", doc("zKey")),
    } as Env;
    const result = await resolveDid(DID, probationEnv);
    expect(result.didDocument?.id).toBe(DID);
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "archon",
      reason: "upstreamUnavailable",
    });
  });
});

describe("GoPlausible serves did:algo and did:nfd only (2026-09-10)", () => {
  it("keeps the goplausible step out of every other method's chain", () => {
    expect([...GOPLAUSIBLE_METHODS].sort()).toEqual(["algo", "nfd"]);
    expect(UPSTREAM_METHOD_SUPPORT.goplausible).toBe(GOPLAUSIBLE_METHODS);
    expect(ALL_METHODS).toEqual(expect.arrayContaining(["algo", "nfd"]));
    for (const method of ALL_METHODS) {
      if (GOPLAUSIBLE_METHODS.has(method)) {
        expect(chainFor(method), method).toContain("goplausible");
        continue;
      }
      expect(chainFor(method), method).not.toContain("goplausible");
    }
    expect(chainFor("not-a-catalogued-method")).not.toContain("goplausible");
  });

  // Owner, 2026-12-12: GoPlausible's resolver is did:algo's one authority, so
  // no other resolver is asked, after a verdict or an outage.
  it("routes did:algo to GoPlausible only", () => {
    expect(chainFor("algo")).toEqual(["goplausible"]);
  });

  it("answers GoPlausible's did:algo notFound without asking another resolver", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(input instanceof Request ? input.url : String(input));
        return Response.json(
          {
            didResolutionMetadata: {
              error: {
                type: "https://www.w3.org/ns/did#NOT_FOUND",
                title: "DID not found",
              },
            },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 404 },
        );
      }),
    );
    const result = await resolveDid("did:algo:mainnet:app:999999999999", env);
    expect(result.didDocument).toBeNull();
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didResolutionMetadata.attempted).toEqual(["goplausible"]);
    expect(urls).toHaveLength(1);
    expect(urls[0].startsWith("https://goplausible.test")).toBe(true);
  });

  it("answers a did:algo outage as unavailable, without another resolver's document", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        urls.push(url);
        // Only GoPlausible fails; any other resolver would answer a document.
        return url.startsWith("https://goplausible.test")
          ? new Response("bad gateway", { status: 502 })
          : Response.json({
              didResolutionMetadata: {},
              didDocument: { id: "did:algo:mainnet:app:1" },
              didDocumentMetadata: {},
            });
      }),
    );
    const result = await resolveDid("did:algo:mainnet:app:1", env);
    expect(result.didDocument).toBeNull();
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
    expect(result.didResolutionMetadata.attempted).toEqual(["goplausible"]);
    expect(urls.every((u) => u.startsWith("https://goplausible.test"))).toBe(
      true,
    );
  });

  it("drops a misconfigured goplausible step for another method without sending a request", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(input instanceof Request ? input.url : String(input));
        return Response.json({
          didResolutionMetadata: {},
          didDocument: { id: "did:web:example.com" },
          didDocumentMetadata: {},
        });
      }),
    );
    ROUTE_CHAINS.web = ["goplausible", "godiddy"];
    try {
      const result = await resolveDid("did:web:example.com", env);
      expect(result.didResolutionMetadata.attempted).not.toContain(
        "goplausible",
      );
      expect(result.didResolutionMetadata.provider).toBe("godiddy");
      expect(urls.some((u) => u.startsWith("https://goplausible.test"))).toBe(
        false,
      );
    } finally {
      delete ROUTE_CHAINS.web;
    }
  });
});

describe("routes decided on 2026-12-12 (owner)", () => {
  const NFD = "did:nfd:nfdomains.algo";
  const nfdDoc = {
    id: NFD,
    verificationMethod: [
      {
        id: `${NFD}#owner`,
        type: "Ed25519VerificationKey2020",
        controller: NFD,
        publicKeyMultibase: "z6MkmkABzkk9ypuGvPo3cVJmGmspdJpxc3QNiiDbS2DQEZmr",
      },
    ],
    authentication: [`${NFD}#owner`],
  };

  it("routes did:nfd through ThisDID's driver, then GoPlausible, then Archon", () => {
    expect(chainFor("nfd")).toEqual(["local", "goplausible", "archon"]);
    expect(UPSTREAM_METHOD_SUPPORT.archon?.has("nfd")).toBe(true);
    expect(UPSTREAM_METHOD_SUPPORT.archon?.has("peer")).toBe(true);
    expect(UPSTREAM_METHOD_SUPPORT.godiddy?.has("nfd")).toBe(false);
  });

  it("gives the methods no upstream resolves ThisDID's driver only", () => {
    for (const method of ["dht", "polygonid", "xrpl"]) {
      expect(chainFor(method), method).toEqual(["local"]);
    }
    // did:peer keeps its fallbacks: Archon resolves it.
    expect(chainFor("peer")).toEqual(["local", "godiddy", "archon"]);
  });

  it("asks no upstream when the driver of a local-only method fails", async () => {
    const fetchMock = vi.fn(
      async () => new Response("unused", { status: 500 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolveDid(
      "did:xrpl:0:rNotThereXXXXXXXXXXXXXXXXXXXXXXXX",
      {
        ...env,
        DRIVER_XRPL: fakeDriver("xrpl", null),
      } as Env,
    );
    expect(result.didResolutionMetadata.attempted).toEqual(["local"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("verifies did:nfd with Archon, never GoPlausible (owner, 2026-12-14)", async () => {
    // GoPlausible's algo-worker runs a copy of ThisDID's did:nfd driver
    // (goplausible-worker c8b8461): it stays a fallback, never a verifier.
    expect(canVerify("goplausible", "nfd")).toBe(false);
    expect(canVerify("archon", "nfd")).toBe(true);
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Response.json({
          didResolutionMetadata: {},
          didDocument: nfdDoc,
          didDocumentMetadata: {},
        });
      }),
    );
    const result = await resolveDid(NFD, {
      ...env,
      DRIVER_NFD: fakeDriver("nfd", nfdDoc),
    } as Env);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.attempted).toEqual(["local", "archon"]);
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "match",
      provider: "archon",
    });
    expect(urls.some((u) => u.startsWith("https://goplausible.test"))).toBe(
      false,
    );
  });

  it("leaves did:nfd unverified when Archon gives no answer, without asking GoPlausible", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response("bad gateway", { status: 502 });
      }),
    );
    const result = await resolveDid(NFD, {
      ...env,
      DRIVER_NFD: fakeDriver("nfd", nfdDoc),
    } as Env);
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didResolutionMetadata.attempted).toEqual(["local", "archon"]);
    expect(result.didResolutionMetadata.verification).toMatchObject({
      status: "unverified",
      provider: "archon",
    });
    expect(urls.some((u) => u.startsWith("https://goplausible.test"))).toBe(
      false,
    );
  });

  it("takes Archon's verdict as its answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: { error: "notFound" },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 404 },
        ),
      ),
    );
    const result = await resolveDid(NFD, {
      ...env,
      DRIVER_NFD: fakeDriver("nfd", nfdDoc),
    } as Env);
    expect(result.didResolutionMetadata.attempted).toEqual(["local", "archon"]);
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "archon",
      reason: "upstream:notFound",
    });
  });

  it("serves GoPlausible before Archon when ThisDID's did:nfd driver fails", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Response.json({
          didResolutionMetadata: {},
          didDocument: nfdDoc,
          didDocumentMetadata: {},
        });
      }),
    );
    const failing = {
      fetch: async () => new Response("driver down", { status: 503 }),
    };
    const result = await resolveDid(NFD, {
      ...env,
      DRIVER_NFD: failing,
    } as unknown as Env);
    expect(result.didDocument?.id).toBe(NFD);
    expect(result.didResolutionMetadata.provider).toBe("GoPlausible");
    expect(result.didResolutionMetadata.attempted).toEqual([
      "local",
      "archon",
      "goplausible",
    ]);
    // Archon, asked as the verifier, is not asked again.
    expect(
      urls.filter((u) => u.startsWith("https://archon.test")),
    ).toHaveLength(1);
  });

  it("serves Archon's answer, already in hand, when ThisDID's driver and GoPlausible fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).startsWith("https://archon.test")
          ? Response.json({
              didResolutionMetadata: {},
              didDocument: nfdDoc,
              didDocumentMetadata: {},
            })
          : new Response("bad gateway", { status: 502 }),
      ),
    );
    const failing = {
      fetch: async () => new Response("driver down", { status: 503 }),
    };
    const result = await resolveDid(NFD, {
      ...env,
      DRIVER_NFD: failing,
    } as unknown as Env);
    expect(result.didDocument?.id).toBe(NFD);
    expect(result.didResolutionMetadata.provider).toBe("archon");
    expect(result.didResolutionMetadata.attempted).toEqual([
      "local",
      "archon",
      "goplausible",
    ]);
  });
});
