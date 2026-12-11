/**
 * How the orchestrator answers when no step serves a document — Phase 1,
 * decisions D15 (DID URLs), D17 (notFound only when a step said so) and D19
 * (deactivation), per DID Resolution CRD 2026-11-30 §4 and §4.4.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDid } from "./resolve";
import { resetHealthCache } from "./routing/health";
import type { Env } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  resetHealthCache();
});

const env = {
  GODIDDY_RESOLVER: "https://godiddy.test",
  ARCHON_RESOLVER: "https://archon.test",
  ARCHON_CID_RESOLVER: "https://gatekeeper.test/api/v1/did",
  GOPLAUSIBLE_RESOLVER: "https://goplausible.test",
  RESOLVER_LABEL: "test",
} as Env;

const DID = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";

/** A driver binding answering one fixed result, recording what it was sent. */
function driver(result: {
  didResolutionMetadata?: Record<string, unknown>;
  didDocument?: Record<string, unknown> | null;
  didDocumentMetadata?: Record<string, unknown>;
}) {
  const bodies: Record<string, unknown>[] = [];
  return {
    bodies,
    binding: {
      fetch: async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          protocol: 1,
          result: {
            didResolutionMetadata: result.didResolutionMetadata ?? {},
            didDocument: result.didDocument ?? null,
            didDocumentMetadata: result.didDocumentMetadata ?? {},
          },
          driver: {
            method: "key",
            packageName: "test",
            packageVersion: "0",
            durationMs: 1,
          },
        });
      },
    },
  };
}

// A factory per reply: a cloned Response's body is a tee, and cancelling one
// branch of a tee waits for the other, which would hang the 429 path.
type Reply = (() => Response) | "network";

/** Upstream replies by host; every request is recorded. */
function upstreams(replies: { godiddy?: Reply; archon?: Reply }) {
  const urls: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const reply = url.startsWith("https://godiddy.test")
      ? replies.godiddy
      : replies.archon;
    if (!reply || reply === "network") throw new TypeError("network down");
    return reply();
  });
  vi.stubGlobal("fetch", fetch);
  return urls;
}

const upstreamError = (code: string, status: number) => () =>
  Response.json(
    {
      didResolutionMetadata: { error: code },
      didDocument: null,
      didDocumentMetadata: {},
    },
    { status },
  );

describe("D15: resolution takes a DID, never a DID URL", () => {
  it.each([`${DID}#key-1`, `${DID}/path`, `${DID}?versionId=1`])(
    "answers invalidDid for %s and asks nobody",
    async (url) => {
      const urls = upstreams({});
      const key = driver({ didDocument: { id: DID } });
      const result = await resolveDid(url, {
        ...env,
        DRIVER_KEY: key.binding,
      } as Env);
      expect(result.didResolutionMetadata.error).toBe("invalidDid");
      expect(result.didResolutionMetadata.message).toMatch(
        /DID URL, not a DID/,
      );
      expect(result.didDocument).toBeNull();
      expect(result.didDocumentMetadata).toEqual({});
      expect(key.bodies).toHaveLength(0);
      expect(urls).toHaveLength(0);
    },
  );
});

describe("D17: notFound only when a step said so", () => {
  it("answers providersUnavailable when every step failed in transport", async () => {
    upstreams({
      godiddy: upstreamError("INTERNAL_ERROR", 500),
      archon: "network",
    });
    const key = driver({ didResolutionMetadata: { error: "internalError" } });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
    expect(result.didResolutionMetadata.message).toBe(
      "No route could answer: local (internalError), godiddy (internalError), archon (networkError).",
    );
    expect(result.didResolutionMetadata.attempted).toEqual([
      "local",
      "godiddy",
      "archon",
    ]);
    expect(result.didDocumentMetadata).toEqual({});
  });

  it("serves notFound from the step that said so, even when others failed in transport", async () => {
    upstreams({ godiddy: "network", archon: "network" });
    const key = driver({ didResolutionMetadata: { error: "notFound" } });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });

  it("takes notFound from a later step when ThisDID's driver failed in transport", async () => {
    upstreams({ godiddy: upstreamError("notFound", 404), archon: "network" });
    const key = driver({ didResolutionMetadata: { error: "internalError" } });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });

  it("treats a driver code that is not registered as no answer", async () => {
    upstreams({ godiddy: "network", archon: "network" });
    const key = driver({
      didResolutionMetadata: { error: "internalServerError" },
    });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
    expect(result.didResolutionMetadata.attempts?.[0]).toMatchObject({
      step: "local",
      error: "internalError",
    });
  });

  it("treats a driver reply with neither a document nor an error as no answer", async () => {
    upstreams({ godiddy: "network", archon: "network" });
    const key = driver({});
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
  });

  it("prefers a verdict about the document over notFound", async () => {
    upstreams({
      godiddy: upstreamError("INVALID_DID_DOCUMENT", 500),
      archon: "network",
    });
    const key = driver({ didResolutionMetadata: { error: "notFound" } });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("invalidDidDocument");
  });

  it("answers methodNotSupported only when no step could serve the method", async () => {
    upstreams({
      godiddy: upstreamError("METHOD_NOT_SUPPORTED", 501),
      archon: upstreamError("methodNotSupported", 501),
    });
    const key = driver({
      didResolutionMetadata: { error: "methodNotSupported" },
    });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("methodNotSupported");
  });

  it("answers providersUnavailable when some steps lack the method and the rest failed", async () => {
    upstreams({
      godiddy: upstreamError("METHOD_NOT_SUPPORTED", 501),
      archon: "network",
    });
    const key = driver({ didResolutionMetadata: { error: "internalError" } });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
  });

  it("answers rateLimited when every step that could answer was throttled", async () => {
    upstreams({
      godiddy: () => new Response("slow down", { status: 429 }),
      archon: upstreamError("METHOD_NOT_SUPPORTED", 501),
    });
    const result = await resolveDid(DID, env);
    // No driver binding: the local step is notConfigured, which is no answer
    // but not throttling either.
    expect(result.didResolutionMetadata.error).toBe("providersUnavailable");
    upstreams({
      godiddy: () => new Response("slow down", { status: 429 }),
      archon: () => new Response("slow down", { status: 429 }),
    });
    const key = driver({
      didResolutionMetadata: { error: "methodNotSupported" },
    });
    const throttled = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(throttled.didResolutionMetadata.error).toBe("rateLimited");
  });

  it("keeps document metadata empty on failure (DID Resolution §4)", async () => {
    upstreams({ godiddy: "network", archon: "network" });
    const key = driver({
      didResolutionMetadata: { error: "notFound" },
      didDocumentMetadata: { updated: "2026-01-01T00:00:00Z" },
    });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didDocumentMetadata).toEqual({});
  });
});

describe("D19: a deactivated DID", () => {
  it("is an answer with a null document, however the driver says it", async () => {
    const urls = upstreams({});
    const key = driver({
      didResolutionMetadata: {
        error: "deactivated",
        contentType: "application/did+ld+json",
      },
      didDocument: { id: DID },
      didDocumentMetadata: { versionId: "3" },
    });
    const result = await resolveDid(DID, {
      ...env,
      DRIVER_KEY: key.binding,
    } as Env);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didResolutionMetadata.contentType).toBeUndefined();
    expect(result.didResolutionMetadata.provider).toBe("ThisDID");
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata).toEqual({
      versionId: "3",
      deactivated: true,
    });
    expect(urls).toHaveLength(0);
  });
});

describe("D18: the accept option", () => {
  it("goes to ThisDID's driver only, and never narrows the chain", async () => {
    const urls = upstreams({
      godiddy: () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: { id: DID },
          didDocumentMetadata: {},
        }),
    });
    const key = driver({ didResolutionMetadata: { error: "internalError" } });
    const result = await resolveDid(
      DID,
      { ...env, DRIVER_KEY: key.binding } as Env,
      undefined,
      {},
      "application/did+json",
    );
    expect(key.bodies[0]).toMatchObject({
      options: { accept: "application/did+json" },
    });
    expect(result.didResolutionMetadata.chain).toBe("local→godiddy→archon");
    expect(result.didResolutionMetadata.provider).toBe("godiddy");
    expect(urls[0]).toBe(`https://godiddy.test/${encodeURIComponent(DID)}`);
  });
});
