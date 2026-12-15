/**
 * ThisDID's run of the W3C DID WG's draft DID URL dereferencing suite,
 * w3c/did-resolution-test-suite PR #20 (plan §11.3): `npm run conformance:pr20`.
 *
 * Every case goes through the code the MCP tool `dereference_did_url` runs,
 * `dereferenceDidUrl` in src/dereference.ts: ThisDID's configuration of the
 * GoPlausible DID URL Dereferencer library (vendor/did-url-dereferencer), with
 * the server-side fetch policy of plan §10 and strict path checks.
 *
 * The suite's README asks each implementation for a did:test resolver that
 * returns its fixed resolution results, and for handlers for its test types.
 * They are given here as overrides, the only place they exist (decision D3).
 * Promotion and relativeRef follow each case's `configuration`, as the
 * suite's README says; a case without one promotes nothing.
 *
 * The suite's setup and matching rules come from the dereferencer's own
 * harnesses (conformance/pr20 and conformance/proposed in the submodule), so
 * nothing is copied here.
 *
 * - Default: vectors 0.1.0, the fixtures pinned in the submodule (PR #20's
 *   head, 6205e6e). Writes implementations/thisdid.json, and checks every
 *   result against the outcome the current spec text gives (expected-crd.json).
 * - PR20_SUITE=<a suite's did-url-dereferencing folder> PR20_OUT=<file>: runs
 *   that folder's vectors (0.2.0, for example) and writes the results file to
 *   PR20_OUT, for the suite's own checker to score.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  functionResolver,
  type DereferenceOptions,
  type DidResolutionResult,
} from "@thisdid/did-url-dereferencer";
import { dereferenceDidUrl } from "../../src/dereference";
import type { Env } from "../../src/types";
import * as pr20 from "../../vendor/did-url-dereferencer/conformance/pr20/harness.ts";
import { testStrategies } from "../../vendor/did-url-dereferencer/conformance/proposed/harness.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..", "..");
const PINNED = join(ROOT, "vendor/did-url-dereferencer/conformance/pr20");
const HARNESS =
  "https://github.com/decentralized-identity/cloud-did-resolver/blob/main/conformance/pr20/run.test.ts";

interface Case {
  id: string;
  didUrl: string;
  expected: unknown;
  configuration?: {
    promote?: string[];
    relativeRef?: boolean;
    omitHandlers?: string[];
  };
}

type Json = Record<string, unknown>;

const suiteDir = process.env.PR20_SUITE;
const load = (dir: string, name: string): Json =>
  JSON.parse(readFileSync(join(dir, "fixtures", name), "utf8")) as Json;

/** The suite's did:test resolver, for a suite folder of any version. */
function fixtureResolver(dir: string) {
  const found = load(dir, "did-resolution-result.json");
  const notFound = load(dir, "did-resolution-result-not-found.json");
  const others = existsSync(join(dir, "fixtures/did-resolution-results.json"))
    ? load(dir, "did-resolution-results.json")
    : {};
  const same = (a: Json, b: Record<string, string>) =>
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => b[k] === v);
  return functionResolver((did, options) => {
    if (did === "did:test:deref")
      return found as unknown as DidResolutionResult;
    const entry = others[did] as
      | {
          result: Json;
          byResolutionOptions?: Array<{
            resolutionOptions: Json;
            result: Json;
          }>;
        }
      | undefined;
    if (!entry) return notFound as unknown as DidResolutionResult;
    const variant = entry.byResolutionOptions?.find((v) =>
      same(v.resolutionOptions, options),
    );
    return (variant ?? entry).result as unknown as DidResolutionResult;
  }, "did:test fixture resolver (the suite's README, step 1)");
}

/** The suite's test resolver, strategies and handlers. */
function suiteSetup(): Pick<
  DereferenceOptions,
  "resolvers" | "strategies" | "handlers"
> {
  if (!suiteDir) return pr20.suiteOptions() as ReturnType<typeof suiteSetup>;
  const extra = existsSync(join(suiteDir, "fixtures/test-strategies.json"))
    ? load(suiteDir, "test-strategies.json")
    : {};
  const table = (key: string) => (extra[key] ?? {}) as Record<string, string>;
  const { strategies, handlers } = testStrategies({
    testStrategies: {
      serviceTypes: {
        ...table("serviceTypes"),
        DIDCommMessaging: "DIDCommMessaging",
      },
      secondaryTypes: {
        ...table("secondaryTypes"),
        LinkedResource: "LinkedResource",
      },
      documentProperties: table("documentProperties"),
      methods: table("methods"),
      queryParameters: table("queryParameters"),
      didDocumentMetadata: table("didDocumentMetadata"),
    },
  });
  return {
    resolvers: { byMethod: { test: fixtureResolver(suiteDir) } },
    strategies,
    handlers,
  };
}

it("runs the suite's vectors through ThisDID's dereferencing", async () => {
  const dir = suiteDir ?? PINNED;
  const { version, cases } = load(dir, "did-urls.json") as unknown as {
    version: string;
    cases: Case[];
  };
  const setup = suiteSetup();
  const env = {} as Env;
  const results: Record<string, pr20.SuiteResult> = {};
  for (const c of cases) {
    const config = c.configuration ?? {};
    const handlers = { ...setup.handlers };
    for (const name of config.omitHandlers ?? []) delete handlers[name];
    const outcome = await dereferenceDidUrl(
      env,
      {
        didUrl: c.didUrl,
        promote: config.promote ?? [],
        ...(config.relativeRef !== undefined
          ? { relativeRef: config.relativeRef }
          : {}),
      },
      { ...setup, handlers },
    );
    results[c.id] = pr20.toSuiteResult(outcome);
  }

  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  const report = {
    // The library is named too: ThisDID runs the GoPlausible DID URL
    // Dereferencer, so the two results files are one implementation.
    name: "ThisDID (GoPlausible DID URL Dereferencer)",
    implementationVersion: pkg.version,
    vectorsVersion: version,
    date: new Date().toISOString(),
    harness: HARNESS,
    results,
  };
  const out = suiteDir
    ? process.env.PR20_OUT
    : join(HERE, "implementations/thisdid.json");
  expect(out, "PR20_OUT names the results file").toBeTruthy();
  writeFileSync(out!, JSON.stringify(report, null, 2) + "\n");
  if (suiteDir) return;

  // Vectors 0.1.0: every result is the outcome the current spec text gives.
  const crd = JSON.parse(
    readFileSync(join(PINNED, "expected-crd.json"), "utf8"),
  ) as { expected: Record<string, unknown> };
  const differFromSpec = cases
    .filter((c) => !pr20.matches(results[c.id]!, crd.expected[c.id]))
    .map((c) => c.id);
  const skipped = cases.filter((c) => c.expected === null).length;
  const differFromVectors = cases
    .filter((c) => c.expected !== null)
    .filter((c) => !pr20.matches(results[c.id]!, c.expected))
    .map((c) => c.id);
  console.log(
    `vectors ${version}: ${cases.length - skipped - differFromVectors.length} pass, ${skipped} skipped, ` +
      `${differFromVectors.length} differ from the vectors (${differFromVectors.join(", ")}); ` +
      `${differFromSpec.length} differ from the current spec text`,
  );
  expect(differFromSpec).toEqual([]);
});
