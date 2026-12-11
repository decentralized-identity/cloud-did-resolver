import type { DIDResolver, ResolverRegistry } from "did-resolver";

const SELECTORS = ["versionId", "versionTime"] as const;

/**
 * Hand a request's resolution options to the ethr core, which reads
 * `versionId` and `versionTime` only from the DID URL's query (Phase 1,
 * decision D20; plan §8 item 8). The options join the query; a value that
 * differs from one already in the DID URL is `invalidOptions`, never a silent
 * choice between the two. The core then applies its own checks (a block
 * number or `latest`; conflicting or repeated selectors).
 */
export function withVersionOptions(
  registry: ResolverRegistry,
): ResolverRegistry {
  const core = registry.ethr;
  if (!core) return registry;
  const ethr: DIDResolver = async (did, parsed, resolver, options) => {
    const params = new URLSearchParams(parsed.query ?? "");
    for (const name of SELECTORS) {
      const value = (options as Record<string, unknown> | undefined)?.[name];
      if (value === undefined || value === null) continue;
      const text = String(value);
      const existing = params.getAll(name);
      if (existing.some((e) => e !== text)) {
        return {
          didResolutionMetadata: {
            error: "invalidOptions",
            message: `${name} differs between the DID URL and the resolution options`,
          },
          didDocument: null,
          didDocumentMetadata: {},
        };
      }
      if (existing.length === 0) params.set(name, text);
    }
    const query = params.toString();
    return core(did, query ? { ...parsed, query } : parsed, resolver, options);
  };
  return { ...registry, ethr };
}
