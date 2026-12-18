# @thisdid/dns-did-resolver

A `did:dns` driver for the DIF
[`did-resolver`](https://github.com/decentralized-identity/did-resolver) interface — a clean-room
implementation of the
[did:dns method specification](https://danubetech.github.io/did-method-dns/) over
**DNS-over-HTTPS**. Where the specification's Read text and its example disagree, it follows the
text (2026-12-15):

1. Query URI records at `_key1._did.<domain>`, `_key2._did.<domain>`, … sequentially until a
   name yields no record (bounded by `maxKeys`, default 10). The specification does not say how
   record names are found; this is the reference (Java) Universal Resolver driver's convention.
2. Each record whose target is a `did:key` DID makes one verification method: the did:key is
   resolved **deterministically offline** via `key-did-resolver` (the only network I/O is the DoH
   lookup itself), and its signature verification method is copied with `id` `<did>#<id>`, where
   `<id>` is the record name's label (`key1`), and `controller` the input DID. Other records are
   ignored.
3. `authentication` and `assertionMethod` hold each method's id. (The specification's example
   uses the did:key fragment as the id, copies the X25519 key-agreement key too and lists every
   relationship; its text does not.)
4. `notFound` only when the domain name does not exist (NXDOMAIN); an existing domain without
   matching records resolves to a document with only its `id`.
5. Only `application/did+json` is served (no `@context`): the methods are did:key `Multikey`
   methods, whose JSON-LD context (`https://www.w3.org/ns/did/v1.1`, named by the did:key
   specification) does not resolve yet, so `application/did+ld+json` answers
   `representationNotSupported`, as for did:key.

Both URI record encodings are handled: presentation format (`100 10 "did:key:…"`) and the
RFC 3597 generic wire format Cloudflare DoH returns for the URI type.

**Exit criteria (vendoring convention):** retired if a maintained TypeScript did:dns driver
appears in the ecosystem (only the Java reference driver exists today).

## Usage

```ts
import { Resolver } from "did-resolver";
import { getResolver } from "@thisdid/dns-did-resolver";

const resolver = new Resolver(getResolver()); // Cloudflare DoH by default
const result = await resolver.resolve("did:dns:danubetech.com");
```

Options: `dohUrl` (default `https://cloudflare-dns.com/dns-query`), `timeoutMs` (default 6000),
`maxKeys` (default 10).


## Command line

The package ships a standalone resolver command, `thisdid-resolve-dns`, that
needs nothing but Node 20+ — no resolver service, no Worker:

```sh
npx thisdid-resolve-dns did:dns:danubetech.com
# from a checkout: node lib/bin.js <did>
```

It prints the DIF resolution result as JSON on stdout and exits 0 when the
DID resolved, 1 when the resolver reported an error
(`didResolutionMetadata.error`), 2 on a usage or configuration error.
`--version-id <id>` and `--version-time <iso>` are passed through as
resolution options, `--compact` prints single-line JSON, `--help` prints the
full reference. Host options are read from the environment, under the same names the ThisDID
Worker uses, so one `.dev.vars` file drives both:

| Variable | Effect |
| --- | --- |
| `DOH_URL` | DNS-over-HTTPS JSON endpoint (`dohUrl`; default: Cloudflare's) |
| `DNS_TIMEOUT_MS` | per-request bound in ms (`timeoutMs`) |
| `DNS_MAX_KEYS` | bound on the `_keyN` records walked (`maxKeys`) |

## License

Apache-2.0
