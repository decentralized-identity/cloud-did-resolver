# @thisdid/nfd-did-resolver

[`did:nfd`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md)
resolution for the DIF [`did-resolver`](https://www.npmjs.com/package/did-resolver)
interface. NFDs (Non-Fungible Domains, `name.algo`) are read straight from the
Algorand blockchain through an algod node's REST API: no SDK, no indexer, no
API key.

- An NFD name is looked up in the NFD Registry application (760937186 on
  mainnet): its box `SHA-256("name/" + name)` holds the NFD's application id;
  NFDs from before those boxes are found through the V1 logic-signature
  account's local state.
- The NFD application's global state and boxes give its properties; the
  document is built as the specification's "DID Document Construction" says:
  the owner's Ed25519 key and its X25519 key-agreement key, verified Algorand
  accounts (`v.caAlgo`), keys from `u.keys`, the `#web`, `#profile`,
  `#deposit` and social-media services, and `alsoKnownAs`.
- An expired, unowned, for-sale or explicitly deactivated NFD resolves to a
  minimal document with `didDocumentMetadata.deactivated: true`.
- `did:nfd:<ALGORAND ADDRESS>` is reverse resolution: the address's key, and
  the NFDs the registry links to it in `alsoKnownAs`.
- did:nfd keeps no versions: `versionId` and `versionTime` are answered
  `featureNotSupported`.

The package is a port of TxnLab's reference driver,
[`TxnLab/nfd-did` v0.1.1](https://github.com/TxnLab/nfd-did/tree/80a71b84b82c06546b9fb06eb8d42582a99c9459)
(MIT; see [NOTICE](NOTICE)). Where the reference and the specification
disagree, the specification decides; [REFERENCE-MAP.md](REFERENCE-MAP.md) maps
every function to both and lists each difference.

```ts
import { Resolver } from "did-resolver";
import { getResolver } from "@thisdid/nfd-did-resolver";

const resolver = new Resolver(getResolver());
const result = await resolver.resolve("did:nfd:nfdomains.algo");
```

## Options

| `getResolver()` option | Environment variable | Default                                                     |
| ---------------------- | -------------------- | ----------------------------------------------------------- |
| `algodUrl`             | `NFD_ALGOD_URL`      | `https://mainnet-api.4160.nodely.dev` (Nodely's public node) |
| `algodToken`           | `NFD_ALGOD_TOKEN`    | none; sent as `X-Algo-API-Token` when set                   |
| `registryAppId`        | `NFD_REGISTRY_ID`    | `760937186` (mainnet)                                       |
| `timeoutMs`            | `NFD_TIMEOUT_MS`     | `6000`, per algod request                                   |
| `fetch`                | —                    | the global `fetch`, called unbound                          |
| `now`                  | —                    | `Date.now`, for the expiration check                        |

The ThisDID Worker reads the same variable names.

## Command line

```sh
node lib/bin.js did:nfd:nfdomains.algo
node lib/bin.js did:nfd:nfdomains.algo --accept application/did+json --compact
```

`thisdid-resolve-nfd --help` lists the options. Exit status: 0 resolved, 1
resolution error, 2 usage or configuration error.

## Errors

`invalidDid` for an identifier that is neither an NFD name nor a checksummed
uppercase Algorand address; `notFound` when the registry has no such NFD;
`internalError` for a failing algod node or inconsistent chain data (the
specification's "blockchain query failure"; never `notFound`);
`featureNotSupported` for `versionId` and `versionTime`;
`representationNotSupported` for an `accept` other than
`application/did+json` and `application/did+ld+json`.

## Tests

`pnpm test` runs offline. The golden vectors in `src/__tests__/__fixtures__/`
are algod answers and TxnLab's driver output (through
[Archon](https://resolver.archon.technology/1.0/identifiers)), captured within
seconds of each other on 2026-12-12: root and segment NFDs, one for sale, one
expired, reverse resolution with and without NFDs, and a name that does not
exist.
