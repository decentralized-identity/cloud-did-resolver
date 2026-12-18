import { afterEach, describe, expect, it, vi } from "vitest";
import { getResolver, uriRecordTarget } from "../resolver.js";

/** Live-captured RFC 3597 URI record for _key1._did.danubetech.com. */
const DANUBE_HEX =
  "\\# 60 00 64 00 0a 64 69 64 3a 6b 65 79 3a 7a 36 4d 6b 6a 76 42 6b 74 38 45 54 6e 78 58 47 42 46 50 53 47 67 59 4b 62 34 33 71 37 6f 4e 48 4c 58 38 42 69 59 53 50 63 58 56 47 36 67 59 36";
const DANUBE_TARGET =
  "did:key:z6MkjvBkt8ETnxXGBFPSGgYKb43q7oNHLX8BiYSPcXVG6gY6";
const DID = "did:dns:danubetech.com";
// The did:dns spec's Read text (owner, 2026-12-15): a method's id is
// <did>#<id>, <id> the record name's label (_key1 → key1); its material is the
// did:key's signature method.
const ED_MULTIBASE = DANUBE_TARGET.slice("did:key:".length);

const resolve = (did: string, accept?: string) =>
  getResolver({ dohUrl: "https://doh.test/dns-query" }).dns(
    did,
    null as never,
    null as never,
    accept ? { accept } : {},
  );

/** A DoH stub answering _key1._did.danubetech.com with the live record. */
const danubeDoh = () =>
  vi.fn(async (input: RequestInfo | URL) => {
    const name = new URL(String(input)).searchParams.get("name");
    if (name === "_key1._did.danubetech.com") {
      return Response.json({
        Status: 0,
        Answer: [{ name, type: 256, TTL: 86400, data: DANUBE_HEX }],
      });
    }
    return Response.json({ Status: 0 });
  });

afterEach(() => vi.unstubAllGlobals());

describe("uriRecordTarget", () => {
  it("decodes RFC 3597 generic wire format", () => {
    expect(uriRecordTarget(DANUBE_HEX)).toBe(DANUBE_TARGET);
  });
  it("parses presentation format", () => {
    expect(uriRecordTarget('100 10 "did:key:zTest"')).toBe("did:key:zTest");
  });
  it("returns undefined for garbage", () => {
    expect(uriRecordTarget("\\# 2 00")).toBeUndefined();
    expect(uriRecordTarget("nonsense")).toBeUndefined();
  });
});

describe("did:dns DIF driver", () => {
  it("resolves sequential key records with offline did:key recursion", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const name = url.searchParams.get("name");
        if (name === "_key1._did.danubetech.com") {
          return Response.json({
            Status: 0,
            Answer: [{ name, type: 256, TTL: 86400, data: DANUBE_HEX }],
          });
        }
        return Response.json({ Status: 0 }); // NODATA → stop
      }),
    );
    const result = await resolve(DID);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    // One method per record: the did:key's signature method, renamed by the
    // record's label; authentication and assertionMethod hold it. The X25519
    // key-agreement key and the other relationships are not copied.
    expect(result.didDocument).toEqual({
      id: DID,
      verificationMethod: [
        {
          id: `${DID}#key1`,
          controller: DID,
          type: "Multikey",
          publicKeyMultibase: ED_MULTIBASE,
        },
      ],
      authentication: [`${DID}#key1`],
      assertionMethod: [`${DID}#key1`],
    });
  });

  it("names each record's method by its label: #key1, #key2", async () => {
    const SECOND = "did:key:zQ3shbgnTGcgBpXPdBjDur3ATMDWhS7aPs6FRFkWR19Lb9Zwz";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const name = new URL(String(input)).searchParams.get("name");
        if (name === "_key1._did.danubetech.com") {
          return Response.json({
            Status: 0,
            Answer: [{ name, type: 256, data: DANUBE_HEX }],
          });
        }
        if (name === "_key2._did.danubetech.com") {
          return Response.json({
            Status: 0,
            Answer: [{ name, type: 256, data: `10 1 "${SECOND}"` }],
          });
        }
        return Response.json({ Status: 0 });
      }),
    );
    const doc = (await resolve(DID)).didDocument;
    expect(doc?.verificationMethod?.map((vm) => vm.id)).toEqual([
      `${DID}#key1`,
      `${DID}#key2`,
    ]);
    expect(doc?.verificationMethod?.[1]?.publicKeyMultibase).toBe(
      SECOND.slice("did:key:".length),
    );
    expect(doc?.authentication).toEqual([`${DID}#key1`, `${DID}#key2`]);
    expect(doc?.assertionMethod).toEqual([`${DID}#key1`, `${DID}#key2`]);
  });

  it("serves application/did+json: no @context, Multikey methods (owner, 2026-12-15)", async () => {
    for (const accept of [undefined, "application/did+json"]) {
      vi.stubGlobal("fetch", danubeDoh());
      const result = await resolve(DID, accept);
      expect(result.didResolutionMetadata.error).toBeUndefined();
      expect(result.didResolutionMetadata.contentType).toBe(
        "application/did+json",
      );
      expect(result.didDocument?.["@context"]).toBeUndefined();
      expect(
        result.didDocument?.verificationMethod?.map((vm) => vm.type),
      ).toEqual(["Multikey"]);
    }
  });

  it("refuses application/did+ld+json before any DNS lookup (owner, 2026-12-15)", async () => {
    const fetchMock = danubeDoh();
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolve(DID, "application/did+ld+json");
    expect(result.didResolutionMetadata.error).toBe(
      "representationNotSupported",
    );
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
    // An invalid DID is still invalidDid first.
    expect(
      (await resolve("did:dns:not_a_domain", "application/did+ld+json"))
        .didResolutionMetadata.error,
    ).toBe("invalidDid");
  });

  it("resolves an existing domain without key records to a document with only its id (Read step 4)", async () => {
    const fetchMock = vi.fn(async () => Response.json({ Status: 0 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolve("did:dns:nokeys.example");
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didDocument).toEqual({ id: "did:dns:nokeys.example" });
    // The existence check asks for the domain itself.
    expect(
      fetchMock.mock.calls.some((call) =>
        String((call as unknown[])[0]).includes("name=nokeys.example&type=SOA"),
      ),
    ).toBe(true);
  });

  it("answers notFound only when the domain does not exist (NXDOMAIN), networkError on SERVFAIL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ Status: 3 })),
    );
    expect(
      (await resolve("did:dns:missing.example")).didResolutionMetadata.error,
    ).toBe("notFound");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ Status: 2 })),
    );
    expect(
      (await resolve("did:dns:broken.example")).didResolutionMetadata.error,
    ).toBe("networkError");
  });

  it("rejects an oversized DoH response before parsing it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[".repeat(300 * 1024))),
    );
    const result = await resolve("did:dns:oversized.example");
    expect(result.didResolutionMetadata.error).toBe("networkError");
    expect(result.didResolutionMetadata.message).toContain("size bound");
  });

  it("skips non-did:key targets and rejects invalid domains offline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const name = new URL(String(input)).searchParams.get("name");
        return Response.json(
          name === "_key1._did.other.example"
            ? {
                Status: 0,
                Answer: [
                  { name, type: 256, data: '10 1 "https://not-a-did.example"' },
                ],
              }
            : { Status: 0 },
        );
      }),
    );
    // The domain exists and has no did:key record: a document with only its id.
    expect((await resolve("did:dns:other.example")).didDocument).toEqual({
      id: "did:dns:other.example",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(
      (await resolve("did:dns:not_a_domain!")).didResolutionMetadata.error,
    ).toBe("invalidDid");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
