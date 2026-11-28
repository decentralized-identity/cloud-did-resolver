import type { ResolverRegistry } from "did-resolver";
import { getResolver } from "@thisdid/ens-did-resolver";
import { alchemyRpc, createDriverWorker } from "../runtime";

/**
 * did:ens through the vendored `@thisdid/ens-did-resolver` wrapper over
 * veramolabs' ens-did-resolver. Follows the ethr driver's convention: the
 * Alchemy URL is a public var and the token is the ALCHEMY_API_KEY secret,
 * sent as an `Authorization: Bearer` header and never in the URL. The driver
 * fails closed until both are configured; a secret holding a complete URL is
 * not read.
 */

interface EnsEnv {
  ETH_RPC_MAINNET_BASE_URL?: string;
  ALCHEMY_API_KEY?: string;
}

export default createDriverWorker<EnsEnv>({
  method: "ens",
  packageName: "@thisdid/ens-did-resolver",
  packageVersion: "1.0.0",
  // ethers JsonRpcProvider retains request state across invocations (same
  // constraint as the ethr driver) — never reuse the resolver.
  cacheResolver: false,
  registry: (env) => {
    const rpc = alchemyRpc(env.ETH_RPC_MAINNET_BASE_URL, env.ALCHEMY_API_KEY);
    if (!rpc) {
      throw new Error("ens driver is not configured");
    }
    return getResolver({
      networks: [{ name: "mainnet", rpcUrl: rpc.url, rpcHeaders: rpc.headers }],
    }) as unknown as ResolverRegistry;
  },
});
