import type { ResolverRegistry } from "did-resolver";
import { getResolver } from "@thisdid/iden3-did-resolver";
import { alchemyRpc, createDriverWorker } from "../runtime";

/**
 * did:polygonid through the vendored `@thisdid/iden3-did-resolver` — the
 * same State-contract engine as did:iden3 (Privado ID's method branch),
 * with the ID's type bytes enforcing the method/network declaration.
 * Network URLs are public vars; the token is the ALCHEMY_API_KEY secret,
 * sent as an `Authorization: Bearer` header and never in the URL:
 *   wrangler secret put ALCHEMY_API_KEY --config src/driver-workers/polygonid/wrangler.jsonc
 * A secret holding a complete URL is not read. Unconfigured networks fail
 * closed.
 */

interface PolygonidEnv {
  POLYGONID_RPC_POLYGON_MAIN_BASE_URL?: string;
  POLYGONID_RPC_POLYGON_AMOY_BASE_URL?: string;
  ALCHEMY_API_KEY?: string;
}

export default createDriverWorker<PolygonidEnv>({
  method: "polygonid",
  packageName: "@thisdid/iden3-did-resolver",
  packageVersion: "1.0.0",
  registry: (env) => {
    const main = alchemyRpc(
      env.POLYGONID_RPC_POLYGON_MAIN_BASE_URL,
      env.ALCHEMY_API_KEY,
    );
    const amoy = alchemyRpc(
      env.POLYGONID_RPC_POLYGON_AMOY_BASE_URL,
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
