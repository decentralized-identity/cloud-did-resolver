import { describe, expect, it } from "vitest";
import { scrubAlchemy, scrubAlchemyDeep } from "./scrub";

describe("scrubAlchemyDeep", () => {
  it("truncates an Alchemy URL after the host, at any depth", () => {
    const out = scrubAlchemyDeep({
      a: ["https://eth-mainnet.g.alchemy.com/v2/SECRET"],
      b: { c: "plain" },
    });
    expect(out).toEqual({
      a: ["https://eth-mainnet.g.alchemy.com"],
      b: { c: "plain" },
    });
    expect(scrubAlchemy("no secret here")).toBe("no secret here");
  });

  it("copies an array shared by two properties instead of cutting it (did:near, 2026-12-11)", () => {
    const ids = ["did:near:registrar.near#owner"];
    const doc = {
      id: "did:near:registrar.near",
      authentication: ids,
      assertionMethod: ids,
    };
    const out = scrubAlchemyDeep(doc);
    expect(out.authentication).toEqual(ids);
    expect(out.assertionMethod).toEqual(ids);
    expect(JSON.stringify(out)).not.toContain("[Circular]");
    // The copy is independent of the input.
    expect(out.assertionMethod).not.toBe(ids);
  });

  it("copies an object reached through several paths", () => {
    const method = { id: "did:x:1#k", type: "Multikey" };
    const out = scrubAlchemyDeep({
      verificationMethod: [method],
      authentication: [method],
    });
    expect(out.authentication[0]).toEqual(method);
    expect(out.verificationMethod[0]).toEqual(method);
  });

  it("cuts a true cycle", () => {
    const node: Record<string, unknown> = { name: "loop" };
    node.self = node;
    const out = scrubAlchemyDeep(node) as Record<string, unknown>;
    expect(out.name).toBe("loop");
    expect(out.self).toBe("[Circular]");
  });
});
