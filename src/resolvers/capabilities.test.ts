import { describe, expect, it } from "vitest";
import {
  CAPABILITY_MAX_AGE_MS,
  capabilityKey,
  stepsForOptions,
  upstreamHonours,
  UPSTREAM_OPTION_CAPABILITIES,
  type CapabilitySnapshot,
} from "./capabilities";
import { chainFor, type Step } from "./registry";
import { ALL_METHODS } from "../methods";
import { pickVerifier } from "../resolve";

const NOW = Date.UTC(2026, 11, 11, 12);

function snapshot(
  entries: [string, string, string, boolean, number][],
): CapabilitySnapshot {
  return {
    v: 1,
    updatedTs: NOW,
    checks: Object.fromEntries(
      entries.map(([step, method, option, ok, at]) => [
        capabilityKey(step, method, option),
        { ok, at, detail: ok ? "notFound" : "latest document" },
      ]),
    ),
  };
}

const confirmed = snapshot([
  ["godiddy", "cheqd", "versionId", true, NOW - 60_000],
  ["godiddy", "cheqd", "versionTime", true, NOW - 60_000],
]);

describe("upstreamHonours (G2)", () => {
  it("lets every upstream serve a request without options", () => {
    expect(upstreamHonours("archon", "cheqd", [], null, NOW)).toBe(true);
  });

  it("requires a declaration and a fresh confirmation for each option", () => {
    expect(
      upstreamHonours("godiddy", "cheqd", ["versionId"], confirmed, NOW),
    ).toBe(true);
    expect(
      upstreamHonours(
        "godiddy",
        "cheqd",
        ["versionId", "versionTime"],
        confirmed,
        NOW,
      ),
    ).toBe(true);
  });

  it("refuses an undeclared upstream even with a positive check", () => {
    const claimed = snapshot([["archon", "cheqd", "versionId", true, NOW]]);
    expect(
      upstreamHonours("archon", "cheqd", ["versionId"], claimed, NOW),
    ).toBe(false);
  });

  it("is fail-closed: no snapshot, a failed check or a stale check refuses", () => {
    expect(upstreamHonours("godiddy", "cheqd", ["versionId"], null, NOW)).toBe(
      false,
    );
    const failed = snapshot([["godiddy", "cheqd", "versionId", false, NOW]]);
    expect(
      upstreamHonours("godiddy", "cheqd", ["versionId"], failed, NOW),
    ).toBe(false);
    const stale = snapshot([
      ["godiddy", "cheqd", "versionId", true, NOW - CAPABILITY_MAX_AGE_MS - 1],
    ]);
    expect(upstreamHonours("godiddy", "cheqd", ["versionId"], stale, NOW)).toBe(
      false,
    );
  });

  it("refuses an option the upstream is not declared for", () => {
    expect(
      upstreamHonours("godiddy", "cheqd", ["noCache"], confirmed, NOW),
    ).toBe(false);
  });
});

describe("stepsForOptions (G2)", () => {
  it("never plans an option-carrying request to an upstream not confirmed for it, for any method", () => {
    const optionSets = [["versionId"], ["versionTime"], ["versionId", "foo"]];
    for (const method of ALL_METHODS) {
      const chain = chainFor(method);
      for (const options of optionSets) {
        for (const snap of [null, confirmed]) {
          const planned = stepsForOptions(chain, method, options, snap, NOW);
          for (const step of planned) {
            if (step === "local") continue;
            for (const option of options) {
              const declared = UPSTREAM_OPTION_CAPABILITIES.some(
                (c) =>
                  c.step === step && c.method === method && c.option === option,
              );
              const check = snap?.checks[capabilityKey(step, method, option)];
              expect(declared && check?.ok === true).toBe(true);
            }
          }
          expect(planned.every((s) => chain.includes(s))).toBe(true);
          if (chain.includes("local")) expect(planned).toContain("local");
        }
      }
    }
  });

  it("leaves a plain request's chain untouched", () => {
    for (const method of ALL_METHODS) {
      const chain = chainFor(method);
      expect(stepsForOptions(chain, method, [], null, NOW)).toEqual(chain);
    }
  });
});

describe("pickVerifier (G2, G3)", () => {
  const chain: Step[] = ["local", "godiddy", "archon"];

  it("picks as before for a plain request", () => {
    // Godiddy verifies; Archon is asked only if Godiddy gives no answer.
    expect(pickVerifier(chain, "cheqd", [], null, null, NOW)).toEqual({
      verifier: "godiddy",
      alternates: ["archon"],
    });
  });

  it("skips a verifier that is down, naming it", () => {
    const health = {
      v: 2 as const,
      updatedTs: NOW,
      providers: {
        godiddy: {
          status: "down" as const,
          ewmaMs: null,
          successRate: 0,
          consecutiveFails: 3,
          lastOkTs: null,
          lastProbeTs: NOW,
        },
        archon: {
          status: "down" as const,
          ewmaMs: null,
          successRate: 0,
          consecutiveFails: 3,
          lastOkTs: null,
          lastProbeTs: NOW,
        },
      },
    };
    expect(pickVerifier(chain, "cheqd", [], health, null, NOW)).toEqual({
      skipped: {
        status: "unverified",
        provider: "godiddy",
        reason: "upstreamUnavailable",
      },
    });
  });

  it("only lets an upstream confirmed for the options verify", () => {
    expect(
      pickVerifier(chain, "cheqd", ["versionId"], null, confirmed, NOW),
    ).toEqual({ verifier: "godiddy", alternates: [] });
    expect(
      pickVerifier(chain, "cheqd", ["versionId"], null, null, NOW),
    ).toEqual({
      skipped: {
        status: "unverified",
        provider: "godiddy",
        reason: "upstreamLacksOption",
      },
    });
  });

  it("reports upstreamUnsupported when no upstream speaks the method", () => {
    expect(
      pickVerifier(["local", "godiddy", "archon"], "xrpl", [], null, null, NOW),
    ).toEqual({
      skipped: { status: "unverified", reason: "upstreamUnsupported" },
    });
  });
});
