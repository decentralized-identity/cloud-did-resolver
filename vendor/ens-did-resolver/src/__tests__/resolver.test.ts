import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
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
});
