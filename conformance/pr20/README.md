# ThisDID and the DID WG's draft DID URL dereferencing suite

The W3C DID Working Group's draft test suite for DID URL dereferencing is
[pull request #20](https://github.com/w3c/did-resolution-test-suite/pull/20) ("POC DID URL Dereferencing Test
Suite") in [w3c/did-resolution-test-suite](https://github.com/w3c/did-resolution-test-suite). Each implementation
reports its own results in the suite's format.

## How ThisDID runs it

`npm run conformance:pr20` ([run.test.ts](run.test.ts), with its own [vitest.config.ts](vitest.config.ts); not part of
`npm test`, because it fetches the suite's resources from GitHub Pages).

- **The code under test** is `dereferenceDidUrl` in [src/dereference.ts](../../src/dereference.ts), the function the
  MCP tool `dereference_did_url` runs: ThisDID's configuration of the
  [GoPlausible DID URL Dereferencer](https://github.com/GoPlausible/did-url-dereferencer) library
  (`vendor/did-url-dereferencer`), with the server-side fetch policy (https and public hosts only, 8 s per endpoint,
  20 s in all, 1 MiB, 16 endpoints, 3 redirects) and strict path checks.
- **What the suite asks for** is given as overrides, the only place it exists: a resolver for the `did:test` method
  that returns the suite's fixed resolution results, and handlers for its test types (`DIDCommMessaging`,
  `LinkedResource`, and in vectors 0.2.0 the test strategies of `fixtures/test-strategies.json`). Promotion and
  `relativeRef` follow each case's `configuration`; a case without one promotes nothing.
- **Nothing is copied.** The fixtures (vectors 0.1.0, PR #20's head
  [`6205e6e`](https://github.com/wip-abramson/did-resolution-test-suite/commit/6205e6ee238a1b9671d4bdaac587e9f78685815e),
  under the suite's BSD 3-Clause License), the suite's setup and its matching rules come from the dereferencer's own
  harnesses in the submodule (`conformance/pr20/` and `conformance/proposed/`).

ThisDID uses the GoPlausible DID URL Dereferencer as its library, so ThisDID's results and the dereferencer's are one
implementation of the algorithm in two deployments, not two independent implementations. The results file says so in its
`name`, "ThisDID (GoPlausible DID URL Dereferencer)", which the suite's report shows as the column title.

## Results

| Vectors | Source | Results | Outcome |
|---|---|---|---|
| 0.1.0 | the pinned fixtures (default run) | [implementations/thisdid.json](implementations/thisdid.json) | 15 of 25 pass, 1 skipped, 9 differ from the vectors; 0 differ from the current spec text |
| 0.2.0 | `PR20_SUITE=<the suite's did-url-dereferencing folder> PR20_OUT=<file>` | written to `PR20_OUT` | 43 of 43 pass (2026-12-15, against the proposed 0.2.0 vectors) |

The 9 differences in vectors 0.1.0 all write the `service` value with `%23` (`%23files`, `%23mirror`, `%23didcomm`,
and the absolute `did:test:deref%23files`). Since [w3c/did-resolution#410](https://github.com/w3c/did-resolution/pull/410)
the value is compared with the fragment of each service id, without `#`, so these values match no service:
`DEREFERENCING_ERROR_SERVICE_NOT_FOUND`, then the DID document
([§5.5](https://www.w3.org/TR/2026/CRD-did-resolution-1.0-20261130/#return-did-document-dereferencing-algorithm)).
The default run fails if any result differs from the outcome the current spec text gives
(`expected-crd.json` in the dereferencer's `conformance/pr20/`).
