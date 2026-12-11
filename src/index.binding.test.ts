/**
 * The HTTP(S) binding's responses — Phase 1, decisions D16 (error objects),
 * D18 (content negotiation) and D19 (deactivation), per DID Resolution CRD
 * 2026-11-30 §9.1. Resolution is replaced by a chosen answer per request.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./types";

const answer = vi.fn();
vi.mock("./resolve", () => ({
  resolveDid: (...args: unknown[]) => answer(...args),
}));

const { default: app } = await import("./index");

afterEach(() => answer.mockReset());

const DID = "did:webvh:QmTestScid1234:example.com";
const PATH = `/1.0/identifiers/${encodeURIComponent(DID)}`;

const success = (contentType?: string) => ({
  didResolutionMetadata: {
    provider: "ThisDID",
    route: "local",
    ...(contentType ? { contentType } : {}),
  },
  didDocument: { id: DID },
  didDocumentMetadata: { versionId: "1" },
});
const failure = (error: string, message?: string) => ({
  didResolutionMetadata: { error, ...(message ? { message } : {}) },
  didDocument: null,
  didDocumentMetadata: {},
});
const deactivated = {
  didResolutionMetadata: { provider: "ThisDID", route: "local" },
  didDocument: null,
  didDocumentMetadata: { deactivated: true },
};

async function request(
  path: string,
  accept: string | undefined,
  result: unknown,
) {
  if (result instanceof Error) answer.mockRejectedValueOnce(result);
  else answer.mockResolvedValueOnce(result);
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
    ASSETS: { fetch: async () => new Response("<!doctype html>spa") },
    DB: db,
  } as unknown as Env;
  const res = await app.request(
    path,
    accept === undefined ? {} : { headers: { accept } },
    env,
    {
      waitUntil: (p: Promise<unknown>) => void pending.push(p),
      passThroughOnException: () => {},
      props: {},
    },
  );
  await Promise.all(pending);
  return { res, inserts };
}

describe("D18: the whole result", () => {
  it.each([
    [undefined, "application/did-resolution"],
    ["application/did-resolution", "application/did-resolution"],
    ["*/*", "application/did-resolution"],
    [
      'application/ld+json;profile="https://w3id.org/did-resolution"',
      'application/ld+json;profile="https://w3id.org/did-resolution"',
    ],
    [
      "application/json",
      'application/ld+json;profile="https://w3id.org/did-resolution"',
    ],
  ])("Accept %j → 200, Content-Type %s", async (accept, contentType) => {
    const { res } = await request(PATH, accept, success());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(contentType);
    expect(res.headers.get("vary")).toBe("Accept");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.didDocument).toEqual({ id: DID });
    expect(body.didDocumentMetadata).toEqual({ versionId: "1" });
    // No representation was asked for: nothing is handed to the drivers.
    expect(answer.mock.calls[0][4]).toBeUndefined();
  });
});

describe("D18: the bare document (the accept option)", () => {
  it("serves the document with the result's contentType", async () => {
    const { res } = await request(
      PATH,
      "application/did+ld+json",
      success("application/did+ld+json"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/did+ld+json");
    expect(await res.json()).toEqual({ id: DID });
    expect(answer.mock.calls[0][4]).toBe("application/did+ld+json");
  });

  it("serves application/did+json when the driver produced it", async () => {
    const { res } = await request(
      PATH,
      "application/did+json",
      success("application/did+json"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/did+json");
    expect(answer.mock.calls[0][4]).toBe("application/did+json");
  });

  it("answers 406 when the document came back in another representation", async () => {
    const { res, inserts } = await request(
      PATH,
      "application/did+json",
      success("application/did+ld+json"),
    );
    expect(res.status).toBe(406);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toMatchObject({
      type: "https://www.w3.org/ns/did#REPRESENTATION_NOT_SUPPORTED",
      status: 406,
    });
    // The resolution itself succeeded, and is recorded as such.
    expect(inserts).toHaveLength(1);
  });

  it("answers 406 for application/did before resolving, recording nothing", async () => {
    const { res, inserts } = await request(PATH, "application/did", success());
    expect(res.status).toBe(406);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(answer).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });

  it("sends an error as application/problem+json (gap G21)", async () => {
    const { res } = await request(
      PATH,
      "application/did+ld+json",
      failure("notFound", "no such DID"),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({
      type: "https://www.w3.org/ns/did#NOT_FOUND",
      title: "DID not found",
      detail: "no such DID",
      status: 404,
    });
  });
});

describe("D16: error objects and statuses", () => {
  it.each([
    ["notFound", 404, "https://www.w3.org/ns/did#NOT_FOUND"],
    [
      "invalidDidDocument",
      500,
      "https://www.w3.org/ns/did#INVALID_DID_DOCUMENT",
    ],
    [
      "providersUnavailable",
      503,
      "https://thisdid.com/errors#PROVIDERS_UNAVAILABLE",
    ],
    ["rateLimited", 503, "https://thisdid.com/errors#PROVIDERS_RATE_LIMITED"],
  ])("%s → %i with type %s", async (code, status, type) => {
    const { res } = await request(PATH, undefined, failure(code));
    expect(res.status).toBe(status);
    const body = (await res.json()) as {
      didResolutionMetadata: { error: { type: string } };
      didDocument: unknown;
      didDocumentMetadata: unknown;
    };
    expect(body.didResolutionMetadata.error.type).toBe(type);
    expect(body.didDocument).toBeNull();
    expect(body.didDocumentMetadata).toEqual({});
  });

  it("answers INTERNAL_ERROR when resolution itself throws", async () => {
    const { res } = await request(PATH, undefined, new Error("boom"));
    expect(res.status).toBe(500);
    const body = (await res.json()) as {
      didResolutionMetadata: { error: { type: string } };
    };
    expect(body.didResolutionMetadata.error.type).toBe(
      "https://www.w3.org/ns/did#INTERNAL_ERROR",
    );
  });
});

describe("D19: a deactivated DID", () => {
  it("is 410 with the whole result", async () => {
    const { res, inserts } = await request(PATH, undefined, deactivated);
    expect(res.status).toBe(410);
    expect(res.headers.get("content-type")).toBe("application/did-resolution");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.didDocument).toBeNull();
    expect(body.didDocumentMetadata).toEqual({ deactivated: true });
    // A correct answer: recorded as a success.
    expect(inserts).toHaveLength(1);
  });

  it("is 410 with the whole result when a bare document was asked for (gap G30)", async () => {
    const { res } = await request(PATH, "application/did+json", deactivated);
    expect(res.status).toBe(410);
    expect(res.headers.get("content-type")).toBe("application/did-resolution");
    expect(
      ((await res.json()) as { didDocumentMetadata: unknown })
        .didDocumentMetadata,
    ).toEqual({ deactivated: true });
  });
});

describe("the /did:… deep link", () => {
  it("serves the SPA to a browser and the binding to a client that names a type", async () => {
    const browser = await request(
      `/${DID}`,
      "text/html,application/xhtml+xml,*/*;q=0.8",
      success(),
    );
    expect(await browser.res.text()).toContain("spa");
    expect(answer).not.toHaveBeenCalled();
    const client = await request(
      `/${DID}`,
      "application/did-resolution",
      success(),
    );
    expect(client.res.headers.get("content-type")).toBe(
      "application/did-resolution",
    );
  });
});

describe("/errors", () => {
  it("defines every ThisDID error type at its anchor", async () => {
    const res = await app.request("/errors", {}, {
      RESOLVER_LABEL: "test",
    } as unknown as Env);
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const id of [
      "RATE_LIMIT_EXCEEDED",
      "PROVIDERS_RATE_LIMITED",
      "PROVIDERS_UNAVAILABLE",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("https://www.w3.org/ns/did#INTERNAL_ERROR");
  });
});
