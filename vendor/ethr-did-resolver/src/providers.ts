/**
 * ethers providers for networks whose endpoint needs HTTP headers.
 *
 * The DIF core takes a network as a URL or as an ethers provider. A URL
 * cannot carry a header, so a network with `rpcHeaders` (an API key sent as
 * `Authorization: Bearer`, kept out of the URL) is given a provider built
 * here.
 *
 * This is its own entry point (`@thisdid/ethr-did-resolver/providers`), apart
 * from the package's main entry, on purpose: the main entry is what a Worker
 * bundles, and it stays free of a direct ethers import. The command-line
 * resolver uses this module; a Worker builds its own providers.
 */
import { FetchRequest, JsonRpcProvider } from "ethers";
import type { EthrNetwork } from "./resolver.js";

/** A network as the core takes it once its headers live in a provider. */
export interface EthrProviderNetwork {
  name: EthrNetwork["name"];
  chainId: number;
  provider: JsonRpcProvider;
}

/**
 * Replace every network that carries `rpcHeaders` with one that carries an
 * ethers provider sending those headers on each request. Networks without
 * headers pass through unchanged.
 */
export function withProviders(
  networks: readonly EthrNetwork[],
): (EthrNetwork | EthrProviderNetwork)[] {
  return networks.map((network) => {
    const headers = Object.entries(network.rpcHeaders ?? {});
    if (headers.length === 0) return network;
    const request = new FetchRequest(network.rpcUrl);
    for (const [name, value] of headers) request.setHeader(name, value);
    return {
      name: network.name,
      chainId: network.chainId,
      provider: new JsonRpcProvider(request, network.chainId),
    };
  });
}
