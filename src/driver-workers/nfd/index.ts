import type { ResolverRegistry } from "did-resolver";
import { getResolver } from "@thisdid/nfd-did-resolver";
import { createDriverWorker } from "../runtime";

/**
 * did:nfd through the vendored `@thisdid/nfd-did-resolver` — NFDs read
 * straight from the Algorand blockchain over an algod node's REST API (the
 * NFD Registry's boxes, the NFD application's global state and boxes), a port
 * of TxnLab's reference driver. Keyless: NFD_ALGOD_URL is a public node;
 * NFD_ALGOD_TOKEN is only for a node that needs one.
 */

interface NfdEnv {
  NFD_ALGOD_URL?: string;
  NFD_ALGOD_TOKEN?: string;
  NFD_REGISTRY_ID?: string;
  NFD_TIMEOUT_MS?: string;
}

function integer(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  return trimmed && /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

export default createDriverWorker<NfdEnv>({
  method: "nfd",
  packageName: "@thisdid/nfd-did-resolver",
  packageVersion: "1.0.0",
  registry: (env) =>
    getResolver({
      ...(env.NFD_ALGOD_URL?.trim()
        ? { algodUrl: env.NFD_ALGOD_URL.trim() }
        : {}),
      ...(env.NFD_ALGOD_TOKEN?.trim()
        ? { algodToken: env.NFD_ALGOD_TOKEN.trim() }
        : {}),
      ...(integer(env.NFD_REGISTRY_ID) !== undefined
        ? { registryAppId: integer(env.NFD_REGISTRY_ID) }
        : {}),
      ...(integer(env.NFD_TIMEOUT_MS) !== undefined
        ? { timeoutMs: integer(env.NFD_TIMEOUT_MS) }
        : {}),
    }) as unknown as ResolverRegistry,
});
