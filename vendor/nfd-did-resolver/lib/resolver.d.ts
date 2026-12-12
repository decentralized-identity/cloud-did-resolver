/**
 * did:nfd resolver for the DIF `did-resolver` interface.
 *
 * A port of TxnLab's reference driver (TxnLab/nfd-did at v0.1.1, `80a71b8`,
 * the image the DIF Universal Resolver runs; see REFERENCE-MAP.md) that reads
 * NFDs straight from the Algorand blockchain through an algod node's REST API
 * — no SDK, no indexer, no API key:
 *
 *  - an NFD name is looked up in the NFD Registry application (760937186 on
 *    mainnet): its box `SHA-256("name/" + name)` holds the NFD's ASA and
 *    application ids as two big-endian uint64s; without that box, the V1
 *    logic-signature account's local state carries `i.appid`;
 *  - the NFD application's global state carries the internal `i.*`
 *    properties, its boxes the user-defined `u.*` and verified `v.*` ones;
 *  - the document is built as the did:nfd specification's "DID Document
 *    Construction" (7.1) says: the owner's Ed25519 key and its X25519
 *    key-agreement key, verified Algorand accounts, `u.keys`, the services
 *    and `alsoKnownAs`; an expired, unowned, for-sale or explicitly
 *    deactivated NFD resolves to a minimal, deactivated document (7.4, 8.4);
 *  - `did:nfd:<ADDRESS>` is reverse resolution (5.2, 8.5): the address's key,
 *    and the NFDs the registry's `SHA-256("addr/algo/" + key)` box lists, in
 *    `alsoKnownAs`.
 *
 * Where the specification's normative text and the reference driver differ,
 * this package follows the specification; each case is listed in
 * REFERENCE-MAP.md.
 */
import type { DIDResolver } from "did-resolver";
export interface NfdResolverOptions {
    /** algod REST base URL; default Nodely's public mainnet node. */
    algodUrl?: string;
    /** Sent as `X-Algo-API-Token` when set (Nodely's public node needs none). */
    algodToken?: string;
    /** NFD Registry application id; default 760937186 (mainnet). */
    registryAppId?: number | bigint;
    /** Per-request bound in milliseconds; default 6000. */
    timeoutMs?: number;
    /** Injected fetch (tests, platform guards); default the global fetch. */
    fetch?: typeof fetch;
    /** Clock in milliseconds, for the expiration check; default Date.now. */
    now?: () => number;
}
export declare const DEFAULT_ALGOD_URL = "https://mainnet-api.4160.nodely.dev";
export declare const DEFAULT_REGISTRY_APP_ID = 760937186n;
/** The 32-byte key of a checksummed Algorand address, or undefined. */
export declare function decodeAddress(address: string): Uint8Array | undefined;
/** The address of application `appId` (go-algorand-sdk GetApplicationAddress). */
export declare function applicationAddress(appId: bigint): string;
/**
 * The V1 name-lookup logic signature's address (reference getLookupLSIG):
 * the template program with the registry id in bytes 6–13, then the
 * uvarint-prefixed `prefix + lookup` as its bytecblock constant; the
 * address is SHA-512/256("Program" ‖ program).
 */
export declare function lookupLsigAddress(prefix: string, lookup: string, registryAppId: bigint): string;
export interface NfdProperties {
    internal: Record<string, string>;
    userDefined: Record<string, string>;
    verified: Record<string, string>;
}
/**
 * Global state and box values as `i.*`, `u.*` and `v.*` properties
 * (reference FetchAllStateAsNFDProperties). Boxes are read in name order,
 * where the reference's map iteration leaves their order open.
 */
export declare function decodeProperties(state: Array<{
    key: Uint8Array;
    type: number;
    bytes?: Uint8Array;
    uint?: bigint;
}>, boxes: Array<{
    name: string;
    value: Uint8Array;
}>): NfdProperties;
type Json = Record<string, unknown>;
/** 7.1: the DID document of an active NFD. */
export declare function buildDocument(did: string, properties: NfdProperties): Json;
export declare function getResolver(options?: NfdResolverOptions): {
    nfd: DIDResolver;
};
export {};
//# sourceMappingURL=resolver.d.ts.map