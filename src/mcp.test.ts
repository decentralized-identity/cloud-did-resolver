import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMcp } from "./mcp";
import type { Env } from "./types";

const env = {} as Env;

describe("MCP endpoint handler", () => {
  it("negotiates and advertises tools", async () => {
    const initialized = await handleMcp(
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      env,
    );
    expect(
      (initialized?.result as { serverInfo: { name: string } }).serverInfo.name,
    ).toBe("ThisDID");
    const listed = await handleMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      env,
    );
    expect((listed?.result as { tools: unknown[] }).tools).toHaveLength(4);
  });

  it("implements method and routing tools", async () => {
    const response = await handleMcp(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "describe_routing", arguments: { method: "did:algo" } },
      },
      env,
    );
    const text = (response?.result as { content: Array<{ text: string }> })
      .content[0].text;
    // did:algo has GoPlausible's resolver as its only route (owner, 2026-12-12).
    expect(JSON.parse(text).chain).toEqual(["goplausible"]);
  });

  it("does not respond to JSON-RPC notifications", async () => {
    expect(await handleMcp({ jsonrpc: "2.0", method: "ping" }, env)).toBeNull();
  });

  it("rejects null, arrays, and invalid parameter shapes without throwing", async () => {
    for (const request of [
      null,
      [],
      { jsonrpc: "2.0", id: 1, method: "ping", params: [] },
    ]) {
      const response = await handleMcp(request, env);
      expect(response?.error).toMatchObject({ code: -32600 });
    }
  });
});

describe("resolve_did (Phase 1: D15, D16, D18, D20)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const call = async (args: Record<string, unknown>, callEnv = env) => {
    const response = await handleMcp(
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "resolve_did", arguments: args },
      },
      callEnv,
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

  it("answers a DID URL with an INVALID_DID error object", async () => {
    const { isError, body } = await call({ did: "did:web:example.com#key-1" });
    expect(isError).toBe(true);
    expect(body.didResolutionMetadata.error).toMatchObject({
      type: "https://www.w3.org/ns/did#INVALID_DID",
      title: "Invalid DID",
    });
  });

  it("checks versionId and versionTime like the HTTP binding", async () => {
    const both = await call({
      did: "did:webvh:QmTestScid1234:example.com",
      versionId: "1-QmA",
      versionTime: "2026-01-01T00:00:00Z",
    });
    expect(both.body.didResolutionMetadata.error.type).toBe(
      "https://www.w3.org/ns/did#INVALID_OPTIONS",
    );
    const unsupported = await call({
      did: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
      versionId: "1",
    });
    expect(unsupported.body.didResolutionMetadata.error.type).toBe(
      "https://www.w3.org/ns/did#FEATURE_NOT_SUPPORTED",
    );
    const wrongType = await call({ did: "did:key:z6Mk", versionId: 1 });
    expect(wrongType.isError).toBe(true);
  });

  it("refuses an accept value it cannot serve", async () => {
    const { isError, body } = await call({
      did: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
      accept: "application/did",
    });
    expect(isError).toBe(true);
    expect(body.error.type).toBe(
      "https://www.w3.org/ns/did#REPRESENTATION_NOT_SUPPORTED",
    );
  });

  it("answers REPRESENTATION_NOT_SUPPORTED when the document is in another representation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: {},
          didDocument: { id: "did:algo:abc" },
          didDocumentMetadata: {},
        }),
      ),
    );
    const { isError, body } = await call(
      { did: "did:algo:abc", accept: "application/did+json" },
      { GOPLAUSIBLE_RESOLVER: "https://goplausible.test" } as Env,
    );
    expect(isError).toBe(true);
    expect(body.didResolutionMetadata.error.type).toBe(
      "https://www.w3.org/ns/did#REPRESENTATION_NOT_SUPPORTED",
    );
    expect(body.didDocument).toBeNull();
  });
});
