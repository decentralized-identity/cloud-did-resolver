/**
 * @thisdid/ens-did-resolver — DIF `did-resolver` driver for did:ens.
 *
 * A clean-room implementation over **ethers v6**'s native ENS support,
 * producing the same DID document shape as veramolabs' `ens-did-resolver`
 * (the ecosystem reference, which Universal Resolver deployments run): the
 * ENS name's address record becomes an `EcdsaSecp256k1RecoveryMethod2020`
 * verification method with the legacy `<address>@eip155:<chainId>` account
 * identifier, plus a `Web3PublicProfile` service.
 *
 * Why not wrap the reference package: its ethers **v5** tree carries
 * `elliptic@6.6.1` (unpatched CVE-2025-14505) and a CVE-flagged `ws` —
 * ethers v6 uses `@noble/curves` and is already part of ThisDID's vetted
 * dependency set. Retired in favor of upstream if it migrates to ethers v6.
 */
import { FetchRequest, JsonRpcProvider, isError } from "ethers";
import type { JsonRpcError, JsonRpcPayload } from "ethers";
import type { DIDResolutionResult, ResolverRegistry } from "did-resolver";

export interface EnsNetworkConfig {
  /** Network name, e.g. `mainnet`. An empty network segment maps to `mainnet`. */
  name: string;
  /** JSON-RPC endpoint URL. Send an API key through `rpcHeaders` where the
   *  provider takes one: a key inside the URL shows wherever the URL is
   *  logged. */
  rpcUrl: string;
  /** HTTP headers sent with every JSON-RPC request, e.g.
   *  `{ Authorization: "Bearer <key>" }`. */
  rpcHeaders?: Record<string, string>;
  /** EVM chain id. Defaults to 1 for `mainnet`. */
  chainId?: number;
}

export interface EnsResolverOptions {
  /** At least one configured Ethereum network. */
  networks: EnsNetworkConfig[];
  /** Per-resolution wall-clock bound. Default 6000 ms. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 6000;
/** ENS names: dot-separated labels, at least one dot (e.g. `vitalik.eth`). */
const ENS_NAME_RE = /^[^\s.]+(\.[^\s.]+)+$/;

function errorResult(error: string, message?: string): DIDResolutionResult {
  return {
    didResolutionMetadata: { error, ...(message ? { message } : {}) },
    didDocument: null,
    didDocumentMetadata: {},
  };
}

/**
 * A JSON-RPC error on an `eth_call` that is not a reverted call: the node
 * failed (a rate limit, an internal error, missing state), so the chain gave
 * no answer about the name.
 */
class RpcCallFailure extends Error {}

/**
 * The ENS Universal Resolver's errors for a name that cannot resolve: it has
 * no resolver, or its resolver is not a contract. They are the contract's
 * answer about the name, so the DID does not resolve.
 */
const UNRESOLVABLE_NAME_ERRORS = new Set([
  "ResolverNotFound",
  "ResolverNotContract",
]);

/**
 * ethers 6 turns every JSON-RPC error on an `eth_call` into a CALL_EXCEPTION
 * (`JsonRpcApiProvider.getRpcError`), and its ENS code reads any
 * CALL_EXCEPTION from a resolver as "no such record" and answers null
 * (`EnsResolver#fetch`, `getAddress`, `supportsWildcard`). A reverted call
 * carries the revert data the node returned with it; a failure of the node
 * carries none (`data` is null, ethers' "missing revert data"). This provider
 * raises those as an `RpcCallFailure` instead, which ethers' ENS code lets
 * through, so a null from it is always the chain's answer. A node that
 * reports a revert without its data is counted as a failure too: the
 * resolution then gives no opinion rather than a wrong `notFound`.
 */
class EnsJsonRpcProvider extends JsonRpcProvider {
  override getRpcError(payload: JsonRpcPayload, error: JsonRpcError): Error {
    const mapped = super.getRpcError(payload, error);
    if (
      payload.method === "eth_call" &&
      isError(mapped, "CALL_EXCEPTION") &&
      mapped.data == null
    ) {
      const code = error.error?.code;
      return new RpcCallFailure(
        `the Ethereum JSON-RPC node failed an eth_call` +
          (typeof code === "number" ? ` (JSON-RPC error ${code})` : ""),
      );
    }
    return mapped;
  }
}

/**
 * A failure's own text. ethers appends details to its error messages (the
 * request URL, the call data, the node's reply); its `shortMessage` leaves
 * them out.
 */
function failureMessage(cause: unknown): string | undefined {
  if (!(cause instanceof Error)) return undefined;
  const short = (cause as Error & { shortMessage?: unknown }).shortMessage;
  return (typeof short === "string" ? short : cause.message).slice(0, 200);
}

/** The ethers connection for a network: its URL, plus its headers when it
 *  has any. */
function connection(
  network: Pick<EnsNetworkConfig, "rpcUrl" | "rpcHeaders">,
): string | FetchRequest {
  const headers = Object.entries(network.rpcHeaders ?? {});
  if (headers.length === 0) return network.rpcUrl;
  const request = new FetchRequest(network.rpcUrl);
  for (const [name, value] of headers) request.setHeader(name, value);
  return request;
}

export function getResolver(options: EnsResolverOptions): ResolverRegistry {
  if (!options?.networks?.length) {
    throw new Error("ens resolver requires at least one configured network");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const networks = new Map<string, Required<EnsNetworkConfig>>();
  for (const network of options.networks) {
    const chainId =
      network.chainId ?? (network.name === "mainnet" ? 1 : undefined);
    if (chainId === undefined) {
      throw new Error(`ens network ${network.name} requires a chainId`);
    }
    networks.set(network.name, {
      ...network,
      chainId,
      rpcHeaders: network.rpcHeaders ?? {},
    });
  }

  const ens = async (did: string): Promise<DIDResolutionResult> => {
    try {
      // did:ens:<name> or did:ens:<network>:<name>
      const segments = did.split(":");
      if (segments.length !== 3 && segments.length !== 4) {
        return errorResult("invalidDid");
      }
      const ensName = segments[segments.length - 1];
      const networkName = segments.length === 4 ? segments[2] : "mainnet";
      if (!ENS_NAME_RE.test(ensName) || ensName.length > 253) {
        return errorResult("invalidDid");
      }
      const network = networks.get(networkName);
      if (!network) {
        return errorResult(
          "notConfigured",
          `no configured provider for the ${networkName} network`,
        );
      }

      // ethers providers retain request state; construct per resolution (the
      // Worker runtime also disables resolver caching for this driver).
      const provider = new EnsJsonRpcProvider(
        connection(network),
        network.chainId,
      );
      try {
        const work = (async () => {
          let address: string | null;
          try {
            const ensResolver = await provider.getResolver(ensName);
            // ethers answers null without a call when the name does not
            // normalize (ENSIP-15), and on networks without a Universal
            // Resolver when no resolver is set for it or a parent
            if (!ensResolver) {
              return errorResult(
                "notFound",
                "no resolver found for the ENS name",
              );
            }
            address = await ensResolver.getAddress();
          } catch (cause) {
            // The node failed: no answer about the name.
            if (cause instanceof RpcCallFailure) {
              return errorResult("internalError", cause.message);
            }
            // The Universal Resolver's own answer: the name cannot resolve.
            if (
              isError(cause, "CALL_EXCEPTION") &&
              cause.revert &&
              UNRESOLVABLE_NAME_ERRORS.has(cause.revert.name)
            ) {
              return errorResult(
                "notFound",
                cause.revert.name === "ResolverNotFound"
                  ? "the ENS name has no resolver"
                  : "the ENS name's resolver is not a contract",
              );
            }
            throw cause;
          }
          // The resolver answered: no address record (or the zero address).
          if (!address) {
            return errorResult("notFound", "the ENS name has no address");
          }

          // Shape-compatible with the ecosystem reference driver, including
          // its legacy `<address>@eip155:<chainId>` account identifier.
          const blockchainAccountId = `${address}@eip155:${network.chainId}`;
          const keyId = `${did}#${address}`;
          return {
            didResolutionMetadata: {
              contentType: "application/did+ld+json",
            },
            didDocument: {
              "@context": "https://www.w3.org/ns/did/v1",
              id: did,
              verificationMethod: [
                {
                  id: keyId,
                  type: "EcdsaSecp256k1RecoveryMethod2020",
                  controller: did,
                  blockchainAccountId,
                },
              ],
              service: [
                {
                  id: `${did}#Web3PublicProfile-${address}`,
                  type: "Web3PublicProfile",
                  serviceEndpoint: ensName,
                },
              ],
              authentication: [keyId],
              assertionMethod: [keyId],
              capabilityInvocation: [keyId],
              capabilityDelegation: [keyId],
            },
            didDocumentMetadata: {},
          } satisfies DIDResolutionResult;
        })();
        const timeout = new Promise<DIDResolutionResult>((resolve) => {
          setTimeout(() => resolve(errorResult("timeout")), timeoutMs);
        });
        return await Promise.race([work, timeout]);
      } finally {
        provider.destroy();
      }
    } catch (cause) {
      return errorResult("networkError", failureMessage(cause));
    }
  };

  return { ens } as ResolverRegistry;
}
