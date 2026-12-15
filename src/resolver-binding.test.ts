import { describe, expect, it } from "vitest";
import app, { ResolverBinding } from "./index";
import type { Env } from "./types";

const DID = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
const URL_FOR = (path: string) => `https://thisdid.com${path}`;

/** A did:key driver binding that answers one document. */
const keyDriver = {
  fetch: async () =>
    Response.json({
      protocol: 1,
      result: {
        didResolutionMetadata: { contentType: "application/did+ld+json" },
        didDocument: { "@context": "https://www.w3.org/ns/did/v1", id: DID },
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

/** A rate limiter that refuses everyone, counting how often it was asked. */
function refusingLimiter() {
  const limiter = {
    calls: 0,
    limit: async () => {
      limiter.calls++;
      return { success: false };
    },
  };
  return limiter;
}

function setup() {
  const limiter = refusingLimiter();
  const env = {
    DRIVER_KEY: keyDriver,
    RESOLUTION_RATE_LIMITER: limiter,
    GODIDDY_RESOLVER: "https://godiddy.test",
    ARCHON_RESOLVER: "https://archon.test",
    RESOLVER_LABEL: "test",
  } as unknown as Env;
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  const binding = new (
    ResolverBinding as unknown as new (
      ctx: ExecutionContext,
      env: Env,
    ) => ResolverBinding
  )(ctx, env);
  return { env, ctx, limiter, binding };
}

const resolution = (path = `/1.0/identifiers/${encodeURIComponent(DID)}`) =>
  new Request(URL_FOR(path), {
    headers: { accept: "application/did-resolution" },
  });

describe("ResolverBinding, the service-binding entrypoint (owner, 2026-12-15)", () => {
  it("resolves without the per-client rate limit", async () => {
    const { binding, limiter } = setup();
    const response = await binding.fetch(resolution());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      didDocument: { id: string };
    };
    expect(body.didDocument.id).toBe(DID);
    expect(limiter.calls).toBe(0);
  });

  it("leaves the public route rate-limited", async () => {
    const { env, ctx, limiter } = setup();
    const response = await app.fetch(resolution(), env, ctx);
    expect(response.status).toBe(429);
    expect(limiter.calls).toBe(1);
  });

  it("serves GET /1.0/identifiers/{did} only", async () => {
    const { binding, limiter } = setup();
    for (const path of ["/mcp", "/data", "/", "/1.0/other"]) {
      const response = await binding.fetch(new Request(URL_FOR(path)));
      expect(response.status, path).toBe(404);
    }
    expect(limiter.calls).toBe(0);
  });

  it("answers a DID URL as the public route does, with INVALID_DID", async () => {
    const { binding } = setup();
    const response = await binding.fetch(
      resolution(`/1.0/identifiers/${encodeURIComponent(`${DID}#key`)}`),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      didResolutionMetadata: { error: { type: string } };
    };
    expect(body.didResolutionMetadata.error.type).toBe(
      "https://www.w3.org/ns/did#INVALID_DID",
    );
  });
});
