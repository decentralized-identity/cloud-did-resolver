/**
 * Contract tests for the upstream adapter — guarantees G1 and G5 of Phase 1
 * step 0. Each fixture is a live response captured on 2026-12-11 from one of
 * the four upstreams (none follows DID Resolution v1.0 in full); replaying it
 * through fetchUpstream pins what ThisDID makes of it. A change in an
 * upstream's dialect then shows up as a new fixture with a failing
 * expectation here, never as a silent change of meaning.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fixtures from "./__fixtures__/upstream-responses-2026-12-11.json";
import { fetchUpstream } from "./upstream";

interface Fixture {
  name: string;
  provider: string;
  did: string;
  status: number;
  contentType: string;
  body: string;
}

type Expected =
  { ok: true; deactivated?: boolean } | { ok: false; error: string };

const EXPECTED: Record<string, Expected> = {
  // DIF Universal Resolver shapes (Archon, Godiddy): short-name error types,
  // a deactivated DID keeps its document.
  "archon-valid": { ok: true },
  "archon-notFound": { ok: false, error: "notFound" },
  "archon-deactivated": { ok: true, deactivated: true },
  // A DID URL is dereferenced or refused, never resolved: no answer about the DID.
  "archon-didUrl": { ok: false, error: "upstreamError" },
  // Archon's did:cid Gatekeeper: always 200, string codes, `didDocument: {}`.
  "archon-gatekeeper-notFound": { ok: false, error: "notFound" },
  "archon-gatekeeper-invalidDid": { ok: false, error: "invalidDid" },
  "godiddy-valid": { ok: true },
  "godiddy-notFound": { ok: false, error: "notFound" },
  "godiddy-deactivated": { ok: true, deactivated: true },
  // An invalid option gives 500 INTERNAL_ERROR: a failure, never an answer.
  "godiddy-badVersionTime": { ok: false, error: "internalError" },
  // The free-tier limit is a 403, read as throttling (G5).
  "godiddy-bogusVersionId": { ok: false, error: "rateLimited" },
  "godiddy-didUrl": { ok: false, error: "upstreamError" },
  // OYD: `{"error":"not found"}` with 404 for every failure. ThisDID sends it
  // only syntactically valid did:oyd DIDs, so its 404 can only mean "absent".
  "oyd-valid": { ok: true },
  "oyd-notFound": { ok: false, error: "notFound" },
  "oyd-invalid": { ok: false, error: "notFound" },
  // GoPlausible: v1.0 error objects with URL types for did:algo; a 502
  // `upstream_failed` for anything it does not serve.
  "goplausible-valid": { ok: true },
  "goplausible-notFound": { ok: false, error: "invalidDid" },
  "goplausible-invalid": { ok: false, error: "upstreamError" },
};

afterEach(() => vi.unstubAllGlobals());

function replay(f: Fixture) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(f.body, {
          status: f.status,
          headers: { "content-type": f.contentType },
        }),
    ),
  );
}

describe("upstream responses captured 2026-12-11", () => {
  const responses = (fixtures as { responses: Fixture[] }).responses;

  it("has an expectation for every fixture", () => {
    expect(responses.map((f) => f.name).sort()).toEqual(
      Object.keys(EXPECTED).sort(),
    );
  });

  for (const f of responses) {
    it(`${f.name} (${f.status})`, async () => {
      replay(f);
      const result = await fetchUpstream(
        f.did,
        "https://upstream.test/1.0/identifiers",
        undefined,
        undefined,
        f.provider,
      );
      const expected = EXPECTED[f.name];
      expect(result.ok).toBe(expected.ok);
      if (result.ok && expected.ok) {
        expect(result.result.didDocument?.id).toBe(f.did);
        expect(result.result.didDocumentMetadata.deactivated === true).toBe(
          expected.deactivated === true,
        );
      }
      if (!result.ok && !expected.ok) {
        expect(result.failure.error).toBe(expected.error);
      }
    });
  }

  it("reads Godiddy's 403 as throttling only for Godiddy", async () => {
    const quota = responses.find((f) => f.name === "godiddy-bogusVersionId")!;
    replay(quota);
    const elsewhere = await fetchUpstream(
      quota.did,
      "https://upstream.test",
      undefined,
      undefined,
      "archon",
    );
    expect(elsewhere.ok).toBe(false);
    if (!elsewhere.ok) expect(elsewhere.failure.error).toBe("upstreamError");
  });
});

describe("registered upstream error codes (G5)", () => {
  it("turns an unregistered code into a transport failure and keeps the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: { error: "internalServerError" },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 500 },
        ),
      ),
    );
    const result = await fetchUpstream("did:ebsi:zTest", "https://u.test");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.error).toBe("upstreamError");
      expect(result.failure.metadata?.upstreamCode).toBe("internalServerError");
    }
  });

  it("keeps a registered code as the answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            didResolutionMetadata: {
              error: { type: "https://www.w3.org/ns/did#INVALID_DID_DOCUMENT" },
            },
            didDocument: null,
            didDocumentMetadata: {},
          },
          { status: 500 },
        ),
      ),
    );
    const result = await fetchUpstream("did:ebsi:zTest", "https://u.test");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.error).toBe("invalidDidDocument");
  });

  it("refuses an answer whose document is another DID's (DID Resolution §4: id MUST equal the DID resolved)", async () => {
    for (const id of ["did:ebsi:zOther", undefined]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({
            didResolutionMetadata: {},
            didDocument: id === undefined ? { verificationMethod: [] } : { id },
            didDocumentMetadata: {},
          }),
        ),
      );
      const result = await fetchUpstream("did:ebsi:zTest", "https://u.test");
      expect(result.ok, String(id)).toBe(false);
      if (!result.ok) expect(result.failure.error).toBe("invalidDidDocument");
    }
  });
});
