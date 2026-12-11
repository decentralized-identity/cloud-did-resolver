import { describe, expect, it } from "vitest";
import {
  problemFor,
  statusForCode,
  statusForResult,
  toPublicResult,
} from "./did-errors";

const SPEC = "https://www.w3.org/ns/did#";

describe("error types and statuses (D16, DID Resolution §8 and §9.1)", () => {
  it.each([
    ["invalidDid", "INVALID_DID", 400],
    ["invalidDidUrl", "INVALID_DID_URL", 400],
    ["invalidOptions", "INVALID_OPTIONS", 400],
    ["notFound", "NOT_FOUND", 404],
    ["representationNotSupported", "REPRESENTATION_NOT_SUPPORTED", 406],
    ["invalidDidDocument", "INVALID_DID_DOCUMENT", 500],
    ["methodNotSupported", "METHOD_NOT_SUPPORTED", 501],
    ["unsupportedDidMethod", "METHOD_NOT_SUPPORTED", 501],
    ["featureNotSupported", "FEATURE_NOT_SUPPORTED", 501],
    ["internalError", "INTERNAL_ERROR", 500],
  ])("%s → %s, %i (the §9.1 table)", (code, name, status) => {
    expect(problemFor(code).type).toBe(SPEC + name);
    expect(statusForCode(code)).toBe(status);
  });

  it.each([
    ["rateLimitExceeded", "RATE_LIMIT_EXCEEDED", 429],
    ["rateLimited", "PROVIDERS_RATE_LIMITED", 503],
    ["providersUnavailable", "PROVIDERS_UNAVAILABLE", 503],
  ])("%s → ThisDID's %s, %i", (code, name, status) => {
    expect(problemFor(code).type).toBe(`https://thisdid.com/errors#${name}`);
    expect(statusForCode(code)).toBe(status);
  });

  it("has a URL type, a title and a detail on every object", () => {
    const problem = problemFor("notFound");
    expect(new URL(problem.type).protocol).toBe("https:");
    expect(problem.title).toBeTruthy();
    expect(problem.detail).toBeTruthy();
  });

  it("puts the message in detail when there is one", () => {
    expect(
      problemFor("featureNotSupported", 'The option "foo" is not supported.'),
    ).toEqual({
      type: SPEC + "FEATURE_NOT_SUPPORTED",
      title: "Feature not supported",
      detail: 'The option "foo" is not supported.',
    });
  });

  it("keeps a method-specific code in detail, under a §8 type", () => {
    expect(problemFor("invalidPublicKeyLength", "32 bytes expected")).toEqual({
      type: SPEC + "INVALID_DID_DOCUMENT",
      title: "Invalid DID document",
      detail: "invalidPublicKeyLength: 32 bytes expected",
    });
    expect(problemFor("somethingElse").type).toBe(SPEC + "INTERNAL_ERROR");
    expect(problemFor("somethingElse").detail).toMatch(/^somethingElse: /);
  });
});

describe("statusForResult", () => {
  it("is 410 for a deactivated DID, whatever else is set (§9.1)", () => {
    expect(
      statusForResult({
        didResolutionMetadata: {},
        didDocument: null,
        didDocumentMetadata: { deactivated: true },
      }),
    ).toBe(410);
    expect(
      statusForResult({
        didResolutionMetadata: { error: "notFound" },
        didDocument: null,
        didDocumentMetadata: { deactivated: true },
      }),
    ).toBe(410);
  });

  it("is 200 for a document and the type's status for an error", () => {
    expect(
      statusForResult({
        didResolutionMetadata: {},
        didDocument: { id: "did:example:1" },
        didDocumentMetadata: {},
      }),
    ).toBe(200);
    expect(
      statusForResult({
        didResolutionMetadata: { error: "notFound" },
        didDocument: null,
        didDocumentMetadata: {},
      }),
    ).toBe(404);
  });
});

describe("toPublicResult", () => {
  it("turns the code and message into one error object; routing metadata stays", () => {
    const out = toPublicResult({
      didResolutionMetadata: {
        error: "notFound",
        message: "no such DID",
        chain: "local→godiddy",
      },
      didDocument: null,
      didDocumentMetadata: {},
    });
    expect(out.didResolutionMetadata).toEqual({
      chain: "local→godiddy",
      error: {
        type: SPEC + "NOT_FOUND",
        title: "DID not found",
        detail: "no such DID",
      },
    });
  });

  it("leaves a successful result as it is", () => {
    const ok = {
      didResolutionMetadata: { contentType: "application/did+ld+json" },
      didDocument: { id: "did:example:1" },
      didDocumentMetadata: {},
    };
    expect(toPublicResult(ok)).toEqual(ok);
  });
});
