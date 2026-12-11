import { describe, expect, it } from "vitest";
import {
  LEGACY_RESULT_MEDIA_TYPE,
  negotiate,
  RESULT_MEDIA_TYPE,
  wantsMachineReadable,
} from "./negotiate";

const result = { kind: "result", contentType: RESULT_MEDIA_TYPE };
const legacy = { kind: "result", contentType: LEGACY_RESULT_MEDIA_TYPE };
const document = (accept: string) => ({ kind: "document", accept });

describe("negotiate (D18, DID Resolution §9.1, RFC 9110 §12.5.1)", () => {
  it.each([
    [undefined, result],
    ["", result],
    ["application/did-resolution", result],
    ["*/*", result],
    ["application/*", result],
    // A browser at the API URL: text/html cannot be served, */* can.
    ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", result],
    [LEGACY_RESULT_MEDIA_TYPE, legacy],
    ["application/ld+json", legacy],
    ["application/json", legacy],
    ["application/did+ld+json", document("application/did+ld+json")],
    ["application/did+json", document("application/did+json")],
    ["APPLICATION/DID+JSON", document("application/did+json")],
  ])("%j → %j", (accept, expected) => {
    expect(negotiate(accept)).toEqual(expected);
  });

  it("follows q-values, and ThisDID's preference on a tie", () => {
    expect(
      negotiate("application/did+json;q=0.5, application/did-resolution"),
    ).toEqual(result);
    expect(
      negotiate("application/did-resolution;q=0.2, application/did+json"),
    ).toEqual(document("application/did+json"));
    expect(
      negotiate("application/did+json, application/did-resolution"),
    ).toEqual(result);
    expect(negotiate("application/did+json, */*;q=0.1")).toEqual(
      document("application/did+json"),
    );
  });

  it("lets the most specific range decide a type's quality", () => {
    // */* allows everything, but application/did-resolution is refused.
    expect(negotiate("application/did-resolution;q=0, */*")).toEqual(legacy);
  });

  it("serves nothing for application/did alone (no DID 1.1 documents yet)", () => {
    expect(negotiate("application/did")).toEqual({
      kind: "none",
      requested: "application/did",
    });
    expect(negotiate("application/did, application/did+ld+json;q=0.9")).toEqual(
      document("application/did+ld+json"),
    );
    expect(negotiate("text/html")).toMatchObject({ kind: "none" });
    expect(negotiate("application/did-resolution;q=0")).toMatchObject({
      kind: "none",
    });
  });

  it("keeps quoted commas inside a parameter", () => {
    expect(negotiate('application/ld+json;profile="a,b", text/plain')).toEqual(
      legacy,
    );
  });
});

describe("wantsMachineReadable (the /did:… deep link)", () => {
  it("is true only for a machine-readable type named explicitly", () => {
    expect(wantsMachineReadable("application/did-resolution")).toBe(true);
    expect(wantsMachineReadable("application/did")).toBe(true);
    expect(wantsMachineReadable("application/did+json")).toBe(true);
    expect(wantsMachineReadable("application/json")).toBe(true);
    expect(wantsMachineReadable("*/*")).toBe(false);
    expect(
      wantsMachineReadable(
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ),
    ).toBe(false);
    expect(wantsMachineReadable(undefined)).toBe(false);
  });
});
