import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dereferenceDidUrl,
  parseDereferenceArgs,
  publicOutcome,
  resolverEndpointProblem,
  THISDID_RESOLVER_LABEL,
} from "./dereference";
import { handleMcp, MCP_TOOLS } from "./mcp";
import type { Env } from "./types";

const DID = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
const KEY = `${DID}#z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK`;

/** A DID document with a key and three services, as a test driver serves it. */
function documentWith(endpoint: string) {
  return {
    "@context": "https://www.w3.org/ns/did/v1",
    id: DID,
    verificationMethod: [
      {
        id: KEY,
        type: "Ed25519VerificationKey2020",
        controller: DID,
        publicKeyMultibase: "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
      },
    ],
    authentication: [KEY],
    service: [
      { id: `${DID}#files`, type: "LinkedDomains", serviceEndpoint: endpoint },
      {
        id: `${DID}#own`,
        type: "LinkedDomains",
        serviceEndpoint: "https://thisdid.com/data/",
      },
      {
        id: `${DID}#private`,
        type: "LinkedDomains",
        serviceEndpoint: "https://127.0.0.1/files/",
      },
    ],
  };
}

/** A did:key driver binding serving `document`, recording what it was sent. */
function driver(document: Record<string, unknown>) {
  const bodies: Array<Record<string, unknown>> = [];
  return {
    bodies,
    binding: {
      fetch: async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          protocol: 1,
          result: {
            didResolutionMetadata: { contentType: "application/did+ld+json" },
            didDocument: document,
            didDocumentMetadata: {},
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

function envWith(document: Record<string, unknown>) {
  const key = driver(document);
  const env = {
    DRIVER_KEY: key.binding,
    GODIDDY_RESOLVER: "https://godiddy.test",
    ARCHON_RESOLVER: "https://archon.test",
    RESOLVER_LABEL: "test",
  } as unknown as Env;
  return { env, bodies: key.bodies };
}

afterEach(() => vi.unstubAllGlobals());

describe("the MCP tool's arguments", () => {
  it("takes a DID URL and the four settings", () => {
    expect(
      parseDereferenceArgs({
        didUrl: ` ${DID}?service=files `,
        fetch: false,
        relativeRef: false,
        promote: ["versionTime", "versionTime"],
        resolvers: {
          key: "thisdid",
          "*": "https://uniresolver.io/1.0/identifiers",
        },
      }),
    ).toEqual({
      ok: true,
      request: {
        didUrl: `${DID}?service=files`,
        fetch: false,
        relativeRef: false,
        promote: ["versionTime"],
        resolvers: {
          key: "thisdid",
          "*": "https://uniresolver.io/1.0/identifiers",
        },
      },
    });
  });

  it("refuses what it cannot use", () => {
    for (const args of [
      {},
      { didUrl: "" },
      { didUrl: 7 },
      { didUrl: "x".repeat(4097) },
      { didUrl: DID, other: 1 },
      { didUrl: DID, fetch: "false" },
      { didUrl: DID, relativeRef: 1 },
      { didUrl: DID, promote: "versionId" },
      { didUrl: DID, promote: ["version Id"] },
      { didUrl: DID, promote: Array.from({ length: 9 }, (_, i) => `p${i}`) },
      { didUrl: DID, resolvers: [] },
      { didUrl: DID, resolvers: { KEY: "thisdid" } },
      { didUrl: DID, resolvers: { key: 1 } },
      { didUrl: DID, resolvers: { key: "godiddy" } },
    ]) {
      expect(
        parseDereferenceArgs(args as Record<string, unknown>).ok,
        JSON.stringify(args).slice(0, 80),
      ).toBe(false);
    }
  });

  it("checks a chosen resolver endpoint like a fetched destination", () => {
    expect(
      resolverEndpointProblem("https://uniresolver.io/1.0/identifiers"),
    ).toBeNull();
    expect(
      resolverEndpointProblem("https://[2606:4700:4700::1111]/1.0/identifiers"),
    ).toBeNull();
    for (const [endpoint, reason] of [
      ["http://uniresolver.io/1.0/identifiers", "not an https URL"],
      ["https://user:pw@resolver.example/1.0/identifiers", "user information"],
      ["https://resolver.example/1.0/identifiers?x=1", "query or a fragment"],
      ["https://resolver.example/1.0/identifiers#x", "query or a fragment"],
      ["https://10.0.0.8/1.0/identifiers", "not a public host"],
      ["https://[::1]/1.0/identifiers", "not a public host"],
      ["https://[fd00::1]/1.0/identifiers", "not a public host"],
      ["https://resolver.localhost/1.0/identifiers", "not a public host"],
      ["https://thisdid.com/1.0/identifiers", "ThisDID itself"],
      ["https://www.thisdid.com/1.0/identifiers", "ThisDID itself"],
      ["not a url", "not a URL"],
    ]) {
      expect(resolverEndpointProblem(endpoint), endpoint).toContain(reason);
    }
  });
});

describe("dereferencing with ThisDID as the resolver", () => {
  it("resolves in-process and applies a fragment without fetching anything", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const { env, bodies } = envWith(
      documentWith("https://files.example/root/"),
    );
    const outcome = await dereferenceDidUrl(env, { didUrl: KEY });
    expect(outcome).toMatchObject({
      status: "dereferenced",
      strategy: "return-did-document",
      content: { id: KEY, type: "Ed25519VerificationKey2020" },
      fragment: {
        value: "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
        applied: true,
      },
      fallback: false,
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ did: DID });
    expect(network).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome.trace)).toContain(THISDID_RESOLVER_LABEL);
  });

  it("fetches the service resource with relativeRef, under the fetch policy", async () => {
    const network = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://files.example/root/a.json");
      expect(init).toMatchObject({ method: "GET", redirect: "manual" });
      return Response.json({ hello: "world" });
    });
    vi.stubGlobal("fetch", network);
    const { env } = envWith(documentWith("https://files.example/root/"));
    const outcome = await dereferenceDidUrl(env, {
      didUrl: `${DID}?service=files&relativeRef=a.json`,
    });
    expect(outcome).toMatchObject({
      status: "dereferenced",
      content: { hello: "world" },
      resourceUrl: "https://files.example/root/a.json",
      integrity: "not-performed",
      errors: [],
    });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("stops before the request with fetch: false", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const { env } = envWith(documentWith("https://files.example/root/"));
    const outcome = await dereferenceDidUrl(env, {
      didUrl: `${DID}?service=files`,
      fetch: false,
    });
    expect(outcome).toMatchObject({
      status: "not-fetched",
      resourceUrls: ["https://files.example/root/"],
    });
    expect(network).not.toHaveBeenCalled();
    expect(publicOutcome(outcome)).toMatchObject({
      note: expect.stringContaining("no request was made"),
    });
  });

  it("never requests ThisDID's own host or a non-public address", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const { env } = envWith(documentWith("https://files.example/root/"));
    for (const [service, reason] of [
      ["own", "ThisDID's own host"],
      ["private", "non-public address 127.0.0.1"],
    ]) {
      const outcome = await dereferenceDidUrl(env, {
        didUrl: `${DID}?service=${service}`,
      });
      expect(outcome.status, service).toBe("failed");
      if (outcome.status !== "failed") continue;
      expect(outcome.error.name).toBe(
        "DEREFERENCING_ERROR_NO_SERVICE_ENDPOINTS_SUCCEED",
      );
      expect(outcome.error.detail).toContain(reason);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("promotes versionId and versionTime by default, into ThisDID's option checks", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { env, bodies } = envWith(
      documentWith("https://files.example/root/"),
    );
    const promoted = await dereferenceDidUrl(env, {
      didUrl: `${DID}?versionId=1`,
    });
    // did:key has no versions: the binding's own answer, FEATURE_NOT_SUPPORTED.
    expect(promoted).toMatchObject({
      status: "failed",
      promoted: ["versionId"],
      error: {
        name: "DEREFERENCING_ERROR_RESOLUTION_ERROR",
        cause: { type: "https://www.w3.org/ns/did#FEATURE_NOT_SUPPORTED" },
      },
    });
    expect(bodies).toHaveLength(0);

    const notPromoted = await dereferenceDidUrl(env, {
      didUrl: `${DID}?versionId=1`,
      promote: [],
    });
    expect(notPromoted).toMatchObject({
      status: "dereferenced",
      promoted: [],
      content: { id: DID },
    });
    expect(notPromoted.warnings.join(" ")).toContain("was not promoted");
  });

  it("returns bytes as their size only in the tool's output", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([1, 2, 3, 4]), {
            headers: { "content-type": "application/octet-stream" },
          }),
      ),
    );
    const { env } = envWith(documentWith("https://files.example/root/"));
    const outcome = await dereferenceDidUrl(env, {
      didUrl: `${DID}?service=files`,
    });
    expect(publicOutcome(outcome)).toMatchObject({
      status: "dereferenced",
      content: { binary: true, byteLength: 4 },
      contentType: "application/octet-stream",
    });
  });
});

describe("dereferencing with a resolver the caller chose", () => {
  it("asks the endpoint over the HTTP binding, without following redirects", async () => {
    const network = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(
        `https://resolver.example/1.0/identifiers/${encodeURIComponent(DID)}`,
      );
      expect(init?.redirect).toBe("manual");
      return Response.json(
        {
          didResolutionMetadata: { contentType: "application/did+json" },
          didDocument: { id: DID, alsoKnownAs: ["https://example.com/"] },
          didDocumentMetadata: {},
        },
        { headers: { "content-type": "application/did-resolution" } },
      );
    });
    vi.stubGlobal("fetch", network);
    const { env, bodies } = envWith(
      documentWith("https://files.example/root/"),
    );
    const outcome = await dereferenceDidUrl(env, {
      didUrl: DID,
      resolvers: { key: "https://resolver.example/1.0/identifiers" },
    });
    expect(outcome).toMatchObject({
      status: "dereferenced",
      content: { id: DID, alsoKnownAs: ["https://example.com/"] },
    });
    expect(bodies).toHaveLength(0);
  });

  it("treats a redirect as an unavailable resolver", async () => {
    const network = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://10.0.0.8/1.0/identifiers/x" },
        }),
    );
    vi.stubGlobal("fetch", network);
    const { env } = envWith(documentWith("https://files.example/root/"));
    const outcome = await dereferenceDidUrl(env, {
      didUrl: DID,
      resolvers: { "*": "https://resolver.example/1.0/identifiers" },
    });
    expect(outcome).toMatchObject({
      status: "failed",
      error: { name: "DEREFERENCING_ERROR_RESOLUTION_ERROR" },
    });
    expect(network).toHaveBeenCalledTimes(1);
  });
});

describe("dereference_did_url over MCP", () => {
  const call = async (
    args: Record<string, unknown>,
    env: Env,
    mayFetch?: () => Promise<boolean>,
  ) => {
    const response = await handleMcp(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "dereference_did_url", arguments: args },
      },
      env,
      mayFetch ? { mayFetch } : {},
    );
    const result = response?.result as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    return {
      isError: result.isError,
      body: JSON.parse(result.content[0].text),
    };
  };

  it("is listed with its arguments", () => {
    const tool = MCP_TOOLS.find((t) => t.name === "dereference_did_url");
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual([
      "didUrl",
      "fetch",
      "resolvers",
      "promote",
      "relativeRef",
    ]);
  });

  it("answers INVALID_OPTIONS for arguments it cannot use", async () => {
    const { isError, body } = await call(
      { didUrl: DID, fetch: "no" },
      {} as Env,
    );
    expect(isError).toBe(true);
    expect(body.error.type).toBe("https://www.w3.org/ns/did#INVALID_OPTIONS");
  });

  it("asks the dereference limiter only when it would fetch", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { env } = envWith(documentWith("https://files.example/root/"));
    const refuse = vi.fn(async () => false);
    const limited = await call({ didUrl: `${DID}?service=files` }, env, refuse);
    expect(limited.isError).toBe(true);
    expect(limited.body.error.type).toContain("RATE_LIMIT_EXCEEDED");
    const unfetched = await call(
      { didUrl: `${DID}?service=files`, fetch: false },
      env,
      refuse,
    );
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(unfetched).toMatchObject({
      isError: false,
      body: {
        status: "not-fetched",
        resourceUrls: ["https://files.example/root/"],
      },
    });
  });

  it("returns a failure as an error result with the spec's error name", async () => {
    const { isError, body } = await call(
      { didUrl: "not a DID URL" },
      {} as Env,
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({
      status: "failed",
      error: { name: "INVALID_DID_URL" },
    });
  });
});
