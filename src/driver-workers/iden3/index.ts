import type { ResolverRegistry } from "did-resolver";
import { getResolver } from "@thisdid/iden3-did-resolver";
import { alchemyRpc, createDriverWorker } from "../runtime";

/**
 * did:iden3 through the vendored `@thisdid/iden3-did-resolver` — direct
 * State-contract reads over plain EVM JSON-RPC (no SDK). Network URLs are
 * public vars; the token is the ALCHEMY_API_KEY secret, sent as an
 * `Authorization: Bearer` header and never in the URL:
 *   wrangler secret put ALCHEMY_API_KEY --config src/driver-workers/iden3/wrangler.jsonc
 * A secret holding a complete URL is not read. Unconfigured networks fail
 * closed.
 */

interface Iden3Env {
  IDEN3_RPC_POLYGON_MAIN_BASE_URL?: string;
  IDEN3_RPC_POLYGON_AMOY_BASE_URL?: string;
  ALCHEMY_API_KEY?: string;
}

export default createDriverWorker<Iden3Env>({
  method: "iden3",
  packageName: "@thisdid/iden3-did-resolver",
  packageVersion: "1.0.0",
  registry: (env) => {
    const main = alchemyRpc(
      env.IDEN3_RPC_POLYGON_MAIN_BASE_URL,
      env.ALCHEMY_API_KEY,
    );
    const amoy = alchemyRpc(
      env.IDEN3_RPC_POLYGON_AMOY_BASE_URL,
      env.ALCHEMY_API_KEY,
    );
    return getResolver({
      networks: {
        ...(main
          ? { "polygon:main": { rpcUrl: main.url, rpcHeaders: main.headers } }
          : {}),
        ...(amoy
          ? { "polygon:amoy": { rpcUrl: amoy.url, rpcHeaders: amoy.headers } }
          : {}),
      },
    }) as unknown as ResolverRegistry;
  },
});
