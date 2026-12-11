import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { Interface, ZeroAddress } from "ethers";
import { describe, expect, it } from "vitest";
import { getResolver } from "../resolver.js";

/**
 * A local JSON-RPC endpoint that records what each request carried and
 * answers every call with an empty result, so a resolution ends quickly.
 */
async function recordingRpc(): Promise<{
  url: string;
  requests: { path: string; headers: IncomingHttpHeaders; body: string }[];
  close(): Promise<void>;
}> {
  const requests: {
    path: string;
    headers: IncomingHttpHeaders;
    body: string;
  }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ path: req.url ?? "", headers: req.headers, body });
      const parsed = JSON.parse(body) as
        { id: number; method: string } | { id: number; method: string }[];
      const answer = (call: { id: number; method: string }) => ({
        jsonrpc: "2.0",
        id: call.id,
        result: call.method === "eth_chainId" ? "0x1" : "0x",
      });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          Array.isArray(parsed) ? parsed.map(answer) : answer(parsed),
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v2`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The ENS Universal Resolver ethers 6.17 uses on mainnet. */
const UNIVERSAL_RESOLVER = "0xeeeeeeee14d718c2b47d9923deab1335e144eeee";
const NAME_RESOLVER = "0x231b0ee14048e9dccd1d247744d114a4eb5e8e63";
const NAME_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const universal = new Interface([
  "function requireResolver(bytes) view returns ((bytes name, uint256 offset, bytes32 node, address resolver, bool extended))",
  "error ResolverNotFound(bytes name)",
]);
const resolverAbi = new Interface([
  "function addr(bytes32) view returns (address)",
]);

type RpcAnswer =
  | { result: unknown }
  | { error: { code: number; message: string; data?: string } };

/**
 * A local Ethereum JSON-RPC node for one ENS name: `eth_chainId` answers
 * mainnet, the Universal Resolver's `requireResolver` answers with
 * `onUniversal` and the name resolver's `addr` with `onAddr`.
 */
async function ensRpc(handlers: {
  onUniversal?: () => RpcAnswer;
  onAddr?: () => RpcAnswer;
}): Promise<{ url: string; close(): Promise<void> }> {
  const onUniversal =
    handlers.onUniversal ??
    (() => ({
      result: universal.encodeFunctionResult("requireResolver", [
        ["0x", 0, `0x${"00".repeat(32)}`, NAME_RESOLVER, false],
      ]),
    }));
  const onAddr =
    handlers.onAddr ??
    (() => ({
      result: resolverAbi.encodeFunctionResult("addr", [NAME_ADDRESS]),
    }));
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      type Call = {
        id: number;
        method: string;
        params: { to?: string; data?: string }[];
      };
      const parsed = JSON.parse(body) as Call | Call[];
      const answer = (call: Call) => {
        let reply: RpcAnswer = { result: "0x" };
        if (call.method === "eth_chainId") reply = { result: "0x1" };
        else if (call.method === "eth_call") {
          const to = call.params[0]?.to?.toLowerCase();
          if (to === UNIVERSAL_RESOLVER) reply = onUniversal();
          else if (to === NAME_RESOLVER) reply = onAddr();
        }
        return { jsonrpc: "2.0", id: call.id, ...reply };
      };
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          Array.isArray(parsed) ? parsed.map(answer) : answer(parsed),
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v2`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Resolves `did:ens:name.eth` against a scripted node. */
async function resolveAgainst(handlers: Parameters<typeof ensRpc>[0]) {
  const rpc = await ensRpc(handlers);
  try {
    const registry = getResolver({
      networks: [{ name: "mainnet", rpcUrl: rpc.url }],
      timeoutMs: 4000,
    });
    const result = await registry.ens(
      "did:ens:name.eth",
      null as never,
      null as never,
      {},
    );
    return { result, url: rpc.url };
  } finally {
    await rpc.close();
  }
}

const NETWORKS = {
  networks: [{ name: "mainnet", rpcUrl: "https://rpc.test" }],
};

describe("did:ens DIF driver", () => {
  it("exposes the ens registry when configured", () => {
    expect(typeof getResolver(NETWORKS).ens).toBe("function");
  });

  it("fails closed without a configured network", () => {
    expect(() => getResolver({ networks: [] })).toThrow(
      /requires at least one configured network/,
    );
    expect(() =>
      getResolver({ networks: [{ name: "custom", rpcUrl: "https://x" }] }),
    ).toThrow(/requires a chainId/);
  });

  it("sends a network's rpcHeaders with every RPC request and keeps the URL as given", async () => {
    const rpc = await recordingRpc();
    try {
      const registry = getResolver({
        networks: [
          {
            name: "mainnet",
            rpcUrl: rpc.url,
            rpcHeaders: { Authorization: "Bearer secret-token" },
          },
        ],
        timeoutMs: 4000,
      });
      await registry.ens("did:ens:name.eth", null as never, null as never, {});
      expect(rpc.requests.length).toBeGreaterThan(0);
      for (const request of rpc.requests) {
        expect(request.headers.authorization).toBe("Bearer secret-token");
        // the key travels in the header only
        expect(request.path).toBe("/v2");
        expect(request.body).not.toContain("secret-token");
      }
    } finally {
      await rpc.close();
    }
  });

  it("sends no authorization header for a network without rpcHeaders", async () => {
    const rpc = await recordingRpc();
    try {
      const registry = getResolver({
        networks: [{ name: "mainnet", rpcUrl: rpc.url }],
        timeoutMs: 4000,
      });
      await registry.ens("did:ens:name.eth", null as never, null as never, {});
      expect(rpc.requests.length).toBeGreaterThan(0);
      for (const request of rpc.requests) {
        expect(request.headers.authorization).toBeUndefined();
      }
    } finally {
      await rpc.close();
    }
  });

  it("rejects malformed names and unknown networks offline", async () => {
    const resolve = (did: string) =>
      getResolver(NETWORKS).ens(did, null as never, null as never, {});
    expect(
      (await resolve("did:ens:no-dot-name")).didResolutionMetadata.error,
    ).toBe("invalidDid");
    expect(
      (await resolve("did:ens:goerli:vitalik.eth")).didResolutionMetadata.error,
    ).toBe("notConfigured");
  });

  describe("tells a failure of the node from the chain's answer (D17)", () => {
    it("resolves a name whose resolver returns an address", async () => {
      const { result } = await resolveAgainst({});
      expect(result.didResolutionMetadata.error).toBeUndefined();
      expect(result.didDocument?.verificationMethod?.[0]).toMatchObject({
        blockchainAccountId: `${NAME_ADDRESS}@eip155:1`,
      });
    });

    it("reports a JSON-RPC error on the addr call as internalError, not notFound", async () => {
      // ethers turns this into a CALL_EXCEPTION and its ENS code into null
      const { result, url } = await resolveAgainst({
        onAddr: () => ({ error: { code: -32603, message: "internal error" } }),
      });
      expect(result.didResolutionMetadata.error).toBe("internalError");
      expect(result.didResolutionMetadata.message).toContain("-32603");
      expect(JSON.stringify(result)).not.toContain(url);
      expect(result.didDocument).toBeNull();
    });

    it("reports a JSON-RPC error on the Universal Resolver call as internalError", async () => {
      const { result, url } = await resolveAgainst({
        onUniversal: () => ({
          error: { code: 429, message: "compute units exceeded" },
        }),
      });
      expect(result.didResolutionMetadata.error).toBe("internalError");
      expect(JSON.stringify(result)).not.toContain(url);
    });

    it("keeps notFound for a name without a resolver (the Universal Resolver reverts ResolverNotFound)", async () => {
      const { result } = await resolveAgainst({
        onUniversal: () => ({
          error: {
            code: 3,
            message: "execution reverted",
            data: universal.encodeErrorResult("ResolverNotFound", ["0x"]),
          },
        }),
      });
      expect(result.didResolutionMetadata.error).toBe("notFound");
      expect(result.didResolutionMetadata.message).toBe(
        "the ENS name has no resolver",
      );
    });

    it("keeps notFound for a name whose resolver has no address record", async () => {
      const { result } = await resolveAgainst({
        onAddr: () => ({
          result: resolverAbi.encodeFunctionResult("addr", [ZeroAddress]),
        }),
      });
      expect(result.didResolutionMetadata.error).toBe("notFound");
    });

    it("keeps notFound when the resolver reverts the addr call", async () => {
      // a revert is the contract's answer; the node returned it with its data
      const { result } = await resolveAgainst({
        onAddr: () => ({
          error: {
            code: 3,
            message: "execution reverted: unknown name",
            data: new Interface(["error Error(string)"]).encodeErrorResult(
              "Error",
              ["unknown name"],
            ),
          },
        }),
      });
      expect(result.didResolutionMetadata.error).toBe("notFound");
    });

    it("leaves the request URL out of a transport failure's message", async () => {
      // an HTTP error from the node: ethers appends the request URL to its
      // message, the driver reports its short message only
      const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          if (body.includes("eth_call")) {
            res.statusCode = 500;
            res.end("upstream failure");
            return;
          }
          const parsed = JSON.parse(body) as { id: number }[] | { id: number };
          const answer = (call: { id: number }) => ({
            jsonrpc: "2.0",
            id: call.id,
            result: "0x1",
          });
          res.setHeader("content-type", "application/json");
          res.end(
            JSON.stringify(
              Array.isArray(parsed) ? parsed.map(answer) : answer(parsed),
            ),
          );
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/v2`;
      try {
        const result = await getResolver({
          networks: [{ name: "mainnet", rpcUrl: url }],
          timeoutMs: 4000,
        }).ens("did:ens:name.eth", null as never, null as never, {});
        expect(result.didResolutionMetadata.error).toBe("networkError");
        expect(result.didResolutionMetadata.message).toBeTruthy();
        expect(JSON.stringify(result)).not.toContain(`127.0.0.1:${port}`);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
