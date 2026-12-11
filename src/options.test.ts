import { describe, expect, it } from "vitest";
import { checkOptions, isUtcDatetime } from "./options";

describe("isUtcDatetime (D21)", () => {
  it.each([
    "2026-12-11T00:00:00Z",
    "2024-02-29T23:59:59Z",
    "0001-01-01T00:00:00Z",
  ])("accepts %s", (v) => expect(isUtcDatetime(v)).toBe(true));

  it.each([
    "2026-12-11T00:00:00.000Z", // fractional seconds
    "2026-12-11T00:00:00+00:00", // offset
    "2026-12-11T00:00:00z", // lower-case z
    "2026-12-11 00:00:00Z", // space
    "2026-12-11T00:00Z", // no seconds
    "2026-02-30T00:00:00Z", // no such date
    "2025-02-29T00:00:00Z", // not a leap year
    "2026-12-11T24:00:00Z",
    "2026-12-11T23:59:60Z", // leap second
    "1735689600", // unix time
    "",
  ])("refuses %j", (v) => expect(isUtcDatetime(v)).toBe(false));
});

const WEBVH = new Set(["noCache", "versionId", "versionTime", "versionNumber"]);
const KEY = new Set(["noCache"]);

describe("checkOptions (D20, DID Resolution §4.4 order)", () => {
  it("passes valid options through", () => {
    expect(checkOptions({ versionId: ["3-QmA"] }, "webvh", WEBVH)).toEqual({
      ok: true,
      options: { versionId: "3-QmA" },
    });
  });

  it("answers featureNotSupported for an option the method has no route for", () => {
    const out = checkOptions({ versionId: ["1"] }, "key", KEY);
    expect(out).toMatchObject({ ok: false, error: "featureNotSupported" });
  });

  it("answers featureNotSupported for an unknown option", () => {
    expect(checkOptions({ foo: ["bar"] }, "webvh", WEBVH)).toMatchObject({
      ok: false,
      error: "featureNotSupported",
    });
  });

  it("checks support before validity (step 3 before step 4)", () => {
    // Both unsupported and repeated: the unsupported answer wins.
    expect(checkOptions({ foo: ["a", "b"] }, "webvh", WEBVH)).toMatchObject({
      error: "featureNotSupported",
    });
  });

  it("refuses accept in the query: it is the Accept header", () => {
    expect(
      checkOptions({ accept: ["application/did+json"] }, "webvh", WEBVH),
    ).toMatchObject({ ok: false, error: "invalidOptions" });
  });

  it("refuses a repeated option", () => {
    expect(
      checkOptions({ versionId: ["1-QmA", "2-QmB"] }, "webvh", WEBVH),
    ).toMatchObject({ ok: false, error: "invalidOptions" });
  });

  it("refuses versionId with versionTime (§10.4)", () => {
    expect(
      checkOptions(
        { versionId: ["1-QmA"], versionTime: ["2026-01-01T00:00:00Z"] },
        "webvh",
        WEBVH,
      ),
    ).toMatchObject({ ok: false, error: "invalidOptions" });
  });

  it("refuses an invalid versionTime (D21)", () => {
    expect(
      checkOptions({ versionTime: ["2026-01-01"] }, "webvh", WEBVH),
    ).toMatchObject({ ok: false, error: "invalidOptions" });
  });

  it("refuses an empty value", () => {
    expect(checkOptions({ versionId: [""] }, "webvh", WEBVH)).toMatchObject({
      ok: false,
      error: "invalidOptions",
    });
  });

  it("accepts noCache true, drops noCache false, refuses anything else", () => {
    expect(checkOptions({ noCache: ["true"] }, "key", KEY)).toEqual({
      ok: true,
      options: { noCache: "true" },
    });
    expect(checkOptions({ noCache: ["false"] }, "key", KEY)).toEqual({
      ok: true,
      options: {},
    });
    expect(checkOptions({ noCache: ["yes"] }, "key", KEY)).toMatchObject({
      ok: false,
      error: "invalidOptions",
    });
  });
});
