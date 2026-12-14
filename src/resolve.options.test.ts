/**
 * Resolution options through the gateway — Phase 1, decisions D20 and D21.
 * What reaches the drivers and the upstreams, in which order errors win, and
 * which steps may answer a request that carries options.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDid } from "./resolve";
import { resetHealthCache } from "./routing/health";
import {
  CAPABILITIES_KEY,
  capabilityKey,
  resetCapabilityCache,
  UPSTREAM_OPTION_CAPABILITIES,
  type CapabilitySnapshot,
  type OptionCapability,
} from "./resolvers/capabilities";
import type { Env } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  resetHealthCache();
  resetCapabilityCache();
});

const baseEnv = {
  GODIDDY_RESOLVER: "https://godiddy.test",
  ARCHON_RESOLVER: "https://archon.test",
  ARCHON_CID_RESOLVER: "https://gatekeeper.test/api/v1/did",
  GOPLAUSIBLE_RESOLVER: "https://goplausible.test",
  RESOLVER_LABEL: "test",
} as Env;

/** A driver binding that records the requests it receives. */
function recordingDriver(method: string, doc: Record<string, unknown>) {
  const bodies: Record<string, unknown>[] = [];
  return {
    bodies,
    binding: {
      fetch: async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          protocol: 1,
          result: {
            didResolutionMetadata: {},
            didDocument: doc,
            didDocumentMetadata: {},
          },
          driver: {
            method,
            packageName: "test",
            packageVersion: "0",
            durationMs: 1,
          },
        });
      },
    },
  };
}

function kvWith(snapshot: CapabilitySnapshot) {
  return {
    get: async (key: string) =>
      key === CAPABILITIES_KEY ? JSON.stringify(snapshot) : null,
  } as unknown as KVNamespace;
}

const WEBVH = "did:webvh:QmTestScid1234:options.example";
const webvhDoc = { id: WEBVH };
const CHEQD = "did:cheqd:mainnet:8c5ed308-8695-41fe-9750-4c5b2a714cff";

describe("resolution options (D20, D21)", () => {
  it("answers featureNotSupported for a version option on a method without versions, asking nobody", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const key = recordingDriver("key", { id: "did:key:z6MkTest" });
    const result = await resolveDid(
      "did:key:z6MkTest",
      { ...baseEnv, DRIVER_KEY: key.binding } as Env,
      undefined,
      { versionId: ["1"] },
    );
    expect(result.didResolutionMetadata.error).toBe("featureNotSupported");
    expect(key.bodies).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("checks the DID and the method before the options", async () => {
    const bad = await resolveDid("not-a-did", baseEnv, undefined, {
      foo: ["1"],
    });
    expect(bad.didResolutionMetadata.error).toBe("invalidDid");
    const unsupported = await resolveDid(
      "did:unsupported:123",
      baseEnv,
      undefined,
      { foo: ["1"] },
    );
    expect(unsupported.didResolutionMetadata.error).toBe(
      "unsupportedDidMethod",
    );
  });

  it("refuses invalid options before any step runs", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const webvh = recordingDriver("webvh", webvhDoc);
    const env = { ...baseEnv, DRIVER_WEBVH: webvh.binding } as Env;
    const queries: Record<string, string[]>[] = [
      { versionId: ["1-QmA"], versionTime: ["2026-01-01T00:00:00Z"] },
      { versionTime: ["2026-01-01T00:00:00.000Z"] },
      { versionId: ["1-QmA", "2-QmB"] },
      { accept: ["application/did+json"] },
    ];
    for (const query of queries) {
      const result = await resolveDid(WEBVH, env, undefined, query);
      expect(result.didResolutionMetadata.error, JSON.stringify(query)).toBe(
        "invalidOptions",
      );
    }
    expect(webvh.bodies).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards a version option to ThisDID's driver and never to an upstream that does not honour it", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const webvh = recordingDriver("webvh", webvhDoc);
    const result = await resolveDid(
      WEBVH,
      { ...baseEnv, DRIVER_WEBVH: webvh.binding } as Env,
      undefined,
      { versionId: ["3-QmVersion"] },
    );
    expect(result.didDocument).toEqual(webvhDoc);
    expect(webvh.bodies[0]).toMatchObject({
      did: WEBVH,
      options: { versionId: "3-QmVersion" },
    });
    // did:webvh is on probation, but no upstream is confirmed for versionId:
    // the double-check is skipped rather than compared with the latest version.
    expect(result.didResolutionMetadata.verification).toEqual({
      status: "unverified",
      provider: "godiddy",
      reason: "upstreamLacksOption",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends did:iden3's state to ThisDID's driver only, and serves its notFound", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    // The official W3C suite's not-found case for did:iden3.
    const IDEN3 =
      "did:iden3:polygon:main:wpaFHwfPYjVnimeX1gSxvxonmQ1NG66AcAPPbDWn8";
    const state =
      "0000000000000000000000000000000000000000000000000000000000000001";
    const bodies: Record<string, unknown>[] = [];
    const iden3 = {
      fetch: async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          protocol: 1,
          result: {
            didResolutionMetadata: { error: "notFound" },
            didDocument: null,
            didDocumentMetadata: {},
          },
          driver: {
            method: "iden3",
            packageName: "test",
            packageVersion: "0",
            durationMs: 1,
          },
        });
      },
    };
    const env = { ...baseEnv, DRIVER_IDEN3: iden3 } as Env;
    const result = await resolveDid(IDEN3, env, undefined, {
      state: [state],
    });
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(bodies[0]).toMatchObject({ did: IDEN3, options: { state } });
    // Neither Archon nor Godiddy is confirmed to honour state.
    expect(result.didResolutionMetadata.chain).toBe("local");
    expect(fetch).not.toHaveBeenCalled();

    // The option is did:iden3's (and did:polygonid's) alone.
    const key = recordingDriver("key", { id: "did:key:z6MkTest" });
    const other = await resolveDid(
      "did:key:z6MkTest",
      { ...baseEnv, DRIVER_KEY: key.binding } as Env,
      undefined,
      { state: [state] },
    );
    expect(other.didResolutionMetadata.error).toBe("featureNotSupported");
    expect(key.bodies).toHaveLength(0);
  });

  it("sends did:iden3's gist to ThisDID's driver only", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const IDEN3 =
      "did:iden3:polygon:main:wpaFHwfPYjVnimeX1gSxvxonmQ1NG66AcAPPbDWn8";
    // A past GIST root of Polygon mainnet, in force until block 82282959.
    const gist =
      "13b5adc020c2f2e14f6b206bb8d03f7bb86069651c809ea4d1cab365e22c7d01";
    const iden3 = recordingDriver("iden3", { id: IDEN3 });
    const result = await resolveDid(
      IDEN3,
      { ...baseEnv, DRIVER_IDEN3: iden3.binding } as Env,
      undefined,
      { gist: [gist] },
    );
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(iden3.bodies[0]).toMatchObject({ did: IDEN3, options: { gist } });
    expect(result.didResolutionMetadata.chain).toBe("local");
    expect(fetch).not.toHaveBeenCalled();

    const key = recordingDriver("key", { id: "did:key:z6MkTest" });
    const other = await resolveDid(
      "did:key:z6MkTest",
      { ...baseEnv, DRIVER_KEY: key.binding } as Env,
      undefined,
      { gist: [gist] },
    );
    expect(other.didResolutionMetadata.error).toBe("featureNotSupported");
    expect(key.bodies).toHaveLength(0);
  });

  it("answers featureNotSupported when no route can honour the option at present (fail-closed)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const cheqd = recordingDriver("cheqd", { id: CHEQD });
    // ThisDID's cheqd driver has no version support, and Godiddy's capability
    // has no contract check yet.
    const result = await resolveDid(
      CHEQD,
      { ...baseEnv, DRIVER_CHEQD: cheqd.binding } as Env,
      undefined,
      { versionTime: ["2026-01-01T00:00:00Z"] },
    );
    expect(result.didResolutionMetadata.error).toBe("featureNotSupported");
    expect(cheqd.bodies).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the option to a confirmed upstream as a query parameter, with the DID encoded", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        didResolutionMetadata: {},
        didDocument: { id: CHEQD },
        didDocumentMetadata: { versionId: "older" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const cheqd = recordingDriver("cheqd", { id: CHEQD });
    const snapshot: CapabilitySnapshot = {
      v: 1,
      updatedTs: Date.now(),
      checks: {
        [capabilityKey("godiddy", "cheqd", "versionTime")]: {
          ok: true,
          at: Date.now(),
          detail: "notFound (HTTP 404)",
        },
      },
    };
    const result = await resolveDid(
      CHEQD,
      {
        ...baseEnv,
        DRIVER_CHEQD: cheqd.binding,
        STATS_KV: kvWith(snapshot),
      } as Env,
      undefined,
      { versionTime: ["2026-01-01T00:00:00Z"] },
    );
    expect(result.didResolutionMetadata.provider).toBe("godiddy");
    expect(cheqd.bodies).toHaveLength(0);
    const url = String((fetch.mock.calls[0] as unknown[])[0]);
    expect(url).toBe(
      `https://godiddy.test/${encodeURIComponent(CHEQD)}?versionTime=2026-01-01T00%3A00%3A00Z`,
    );
  });

  it("refuses noCache for a method without a ThisDID driver, saying bypassing caches is not permitted (§10.2)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await resolveDid(
      "did:indy:indicio:FHWCtLxHGcf2oeFrQLRuM5",
      baseEnv,
      undefined,
      { noCache: ["true"] },
    );
    expect(result.didResolutionMetadata.error).toBe("featureNotSupported");
    expect(result.didResolutionMetadata.message).toMatch(
      /Bypassing caches \(noCache\) is not permitted for did:indy.*Resolve again without noCache\./,
    );
    expect(fetch).not.toHaveBeenCalled();
    // When another option is what no route can honour, the general message stays.
    const both = await resolveDid(
      "did:indy:indicio:FHWCtLxHGcf2oeFrQLRuM5",
      baseEnv,
      undefined,
      { noCache: ["true"], versionId: ["1"] },
    );
    expect(both.didResolutionMetadata.error).toBe("featureNotSupported");
  });

  it("serves noCache=true from ThisDID's own driver only, and ignores noCache=false", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const key = recordingDriver("key", { id: "did:key:z6MkTest" });
    const env = { ...baseEnv, DRIVER_KEY: key.binding } as Env;
    const fresh = await resolveDid("did:key:z6MkTest", env, undefined, {
      noCache: ["true"],
    });
    expect(fresh.didResolutionMetadata.chain).toBe("local");
    expect(key.bodies[0]).toMatchObject({ options: { noCache: "true" } });
    const plain = await resolveDid("did:key:z6MkTest", env, undefined, {
      noCache: ["false"],
    });
    expect(plain.didResolutionMetadata.chain).toBe("local→godiddy→archon");
    expect(key.bodies[1]).not.toHaveProperty("options");
  });
});

describe("mismatch evidence carries the request's options (step 0 guarantee G6, owner's go 2026-12-12)", () => {
  it("records a versioned request's options with its core mismatch", async () => {
    // No upstream is declared for did:webvh's versionId today; declare one for
    // this test only, confirmed in the snapshot, so the probation check runs.
    const capability: OptionCapability = {
      step: "godiddy",
      method: "webvh",
      option: "versionId",
      evidence: "test",
      contract: { did: WEBVH, value: "999" },
    };
    const capabilities = UPSTREAM_OPTION_CAPABILITIES as OptionCapability[];
    capabilities.push(capability);
    try {
      const doc = (key: string) => ({
        id: WEBVH,
        verificationMethod: [
          {
            id: `${WEBVH}#key-1`,
            type: "Multikey",
            controller: WEBVH,
            publicKeyMultibase: key,
          },
        ],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({
            didResolutionMetadata: {},
            didDocument: doc("zUpstreamKey"),
            didDocumentMetadata: {},
          }),
        ),
      );
      const snapshot: CapabilitySnapshot = {
        v: 1,
        updatedTs: Date.now(),
        checks: {
          [capabilityKey("godiddy", "webvh", "versionId")]: {
            ok: true,
            at: Date.now(),
            detail: "test",
          },
        },
      };
      const webvh = recordingDriver("webvh", doc("zDriverKey"));
      const onMismatch = vi.fn();
      const result = await resolveDid(
        WEBVH,
        {
          ...baseEnv,
          DRIVER_WEBVH: webvh.binding,
          STATS_KV: kvWith(snapshot),
        } as Env,
        { onMismatch },
        { versionId: ["2-QmVersion"] },
      );
      expect(result.didResolutionMetadata.verification).toMatchObject({
        status: "mismatch",
        provider: "godiddy",
      });
      expect(onMismatch).toHaveBeenCalledOnce();
      expect(onMismatch.mock.calls[0][0]).toMatchObject({
        did: WEBVH,
        options: { versionId: "2-QmVersion" },
      });
    } finally {
      capabilities.splice(capabilities.indexOf(capability), 1);
    }
  });
});
