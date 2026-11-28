# @thisdid/ens-did-resolver

A `did:ens` driver for the DIF
[`did-resolver`](https://github.com/decentralized-identity/did-resolver) interface — a **thin
standard wrapper**: ENS name resolution and DID document construction are performed entirely by
veramolabs' [`ens-did-resolver`](https://www.npmjs.com/package/ens-did-resolver), this package's
only runtime dependency (ethers-v5 providers, JSON-RPC over fetch).

## What the wrapper adds

- Explicit, validated network configuration — an unconfigured resolver **fails closed** instead
  of silently resolving against nothing (RPC endpoints with credentials belong in Worker
  secrets, mirroring the ethr driver's convention).
- The pinned DIF registry contract for uniform consumption alongside ThisDID's other drivers.

**Exit criteria (vendoring convention):** retired in favor of direct upstream use if
`ens-did-resolver` modernizes (ethers v6) and the configuration needs disappear.

## Usage

```ts
import { Resolver } from "did-resolver";
import { getResolver } from "@thisdid/ens-did-resolver";

const resolver = new Resolver(
  getResolver({
    networks: [
      {
        name: "mainnet",
        rpcUrl: "https://eth-mainnet.g.alchemy.com/v2",
        // an API key goes in a header, not in the URL
        rpcHeaders: { Authorization: "Bearer <key>" },
      },
    ],
  }),
);
const result = await resolver.resolve("did:ens:vitalik.eth");
```



## Command line

The package ships a standalone resolver command, `thisdid-resolve-ens`, that
needs nothing but Node 20+ — no resolver service, no Worker:

```sh
ETH_RPC_MAINNET_BASE_URL=https://eth-mainnet.g.alchemy.com/v2 \
ALCHEMY_API_KEY="$(cat ~/.config/alchemy/key)" \
  npx thisdid-resolve-ens did:ens:vitalik.eth
# from a checkout: node lib/bin.js <did>
```

The key is read from a file at the moment of use: it is never typed on the
command line and never part of a URL.

It prints the DIF resolution result as JSON on stdout and exits 0 when the
DID resolved, 1 when the resolver reported an error
(`didResolutionMetadata.error`), 2 on a usage or configuration error.
`--version-id <id>` and `--version-time <iso>` are passed through as
resolution options, `--compact` prints single-line JSON, `--help` prints the
full reference. Host options are read from the environment, under the same names the ThisDID
Worker uses, so one `.dev.vars` file drives both:

| Variable | Effect |
| --- | --- |
| `ETH_RPC_MAINNET_BASE_URL` | Alchemy URL for Ethereum mainnet, without the key (`https://eth-mainnet.g.alchemy.com/v2`) |
| `ALCHEMY_API_KEY` | sent to `ETH_RPC_MAINNET_BASE_URL` as an `Authorization: Bearer` header, never in the URL |
| `ENS_TIMEOUT_MS` | per-request bound in ms (`timeoutMs`) |

Both are required; without them the command exits 2. There is no variable for a
complete URL with the key in it.

## License

Apache-2.0
