# Reference map — @thisdid/nfd-did-resolver ⇔ did:nfd specification and TxnLab's driver

| Reference point          | What it is                                                                                                                                                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normative target         | The did:nfd method specification, [`DID_NFD_METHOD_SPEC.md`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md) version 1.0 (Draft, updated 2026-03-04), at the tag below.                                |
| Port source              | [`TxnLab/nfd-did` tag `v0.1.1`](https://github.com/TxnLab/nfd-did/tree/80a71b84b82c06546b9fb06eb8d42582a99c9459) (`80a71b8`, MIT), the version the DIF Universal Resolver runs (`txnlab/did-nfd-resolver:0.1.1`). `main` (`cd0ab4b`) adds only the removal of unused CoreDNS code. |
| Behavioral-parity target | TxnLab's driver behind [Archon](https://resolver.archon.technology/1.0/identifiers): the golden vectors in `src/__tests__/__fixtures__/` were captured from it and from algod within seconds, on 2026-12-12 at 15:22 UTC.                                                |

Line numbers refer to the pinned commit. `R` is
`https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459`.

## Function map

| This package (`src/resolver.ts`)                      | Reference                                                                                                                                                       | Specification                                                                                                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NFD_NAME`, `decodeAddress`                           | [`validNFD`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L38), `parseDID`, `parseAddressDID` (`types.DecodeAddress`)                                      | [5.1, 5.2, Constraints](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L143-L185)              |
| `findAppId`, `lookupLsigAddress`                      | [`FindNFDAppIDByName`, `getLookupLSIG`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L178-L209)        | [7.1 step 2](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L318-L321)                          |
| `fetchProperties`, `matchesFilter`, `PROPERTY_FILTER` | [`FetchNfdDidVals`, `FetchNFD`, `GetApplicationBoxes`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L117-L263) | [7.1 step 3](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L323-L329)                          |
| `decodeProperties`, `mergeSplitProperties`            | [`FetchAllStateAsNFDProperties`, `MergeNFDProperties`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L452-L564) | [9 NFD Property Mapping](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L623-L679)             |
| `isExpired`, `isOwned`, `versionAtLeast`              | [`IsNFdExpired`, `IsNfdOwned`, `IsContractVersionAtLeast`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L567-L605) | [7.1 step 4, 8.4](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L591-L602)                     |
| `buildDocument`                                       | [`buildResolutionResult`, `buildProfileService`, `buildDepositService`, `buildSocialMediaServices`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L117-L443) | [7.1 steps 5–15](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L341-L409)                      |
| `ed25519Multibase`, `x25519Multibase`, `encodeAddress` | [`keys.go`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/keys.go#L26-L100)                                     | [10.2, 10.3](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L802-L857)                          |
| `resolveAddress`, `applicationAddress`                | [`resolveAddressDID`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L458-L530), [`FindNFDsByAddress`](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L295-L333) | [8.5](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L604-L620)                                  |

## Where this package differs from the reference

Each is a place where the reference and the specification disagree, or where
the reference's behaviour is accidental; the golden tests apply the first
three as normalisations of the reference's output.

1. **No `blockchainAccountId`.** The specification's construction lists `id`,
   `type`, `controller` and `publicKeyMultibase` for the owner key and the
   verified accounts ([7.1 steps 5 and 7](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L341-L364)),
   and its [example](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L424-L437)
   has none. The reference adds the bare address
   ([L172](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L172),
   [L211](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L211),
   [L484](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L484)).
2. **An empty `alsoKnownAs` for an address without NFDs** (8.5, ["Empty
   result"](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L614)).
   The reference leaves the member out
   ([L510](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/did/resolver.go#L510-L516)).
3. **Text as UTF-8.** Archon returned a non-ASCII profile text (patrick.algo's
   `bio`) as its UTF-8 bytes read as Latin-1 ("RÃ©ti"); the bytes on chain are
   valid UTF-8 ("Réti"), which this package returns. The fault is between the
   driver and Archon's answer, not in the driver's logic.
4. **`u.controller` also controls the owner key**, as
   [7.1 step 5](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L347)
   says ("the DID itself (or the value of `u.controller` if set)"); the
   reference always writes the DID there.
5. **A failing node is never `notFound`.** The reference falls back to the V1
   name lookup after any error reading the V2 registry box
   ([fetch.go L181](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L181)),
   so an unreachable node can end in `notFound` when the V1 account does not
   exist. Here only a 404 leads to the V1 lookup; anything else is
   `internalError`, the specification's code for "blockchain query failure"
   ([8.2](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L577)).
6. **Reverse resolution does not hide failures.** The reference skips an NFD
   application it cannot read
   ([fetch.go L320](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L320)),
   which can return an incomplete `alsoKnownAs` as a success. Here only a
   deleted application (404) is skipped; any other failure is `internalError`.
7. **`u.keys` and `u.service` entries keep their members.** The reference
   decodes them into Go structs, which keep `id`, `type`, `controller`,
   `publicKeyMultibase`, `blockchainAccountId` (and always write
   `publicKeyMultibase`, empty when absent) and `id`, `type`,
   `serviceEndpoint`. Steps 8 and 9 call them `VerificationMethod` and
   `Service` objects; DID Core's members, such as `publicKeyJwk`, are kept
   here. An entry that is not an object, or whose `id`, `type` (and for keys
   `controller`, `publicKeyMultibase`, `blockchainAccountId`) is not a string,
   drops the whole list, as a failed Go unmarshal does.
8. **Boxes in name order.** The reference processes boxes in Go map order
   ([fetch.go L521](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/internal/nfd/fetch.go#L521)),
   so the order of verified accounts spread over several `v.caAlgo.N.as` boxes
   is not fixed; here `v.caAlgo.0.as` comes before `v.caAlgo.1.as`.
9. **Content type.** Without an `accept` option the document, which carries
   `@context`, is labelled `application/did+ld+json`; `application/did+json`
   removes `@context` and `application/did+ld+json` keeps it (ThisDID's
   representation rule, `src/representation.ts`). Specification 8.2 names
   `application/did+json` the default.
10. **No cache, no timing metadata.** Each resolution reads the chain;
    `didResolutionMetadata` carries the `contentType` only. `versionId` and
    `versionTime` are `featureNotSupported`
    ([8.3: "No explicit versioning"](https://github.com/TxnLab/nfd-did/blob/80a71b84b82c06546b9fb06eb8d42582a99c9459/docs/DID_NFD_METHOD_SPEC.md?plain=1#L589)).

## Checked live on 2026-12-12

- Nine DIDs against the reference at Archon: three root NFDs, a segment
  (`retipool2.nfdomains.algo`), one for sale (`darthalgo.algo`), one expired
  (`botuniverse.algo`, at 13:46 UTC that day), reverse resolution with and
  without NFDs, and a name that does not exist. Equal apart from 1–3 above.
- The V1 logic-signature address for `nfdomains.algo`, `patrick.algo` and
  `test.algo`: each account's registry local state holds the NFD's `i.appid`.
- The application address of 763844423: the account holds the NFD's 10 boxes.
