import { describe, expect, it, vi } from "vitest";
import { runContractChecks } from "./contracts";
import {
  CAPABILITIES_KEY,
  capabilityKey,
  upstreamHonours,
  type CapabilitySnapshot,
} from "../../src/resolvers/capabilities";

const NOW = Date.UTC(2026, 11, 12, 4);

function fakeKv(initial?: CapabilitySnapshot) {
  const store = new Map<string, string>();
  if (initial) store.set(CAPABILITIES_KEY, JSON.stringify(initial));
  return {
    store,
    kv: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      put: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
    } as unknown as KVNamespace,
  };
}

const env = (kv: KVNamespace) => ({
  STATS_KV: kv,
  GODIDDY_RESOLVER: "https://godiddy.test/identifiers",
  GODIDDY_API_KEY: "test-key",
});

const KEY_ID = capabilityKey("godiddy", "cheqd", "versionId");
const KEY_TIME = capabilityKey("godiddy", "cheqd", "versionTime");

describe("runContractChecks (G7)", () => {
  it("confirms a capability when the impossible version is notFound", async () => {
    const { kv, store } = fakeKv();
    const doFetch = vi.fn(async () =>
      Response.json(
        {
          didResolutionMetadata: { error: { type: "NOT_FOUND" } },
          didDocument: null,
          didDocumentMetadata: {},
        },
        { status: 404 },
      ),
    );
    const snap = await runContractChecks(env(kv), NOW, doFetch);
    expect(snap?.checks[KEY_ID]).toMatchObject({ ok: true, at: NOW });
    expect(snap?.checks[KEY_TIME]).toMatchObject({ ok: true, at: NOW });
    expect(JSON.parse(store.get(CAPABILITIES_KEY)!)).toEqual(snap);
    const [url, init] = doFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("?versionId=999999");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer test-key",
    );
    expect(
      upstreamHonours("godiddy", "cheqd", ["versionId"], snap, NOW + 1000),
    ).toBe(true);
  });

  it("withdraws a capability when the upstream answers with a document", async () => {
    const previous: CapabilitySnapshot = {
      v: 1,
      updatedTs: NOW - 86_400_000,
      checks: { [KEY_ID]: { ok: true, at: NOW - 86_400_000, detail: "x" } },
    };
    const { kv } = fakeKv(previous);
    const doFetch = vi.fn(async () =>
      Response.json({
        didResolutionMetadata: {},
        didDocument: {
          id: "did:cheqd:mainnet:8c5ed308-8695-41fe-9750-4c5b2a714cff",
        },
        didDocumentMetadata: {},
      }),
    );
    const snap = await runContractChecks(env(kv), NOW, doFetch);
    expect(snap?.checks[KEY_ID]?.ok).toBe(false);
    expect(upstreamHonours("godiddy", "cheqd", ["versionId"], snap, NOW)).toBe(
      false,
    );
  });

  it("keeps the previous result when the answer proves nothing", async () => {
    const previous: CapabilitySnapshot = {
      v: 1,
      updatedTs: NOW - 86_400_000,
      checks: { [KEY_ID]: { ok: true, at: NOW - 86_400_000, detail: "x" } },
    };
    const { kv } = fakeKv(previous);
    const doFetch = vi.fn(
      async () => new Response("slow down", { status: 429 }),
    );
    const snap = await runContractChecks(env(kv), NOW, doFetch);
    expect(snap?.checks[KEY_ID]).toEqual(previous.checks[KEY_ID]);
    // Never confirmed before and inconclusive now: not usable (fail-closed).
    expect(snap?.checks[KEY_TIME]).toBeUndefined();
  });

  it("treats a network failure as inconclusive", async () => {
    const { kv } = fakeKv();
    const doFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const snap = await runContractChecks(env(kv), NOW, doFetch);
    expect(snap?.checks).toEqual({});
  });
});
