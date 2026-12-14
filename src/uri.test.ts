/** RFC 3986 syntax and DID Core §3.2.2 relative DID URLs (src/uri.ts). */
import { describe, expect, it } from "vitest";
import { isUri, resolveAgainstDid } from "./uri";

const DID = "did:example:123";

describe("isUri (RFC 3986 §3, the URI rule)", () => {
  it.each([
    "https://identity.foundation",
    "https://identity.foundation/",
    "https://user:pw@example.com:8443/a/b?c=d#e",
    "http://[2001:db8::7]/x",
    "http://[::ffff:192.0.2.1]:80/",
    "http://[v1.fe80::a+en1]/",
    "mailto:someone@example.com",
    "urn:uuid:6e8bc430-9c3a-11d9-9669-0800200c9a66",
    "did:example:123#key-1",
    "algorand:",
    "https://x.com/@nfdomains",
    "https://example.com/%7Euser",
  ])("accepts %s", (value) => {
    expect(isUri(value)).toBe(true);
  });

  it.each([
    "Global Registrar Information Directory (GRID)",
    "https://example.com/a b",
    "https://exa mple.com/",
    "https://example.com/%zz",
    "https://example.com/\\path",
    "http://[2001:db8::7/x",
    "http://[2001:db8:::7]/",
    "1http://example.com",
    "#key-1",
    "vitalik.eth",
    "",
  ])("refuses %s", (value) => {
    expect(isUri(value)).toBe(false);
  });

  it("stays linear on long input", () => {
    const started = Date.now();
    expect(isUri(`https://example.com/${"a/".repeat(20000)}`)).toBe(true);
    expect(isUri(`https://example.com/${"a/".repeat(20000)} `)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("resolveAgainstDid (DID Core §3.2.2, RFC 3986 §5.2)", () => {
  it.each([
    ["#key-1", `${DID}#key-1`],
    ["?service=files", `${DID}?service=files`],
    ["", DID],
    ["/path/to", `${DID}/path/to`],
    ["/a/./b/../c", `${DID}/a/c`],
    ["path", `${DID}/path`],
    ["vitalik.eth", `${DID}/vitalik.eth`],
    ["did:other:456#k", "did:other:456#k"],
    ["https://example.com/", "https://example.com/"],
  ])("resolves %j to %s", (value, expected) => {
    expect(resolveAgainstDid(value, DID)).toBe(expected);
  });

  it("resolves a network-path reference to something that is not a DID URL", () => {
    expect(resolveAgainstDid("//host/x", DID)).toBe("did://host/x");
  });

  it("refuses what is neither a URI nor a relative reference", () => {
    expect(resolveAgainstDid("a b", DID)).toBeNull();
    expect(resolveAgainstDid("https://a b", DID)).toBeNull();
    expect(resolveAgainstDid("#frag ment", DID)).toBeNull();
  });
});
