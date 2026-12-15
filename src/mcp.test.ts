import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMcp, MCP_STRING_OPTIONS, MCP_TOOLS } from "./mcp";
import { LOCAL_DRIVER_OPTIONS } from "./methods";
import { COMMON_OPTIONS } from "./options";
import { UPSTREAM_OPTION_CAPABILITIES } from "./resolvers/capabilities";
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
    expect((listed?.result as { tools: unknown[] }).tools).toHaveLength(5);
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
          didDocument: {
            "@context": "https://www.w3.org/ns/did/v1",
            id: "did:algo:abc",
          },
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

describe("resolve_did takes every option the HTTP binding accepts (owner's go, 2026-12-12)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const call = async (args: Record<string, unknown>, callEnv: Env) => {
    const response = await handleMcp(
      {
        jsonrpc: "2.0",
        id: 10,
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

  /** A driver binding that records the requests it receives. */
  const recordingDriver = (method: string, id: string) => {
    const bodies: Array<Record<string, unknown>> = [];
    return {
      bodies,
      binding: {
        fetch: async (_url: string, init?: RequestInit) => {
          bodies.push(JSON.parse(String(init?.body)));
          return Response.json({
            protocol: 1,
            result: {
              didResolutionMetadata: {},
              didDocument: { id },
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
  };

  it("lists every option some route can honour, so the two surfaces cannot drift", () => {
    const properties = Object.keys(
      (MCP_TOOLS[0].inputSchema as { properties: Record<string, unknown> })
        .properties,
    );
    const every = new Set([
      ...COMMON_OPTIONS,
      ...Object.values(LOCAL_DRIVER_OPTIONS).flat(),
      ...UPSTREAM_OPTION_CAPABILITIES.map((c) => c.option),
    ]);
    for (const option of every) expect(properties, option).toContain(option);
    for (const option of MCP_STRING_OPTIONS) expect(every).toContain(option);
  });

  it("hands did:iden3's state and did:webvh's versionNumber to ThisDID's drivers", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const IDEN3 =
      "did:iden3:polygon:main:wpaFHwfPYjVnimeX1gSxvxonmQ1NG66AcAPPbDWn8";
    const state =
      "8f3b7c63e9a3a0f6eb8ab3a3fb3a3a3f0d5b5b5b5b5b5b5b5b5b5b5b5b5b5b05";
    const iden3 = recordingDriver("iden3", IDEN3);
    const first = await call({ did: IDEN3, state }, {
      DRIVER_IDEN3: iden3.binding,
    } as unknown as Env);
    expect(first.isError).toBe(false);
    expect(iden3.bodies[0]).toMatchObject({ did: IDEN3, options: { state } });

    const WEBVH = `did:webvh:Qm${"U".repeat(44)}:example.com`;
    const webvh = recordingDriver("webvh", WEBVH);
    const second = await call({ did: WEBVH, versionNumber: "2" }, {
      DRIVER_WEBVH: webvh.binding,
    } as unknown as Env);
    expect(second.isError).toBe(false);
    expect(webvh.bodies[0]).toMatchObject({ options: { versionNumber: "2" } });
  });

  it("answers like the HTTP binding: an option the method lacks, and a malformed noCache", async () => {
    const KEY = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
    for (const option of [
      "state",
      "gist",
      "versionNumber",
      "versionSequence",
    ]) {
      const { isError, body } = await call({ did: KEY, [option]: "1" }, env);
      expect(isError, option).toBe(true);
      expect(body.didResolutionMetadata.error.type, option).toBe(
        "https://www.w3.org/ns/did#FEATURE_NOT_SUPPORTED",
      );
    }
    const notBoolean = await call({ did: KEY, noCache: "true" }, env);
    expect(notBoolean.isError).toBe(true);
    expect(notBoolean.body.error.type).toBe(
      "https://www.w3.org/ns/did#INVALID_OPTIONS",
    );
  });

  it("sends noCache=true to ThisDID's own driver only", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const KEY = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
    const key = recordingDriver("key", KEY);
    const { isError } = await call({ did: KEY, noCache: true }, {
      DRIVER_KEY: key.binding,
      GODIDDY_RESOLVER: "https://godiddy.test",
    } as unknown as Env);
    expect(isError).toBe(false);
    expect(key.bodies[0]).toMatchObject({ options: { noCache: "true" } });
    expect(upstream).not.toHaveBeenCalled();
  });
});
