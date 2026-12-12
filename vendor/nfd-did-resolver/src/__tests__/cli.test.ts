import { describe, expect, it } from "vitest";
import {
  COMMAND,
  USAGE,
  main,
  optionsFromEnv,
  parseArgs,
  type CliIo,
} from "../cli.js";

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
// before the driver would touch the network.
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
    expect(parseArgs(["did:nfd:x.algo", "--nope"]).error).toBe(
      "unknown option --nope",
    );
    expect(parseArgs(["did:nfd:x.algo", "extra"]).error).toBe(
      "unexpected argument extra",
    );
    expect(parseArgs(["did:nfd:x.algo", "--accept"]).error).toBe(
      "--accept requires a value",
    );
    expect(
      parseArgs(["did:nfd:x.algo", "--version-time", "--compact"]).error,
    ).toBe("--version-time requires a value");
  });

  it("passes resolution options and --compact through", () => {
    expect(
      parseArgs([
        "did:nfd:x.algo",
        "--accept",
        "application/did+json",
        "--version-id",
        "1",
        "--compact",
      ]),
    ).toEqual({
      did: "did:nfd:x.algo",
      resolutionOptions: { accept: "application/did+json", versionId: "1" },
      compact: true,
      help: false,
    });
  });

  it("reports a malformed DID as invalidDid JSON with exit 1", async () => {
    const c = capture();
    expect(await main(["did:nfd:a.b.c.algo"], ENV, c.io)).toBe(1);
    const result = JSON.parse(c.out.join(""));
    expect(result.didResolutionMetadata.error).toBe("invalidDid");
    expect(result.didDocument).toBeNull();
  });

  it("reports a foreign method as unsupportedDidMethod with exit 1", async () => {
    const c = capture();
    expect(await main(["did:example:123", "--compact"], ENV, c.io)).toBe(1);
    expect(c.out.join("")).toContain('"unsupportedDidMethod"');
  });

  it("answers versionId as featureNotSupported without a request", async () => {
    const c = capture();
    expect(await main(["did:nfd:x.algo", "--version-id", "1"], ENV, c.io)).toBe(
      1,
    );
    expect(JSON.parse(c.out.join("")).didResolutionMetadata.error).toBe(
      "featureNotSupported",
    );
  });

  it("maps the documented environment variables onto resolver options", () => {
    expect(optionsFromEnv({})).toEqual({});
    expect(
      optionsFromEnv({
        NFD_ALGOD_URL: " https://algod.example ",
        NFD_ALGOD_TOKEN: "t",
        NFD_REGISTRY_ID: "84366825",
        NFD_TIMEOUT_MS: "2500",
      }),
    ).toEqual({
      algodUrl: "https://algod.example",
      algodToken: "t",
      registryAppId: 84366825,
      timeoutMs: 2500,
    });
  });

  it("exits 2 on a malformed environment value without resolving", async () => {
    for (const env of [
      { NFD_REGISTRY_ID: "abc" },
      { NFD_TIMEOUT_MS: "-1" },
      { NFD_ALGOD_URL: "ftp://algod.example" },
    ]) {
      const c = capture();
      expect(await main(["did:nfd:x.algo"], env, c.io)).toBe(2);
      expect(c.out).toEqual([]);
      expect(c.err.join("")).toContain(COMMAND);
    }
  });
});
