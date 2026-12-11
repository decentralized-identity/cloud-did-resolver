# @thisdid/iden3-did-resolver

A `did:iden3` **and** `did:polygonid` resolver for the DIF
[`did-resolver`](https://github.com/decentralized-identity/did-resolver) interface — a clean-room
driver that reads the [iden3 State contract](https://github.com/iden3/contracts) directly over EVM
JSON-RPC (`eth_call`), replacing the heavyweight js-sdk path. Sole dependency: `@noble/hashes`.

## What it implements

- **Identifier decoding** per go-iden3-core: 31-byte base58 ID with a little-endian uint16
  checksum; **ID type-byte enforcement** (`DIDMethodByte`: iden3 = 0x01, polygonid = 0x02, plus
  the blockchain/network byte map) — an identifier whose typing disagrees with its DID method or
  network is `invalidDid`, matching the reference core.
- **Three `eth_call`s (two round-trips)** against the State contract: `getStateInfoById`,
  `getGISTProof` (71-word static struct, trailing-zero siblings trimmed), `getGISTRootInfo`. The state
  record must be the identity's (as the reference driver checks) and the root record the proof's.
  A non-existence proof with an auxiliary leaf carries it as `node_aux` (go-merkletree-sql's JSON).
- **Encoding rules validated live before implementation**: IDs convert to uint256
  **little-endian** (big-endian reverts "Identity does not exist"); state/root hashes render as
  **little-endian hex**. Unpublished identities resolve with `published: false`, never an error.
- **The `state` resolution option** (the [did:iden3 specification](https://github.com/iden3/did-iden3/blob/826431b0dd/did-iden3-method.md),
  "Resolve" 5.2, as iden3's [reference driver](https://github.com/iden3/driver-did-iden3) implements
  it): one `getStateInfoByIdAndState` call, the record checked to be the identity's, and a document
  with `info` and no `global` part. The value is 64 hex digits, little-endian, written as the
  document's `info.state` (an optional `0x` is accepted); anything else is `invalidOptions`. A state
  the contract does not hold for the identity is `notFound`, unless it is the identity's own genesis
  state, which need not be published and resolves `published: false`.
- **The `gist` resolution option** (5.3): `getGISTProofByRoot` and `getGISTRootInfo` give that
  root's record and the identity's proof under it; when the proof is of existence, the state it
  holds is read as for `state`. The value is 64 hex digits, little-endian, written as the
  document's `global.root`. A root the contract does not hold is `notFound`; an identity absent
  from it resolves `published: false` with the non-existence proof. `state` and `gist` together are
  `invalidOptions`, as the reference refuses them. did:iden3 defines no `versionId` or
  `versionTime`: both are `featureNotSupported`, never the latest state.
- The document carries a keyless `Iden3StateInfo2023` verification method, in the shape of the
  specification's examples and the reference driver. An **Ethereum-controlled identity** (genesis
  starting with 7 zero bytes, go-iden3-core `EthAddressFromID`) also gets an
  `EcdsaSecp256k1RecoveryMethod2020` method, `#ethereum-based-id`, whose `blockchainAccountId` is
  `eip155:<chain>:<address>` in EIP-55 case, as CAIP-10's eip155 profile asks (spec 6.2). (The
  mother Worker's probation comparator has a matching state-material extractor, so two documents
  with different states can never verify as a match.)

Supported networks (built-in State-contract map, extensible per network): `polygon:main`
(`0x624ce98D2d27b20b8f8d521723Df8fC4db71D79D`, chain 137) and `polygon:amoy`
(`0x1a4cC30f2aA0377b0c3bc9848766D90cb4404124`, chain 80002). RPC URLs are injected via
`getResolver({ networks })` (the ThisDID workers build them from
`IDEN3_RPC_POLYGON_{MAIN,AMOY}_BASE_URL` / `POLYGONID_RPC_POLYGON_{MAIN,AMOY}_BASE_URL` and send
`ALCHEMY_API_KEY` as a header). A network's optional `rpcHeaders` are sent with
every request to its `rpcUrl`, so an API key can travel as `Authorization: Bearer <key>` instead
of inside the URL.

## Trust model and fail-closed behavior

The RPC endpoint is trusted for `eth_call` results (standard for on-chain resolvers); responses
are size-bounded and ABI-decoded defensively. An unconfigured network returns `notConfigured` —
resolving without chain access could misreport rotated or revoked identity state. Malformed
identifiers (checksum, type bytes, network bytes) are rejected offline as `invalidDid`.


## Command line

The package ships a standalone resolver command, `thisdid-resolve-iden3`, that
needs nothing but Node 20+ — no resolver service, no Worker:

```sh
IDEN3_RPC_POLYGON_AMOY_BASE_URL=https://polygon-amoy.g.alchemy.com/v2 \
ALCHEMY_API_KEY="$(cat ~/.config/alchemy/key)" \
  npx thisdid-resolve-iden3 did:iden3:polygon:amoy:xC8VZLUUfo5p9DWUawReh7QSstmYN6zR7qsQhQCsw
# from a checkout: node lib/bin.js <did>
```

The key is read from a file at the moment of use: it is never typed on the
command line and never part of a URL.

It prints the DIF resolution result as JSON on stdout and exits 0 when the
DID resolved, 1 when the resolver reported an error
(`didResolutionMetadata.error`), 2 on a usage or configuration error.
`--state <hex>` resolves at a committed identity state and `--gist <hex>` under a GIST root;
`--version-id <id>` and
`--version-time <iso>` are passed through as resolution options (did:iden3 defines neither, so
they are answered `featureNotSupported`), `--compact` prints single-line JSON, `--help` prints the
full reference. Host options are read from the environment, under the same names the ThisDID
Worker uses, so one `.dev.vars` file drives both:

| Variable | Effect |
| --- | --- |
| `IDEN3_RPC_POLYGON_MAIN_BASE_URL` | Alchemy URL for Polygon mainnet, without the key (`networks["polygon:main"]`) |
| `IDEN3_RPC_POLYGON_AMOY_BASE_URL` | Alchemy URL for Polygon Amoy, without the key (`networks["polygon:amoy"]`) |
| `ALCHEMY_API_KEY` | sent to the `*_BASE_URL` endpoints as an `Authorization: Bearer` header, never in the URL |
| `POLYGONID_RPC_POLYGON_*` | accepted as aliases of the `IDEN3_*` variables (the `IDEN3_*` value wins) |
| `IDEN3_TIMEOUT_MS` | per-request bound in ms (`timeoutMs`) |

A network without an endpoint reports `notConfigured` rather than guessing a public RPC.

## Test provenance

Fixtures are raw `eth_call` returns captured live on Amoy together with Archon's document for
`did:iden3:polygon:amoy:xC8VZLUUfo5p9DWUawReh7QSstmYN6zR7qsQhQCsw` captured the same moment —
the suite reproduces the reference document **byte-for-byte**. The polygonid tests cover the
Privado docs' mainnet issuer DID (type bytes `[0x02, 0x11]`, unpublished → `published: false`).

## Exit criteria

Retire this package if the iden3/Privado teams publish a lightweight, workerd-compatible DIF
driver (the current js-sdk path is 21+ MB); the State contract remains the source of truth.
