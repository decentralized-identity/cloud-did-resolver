import { describe, expect, it } from "vitest";
import {
  COMMAND,
  USAGE,
  main,
  optionsFromEnv,
  parseArgs,
  type CliIo,
} from "../cli.js";
import { getResolver } from "../resolver.js";

function capture(): { out: string[]; err: string[]; io: CliIo } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text) => {
        out.push(text);
      },
      stderr: (text) => {
        err.push(text);
      },
    },
  };
}

const ENV = {};

// Every case here is offline: malformed and foreign identifiers are rejected
// by did-resolver before the driver would touch the network.
describe(COMMAND, () => {
  it("prints usage and exits 0 on --help", async () => {
    const c = capture();
    expect(await main(["--help"], ENV, c.io)).toBe(0);
    expect(c.out.join("")).toBe(USAGE);
    expect(c.err).toEqual([]);
  });

  it("exits 2 with usage on stderr when no DID is given", async () => {
    const c = capture();
    expect(await main([], ENV, c.io)).toBe(2);
    expect(c.err.join("")).toContain("missing <did>");
    expect(c.err.join("")).toContain("Usage:");
    expect(c.out).toEqual([]);
  });

  it("rejects unknown options, stray arguments and valueless flags", () => {
    expect(parseArgs(["did:iden3:x", "--nope"]).error).toBe(
      "unknown option --nope",
    );
    expect(parseArgs(["did:iden3:x", "extra"]).error).toBe(
      "unexpected argument extra",
    );
    expect(parseArgs(["did:iden3:x", "--version-id"]).error).toBe(
      "--version-id requires a value",
    );
    expect(
      parseArgs(["did:iden3:x", "--version-time", "--compact"]).error,
    ).toBe("--version-time requires a value");
    expect(parseArgs(["did:iden3:x", "--state"]).error).toBe(
      "--state requires a value",
    );
    expect(parseArgs(["did:iden3:x", "--gist"]).error).toBe(
      "--gist requires a value",
    );
  });

  it("passes resolution options and --compact through", () => {
    const parsed = parseArgs([
      "--version-id",
      "3",
      "did:iden3:x",
      "--version-time",
      "2026-01-01T00:00:00Z",
      "--compact",
    ]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.did).toBe("did:iden3:x");
    expect(parsed.compact).toBe(true);
    expect(parsed.resolutionOptions).toEqual({
      versionId: "3",
      versionTime: "2026-01-01T00:00:00Z",
    });
  });

  it("passes --state through as the state option", () => {
    const state =
      "7a1a45d22b686cf1bd2f9fbecbed38b725a555e6d8ad68d3780feda9124b1a13";
    const parsed = parseArgs(["did:iden3:x", "--state", state]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.resolutionOptions).toEqual({ state });
  });

  it("passes --gist through as the gist option", () => {
    const gist =
      "13b5adc020c2f2e14f6b206bb8d03f7bb86069651c809ea4d1cab365e22c7d01";
    const parsed = parseArgs(["did:iden3:x", "--gist", gist]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.resolutionOptions).toEqual({ gist });
  });

  it("reports a malformed DID as invalidDid JSON with exit 1", async () => {
    const c = capture();
    expect(await main(["did:iden3:"], ENV, c.io)).toBe(1);
    const result = JSON.parse(c.out.join(""));
    expect(result.didResolutionMetadata.error).toBe("invalidDid");
    expect(result.didDocument).toBeNull();
  });

  it("reports a foreign method as unsupportedDidMethod with exit 1", async () => {
    const c = capture();
    expect(await main(["did:example:123", "--compact"], ENV, c.io)).toBe(1);
    expect(c.out.join("")).not.toContain("\n  ");
    expect(JSON.parse(c.out.join("")).didResolutionMetadata.error).toBe(
      "unsupportedDidMethod",
    );
  });

  it("maps the documented environment variables onto resolver options", () => {
    expect(optionsFromEnv({})).toEqual({});
    expect(
      optionsFromEnv({
        // a trailing slash must not change the endpoint
        IDEN3_RPC_POLYGON_MAIN_BASE_URL:
          "https://polygon-mainnet.g.alchemy.com/v2/",
        ALCHEMY_API_KEY: "key",
        // the POLYGONID_* names are aliases of the IDEN3_* ones
        POLYGONID_RPC_POLYGON_AMOY_BASE_URL:
          "https://polygon-amoy.g.alchemy.com/v2",
        IDEN3_TIMEOUT_MS: "7000",
      }),
    ).toEqual({
      networks: {
        "polygon:main": {
          // the key travels as a header, never in the URL
          rpcUrl: "https://polygon-mainnet.g.alchemy.com/v2",
          rpcHeaders: { Authorization: "Bearer key" },
        },
        "polygon:amoy": {
          rpcUrl: "https://polygon-amoy.g.alchemy.com/v2",
          rpcHeaders: { Authorization: "Bearer key" },
        },
      },
      timeoutMs: 7000,
    });
    // the IDEN3_* name wins over its POLYGONID_* alias
    expect(
      optionsFromEnv({
        IDEN3_RPC_POLYGON_MAIN_BASE_URL: "https://rpc.test/iden3",
        POLYGONID_RPC_POLYGON_MAIN_BASE_URL: "https://rpc.test/polygonid",
        ALCHEMY_API_KEY: "key",
      }),
    ).toEqual({
      networks: {
        "polygon:main": {
          rpcUrl: "https://rpc.test/iden3",
          rpcHeaders: { Authorization: "Bearer key" },
        },
      },
    });
    // a complete endpoint URL is not read, and a URL without the key yields
    // no endpoint: the network stays unconfigured
    expect(
      optionsFromEnv({
        IDEN3_RPC_POLYGON_MAIN_URL: "https://rpc.test/v2/key",
        POLYGONID_RPC_POLYGON_MAIN_URL: "https://rpc.test/v2/key",
        IDEN3_RPC_POLYGON_AMOY_BASE_URL:
          "https://polygon-amoy.g.alchemy.com/v2",
      }),
    ).toEqual({});
  });

  it("exits 2 on a malformed environment value without resolving", async () => {
    for (const env of [{ IDEN3_TIMEOUT_MS: "later" }]) {
      const c = capture();
      expect(await main(["did:iden3:x"], { ...{}, ...env }, c.io)).toBe(2);
      expect(c.err.join("")).toContain(Object.keys(env)[0]);
      expect(c.out).toEqual([]);
    }
  });

  it("serves did:polygonid through the same command", async () => {
    expect(Object.keys(getResolver({}))).toEqual(
      expect.arrayContaining(["iden3", "polygonid"]),
    );
    const c = capture();
    expect(await main(["did:polygonid:"], ENV, c.io)).toBe(1);
    expect(JSON.parse(c.out.join("")).didResolutionMetadata.error).toBe(
      "invalidDid",
    );
  });
});
