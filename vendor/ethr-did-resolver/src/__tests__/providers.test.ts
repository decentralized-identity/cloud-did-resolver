import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { main, type CliIo } from "../cli.js";
import { withProviders } from "../providers.js";
import { getResolver, networksFromEnv } from "../resolver.js";

const DID = "did:ethr:0xb9c5714089478a327f09197987f16f9e5d936e8a";

/**
 * A local JSON-RPC endpoint that records what each request carried. Its
 * answers are the on-chain state of an identifier that was never touched.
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
  const answerFor = (method: string): unknown => {
    switch (method) {
      case "eth_chainId":
        return "0x1";
      case "eth_blockNumber":
        return "0x1";
      case "eth_getLogs":
        return [];
      default:
        return `0x${"0".repeat(64)}`;
    }
  };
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
        result: answerFor(call.method),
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

function capture(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
    out,
    err,
  };
}

describe("providers for networks with rpcHeaders", () => {
  it("leaves a network without headers as it is", () => {
    const network = {
      name: "sepolia" as const,
      chainId: 11155111,
      rpcUrl: "https://rpc.test/sepolia",
    };
    expect(withProviders([network])).toEqual([network]);
    expect(withProviders([{ ...network, rpcHeaders: {} }])).toEqual([
      { ...network, rpcHeaders: {} },
    ]);
  });

  it("sends the headers with every request and keeps the URL as given", async () => {
    const rpc = await recordingRpc();
    try {
      const [network] = withProviders([
        {
          name: "mainnet",
          chainId: 1,
          rpcUrl: rpc.url,
          rpcHeaders: { Authorization: "Bearer secret-token" },
        },
      ]);
      expect(network).not.toHaveProperty("rpcUrl");
      expect(network).not.toHaveProperty("rpcHeaders");
      if (!("provider" in network)) throw new Error("expected a provider");
      try {
        expect(await network.provider.getBlockNumber()).toBe(1);
      } finally {
        network.provider.destroy();
      }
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

  it("refuses rpcHeaders that were not turned into a provider", () => {
    const networks = networksFromEnv({
      ETH_RPC_MAINNET_BASE_URL: "https://eth-mainnet.g.alchemy.com/v2",
      ALCHEMY_API_KEY: "key",
    });
    expect(() => getResolver({ networks } as never)).toThrow(/rpcHeaders/);
    expect(() =>
      getResolver({ networks: withProviders(networks) } as never),
    ).not.toThrow();
  });

  it("drives the command-line resolver through the header, never the URL", async () => {
    const rpc = await recordingRpc();
    try {
      const c = capture();
      await main(
        [DID, "--compact"],
        // a trailing slash and pasted whitespace must not change the endpoint
        { ETH_RPC_MAINNET_BASE_URL: `${rpc.url}/`, ALCHEMY_API_KEY: " key\n" },
        c.io,
      );
      expect(rpc.requests.length).toBeGreaterThan(0);
      for (const request of rpc.requests) {
        expect(request.headers.authorization).toBe("Bearer key");
        expect(request.path).toBe("/v2");
      }
      // nothing the command prints carries the key
      expect(c.out.join("") + c.err.join("")).not.toContain("Bearer");
    } finally {
      await rpc.close();
    }
  });
});
