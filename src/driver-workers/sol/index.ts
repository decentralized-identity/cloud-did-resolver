import type { ResolverRegistry } from "did-resolver";
import { getResolver } from "@thisdid/sol-did-resolver";
import { alchemyRpc, createDriverWorker } from "../runtime";

/**
 * did:sol through the vendored `@thisdid/sol-did-resolver` — direct Solana
 * JSON-RPC account reads of both sol-did programs (modern + legacy), with
 * generative fallback. Cluster URLs are public vars and the token is the
 * ALCHEMY_API_KEY secret, sent as an `Authorization: Bearer` header and never
 * in the URL:
 * `wrangler secret put ALCHEMY_API_KEY --config src/driver-workers/sol/wrangler.jsonc`
 * A secret holding a complete URL is not read. Unconfigured clusters fail
 * closed.
 */

interface SolEnv {
  SOL_RPC_MAINNET_BASE_URL?: string;
  SOL_RPC_DEVNET_BASE_URL?: string;
  SOL_RPC_TESTNET_BASE_URL?: string;
  ALCHEMY_API_KEY?: string;
}

export default createDriverWorker<SolEnv>({
  method: "sol",
  packageName: "@thisdid/sol-did-resolver",
  packageVersion: "1.0.0",
  registry: (env) => {
    const mainnet = alchemyRpc(
      env.SOL_RPC_MAINNET_BASE_URL,
      env.ALCHEMY_API_KEY,
    );
    const devnet = alchemyRpc(env.SOL_RPC_DEVNET_BASE_URL, env.ALCHEMY_API_KEY);
    const testnet = alchemyRpc(
      env.SOL_RPC_TESTNET_BASE_URL,
      env.ALCHEMY_API_KEY,
    );
    return getResolver({
      rpcUrls: {
        ...(mainnet ? { mainnet: mainnet.url } : {}),
        ...(devnet ? { devnet: devnet.url } : {}),
        ...(testnet ? { testnet: testnet.url } : {}),
      },
      rpcHeaders: {
        ...(mainnet ? { mainnet: mainnet.headers } : {}),
        ...(devnet ? { devnet: devnet.headers } : {}),
        ...(testnet ? { testnet: testnet.headers } : {}),
      },
    }) as unknown as ResolverRegistry;
  },
});
