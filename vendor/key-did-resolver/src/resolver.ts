/**
 * @thisdid/key-did-resolver — DIF `did-resolver` driver for did:key.
 *
 * The method implementation is Ceramic's `key-did-resolver` (4.0.0) from the js-did
 * monorepo, consumed from the ThisDID-custodied fork under
 * `vendor/forks/js-did` rather than the npm registry, so every line that
 * resolves a did:key here can be read, audited and patched in this
 * repository. The fork's build profile keeps only this package and its sibling
 * in the workspace, which is how the monorepo's Ceramic-side dependency on the
 * npm security-holding package `fs` stays out of ThisDID. This package adds
 * the standalone command-line resolver and is the single import the ThisDID
 * Worker and the CLI share.
 */
import { getResolver as coreGetResolver } from "key-did-resolver";
import type {
  DIDResolutionResult,
  DIDResolver,
  ResolverRegistry,
} from "did-resolver";

const DID_LD_JSON = "application/did+ld+json";

/**
 * did:key needs no configuration: the identifier encodes its own document.
 *
 * The documents follow the did:key specification (v0.9) with publicKeyFormat
 * `Multikey` (owner, 2026-12-15): every method is a `Multikey` whose
 * `publicKeyMultibase` is the identifier, and an Ed25519 key's X25519
 * key-agreement method is a `Multikey` too. Their JSON-LD representation needs
 * the context the specification names for `Multikey`,
 * https://www.w3.org/ns/did/v1.1, which does not resolve yet (2026-12-15: W3C
 * answers 300, "not found"). Until it does, only application/did+json is served
 * and application/did+ld+json is `representationNotSupported` (owner,
 * 2026-12-15), so no JSON-LD processor is handed a context it cannot load.
 */
export function getResolver(): ResolverRegistry {
  const resolveKey = (coreGetResolver() as ResolverRegistry).key as DIDResolver;
  const key: DIDResolver = async (did, parsed, resolver, options) => {
    if (options.accept === DID_LD_JSON) return representationNotSupported();
    return resolveKey(did, parsed, resolver, options);
  };
  return { key };
}

function representationNotSupported(): DIDResolutionResult {
  return {
    didResolutionMetadata: { error: "representationNotSupported" },
    didDocument: null,
    // DID Resolution: an unsuccessful resolution carries no document metadata.
    didDocumentMetadata: {},
  };
}
