import { describe, expect, it, vi } from "vitest";
import type { Env } from "./types";

// Resolution is replaced by an answer chosen per request: this file checks
// what the HTTP routes do with resolution options and their errors (D20).
const answer = vi.fn();
vi.mock("./resolve", () => ({
  resolveDid: (...args: unknown[]) => answer(...args),
}));

const { default: app } = await import("./index");

async function request(path: string, error: string | null) {
  answer.mockResolvedValueOnce(
    error
      ? {
          didResolutionMetadata: { error, message: "test" },
          didDocument: null,
          didDocumentMetadata: {},
        }
      : {
          didResolutionMetadata: { provider: "ThisDID", route: "local" },
          didDocument: { id: "did:webvh:QmTestScid1234:example.com" },
          didDocumentMetadata: {},
        },
  );
  const inserts: unknown[] = [];
  const pending: Promise<unknown>[] = [];
  const db = {
    prepare: (sql: string) => {
      const stmt = {
        bind: (...args: unknown[]) => {
          if (sql.includes("INSERT INTO resolutions")) inserts.push(args);
          return stmt;
        },
        run: async () => ({}),
        all: async () => ({ results: [] }),
      };
      return stmt;
    },
  };
  const env = {
    RESOLVER_LABEL: "test",
    ASSETS: { fetch: async () => new Response("asset") },
    DB: db,
  } as unknown as Env;
  const res = await app.request(path, {}, env, {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => {},
    props: {},
  });
  await Promise.all(pending);
  return { res, inserts };
}

const DID = "did:webvh:QmTestScid1234:example.com";

describe("HTTP binding: resolution options (D20)", () => {
  it("hands the query's options to the resolver, repeated values included", async () => {
    await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}?versionId=1-QmA&versionId=2-QmB`,
      null,
    );
    const query = answer.mock.calls.at(-1)?.[3];
    expect(query).toEqual({ versionId: ["1-QmA", "2-QmB"] });
  });

  it("maps invalidOptions to 400 and featureNotSupported to 501", async () => {
    const invalid = await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}?versionTime=nope`,
      "invalidOptions",
    );
    expect(invalid.res.status).toBe(400);
    const unsupported = await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}?foo=1`,
      "featureNotSupported",
    );
    expect(unsupported.res.status).toBe(501);
  });

  it("never records an option error as a failed resolution (it would lower the method's score)", async () => {
    const invalid = await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}?versionTime=nope`,
      "invalidOptions",
    );
    expect(invalid.inserts).toHaveLength(0);
    const unsupported = await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}?foo=1`,
      "featureNotSupported",
    );
    expect(unsupported.inserts).toHaveLength(0);
    const ok = await request(
      `/1.0/identifiers/${encodeURIComponent(DID)}`,
      null,
    );
    expect(ok.inserts).toHaveLength(1);
  });
});
