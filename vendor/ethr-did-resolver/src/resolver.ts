/**
 * @thisdid/ethr-did-resolver — DIF `did-resolver` driver for did:ethr.
 *
 * The method implementation is the DIF `ethr-did-resolver` core (ERC-1056
 * registry reads over ethers), consumed from the ThisDID-custodied fork under
 * `vendor/forks/ethr-did-resolver` (pinned to the 14.1.2 release) rather than
 * the npm registry, so every line that resolves a did:ethr here can be read,
 * audited and patched in this repository. This package adds the environment
 * → network configuration the ThisDID Worker and the command-line resolver
 * share, and is the single import both use.
 */
import { getResolver as coreGetResolver } from "ethr-did-resolver";
import type { ResolverRegistry } from "did-resolver";

/** The core's own configuration shape (networks, providers, cache), taken
 *  from its `getResolver` signature since the core does not export the name. */
export type EthrResolverOptions = Parameters<typeof coreGetResolver>[0];

export interface EthrNetwork {
  name: "mainnet" | "sepolia";
  chainId: number;
  /** JSON-RPC endpoint URL. */
  rpcUrl: string;
  /**
   * HTTP headers the endpoint needs with every request, e.g.
   * `{ Authorization: "Bearer <key>" }`. The core takes a URL or an ethers
   * provider, so a network that carries headers has to become a provider
   * before `getResolver()`: `withProviders()` from
   * `@thisdid/ethr-did-resolver/providers` does that.
   */
  rpcHeaders?: Record<string, string>;
}

/**
 * The Alchemy endpoint for a public URL var and the ALCHEMY_API_KEY secret,
 * exactly as the ThisDID Worker composes it: the key is sent as an
 * `Authorization: Bearer` header and is never part of the URL, so it cannot
 * show wherever the URL is logged. Both halves must be present.
 */
function alchemyRpc(
  base: string | undefined,
  key: string | undefined,
): { rpcUrl: string; rpcHeaders: Record<string, string> } | undefined {
  const trimmedBase = base?.trim();
  const trimmedKey = key?.trim();
  if (!trimmedBase || !trimmedKey) return undefined;
  return {
    rpcUrl: trimmedBase.replace(/\/+$/, ""),
    rpcHeaders: { Authorization: `Bearer ${trimmedKey}` },
  };
}

/**
 * The networks a host has configured, from the ThisDID variable convention:
 * `ETH_RPC_<NETWORK>_BASE_URL` + `ALCHEMY_API_KEY` (the key in `rpcHeaders`,
 * never in `rpcUrl`). There is no variable for a complete URL with the key in
 * it. Networks without both halves are omitted, so the resolver fails closed
 * for them (`unknownNetwork`), never guessing a public RPC.
 */
export function networksFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): EthrNetwork[] {
  const networks: EthrNetwork[] = [];
  for (const [name, chainId, prefix] of [
    ["mainnet", 1, "ETH_RPC_MAINNET"],
    ["sepolia", 11155111, "ETH_RPC_SEPOLIA"],
  ] as const) {
    const alchemy = alchemyRpc(env[`${prefix}_BASE_URL`], env.ALCHEMY_API_KEY);
    if (alchemy) networks.push({ name, chainId, ...alchemy });
  }
  return networks;
}

/**
 * Register did:ethr for the configured networks. Pass the core's options
 * directly (`{ networks: [...] }`, optionally with pre-built ethers providers)
 * or the output of `networksFromEnv()`, through `withProviders()` when a
 * network carries `rpcHeaders`.
 */
export function getResolver(options: EthrResolverOptions): ResolverRegistry {
  // The core reads `provider` or `rpcUrl` and would drop `rpcHeaders` without
  // a word, sending the request unauthenticated. Refuse that configuration.
  const networks = (options as { networks?: unknown } | undefined)?.networks;
  for (const network of Array.isArray(networks) ? networks : []) {
    const { name, provider, rpcHeaders } = (network ?? {}) as {
      name?: string;
      provider?: unknown;
      rpcHeaders?: Record<string, string>;
    };
    if (!provider && rpcHeaders && Object.keys(rpcHeaders).length > 0) {
      throw new Error(
        `invalid_config: network ${name ?? "(unnamed)"} has rpcHeaders but no provider; pass the networks through withProviders() from @thisdid/ethr-did-resolver/providers`,
      );
    }
  }
  // The core types its registry against its own did-resolver major; the two
  // registry shapes are structurally identical at runtime.
  return coreGetResolver(options) as unknown as ResolverRegistry;
}
