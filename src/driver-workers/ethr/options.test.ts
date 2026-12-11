import { describe, expect, it, vi } from "vitest";
import type { DIDResolver, ParsedDID, ResolverRegistry } from "did-resolver";
import { withVersionOptions } from "./options";

const DID = "did:ethr:0xb9c5714089478a327f09197987f16f9e5d936e8a";
const parsed = (query?: string): ParsedDID =>
  ({
    did: DID,
    method: "ethr",
    id: DID.slice(9),
    didUrl: DID,
    query,
  }) as ParsedDID;

function capture() {
  const core = vi.fn<DIDResolver>(async () => ({
    didResolutionMetadata: {},
    didDocument: { id: DID },
    didDocumentMetadata: {},
  }));
  const registry = withVersionOptions({ ethr: core } as ResolverRegistry);
  return { core, ethr: registry.ethr };
}

describe("ethr: resolution options into the core's DID URL query (D20)", () => {
  it("hands versionId to the core as a query parameter", async () => {
    const { core, ethr } = capture();
    await ethr(DID, parsed(), {} as never, { versionId: "17" });
    expect(core.mock.calls[0][1].query).toBe("versionId=17");
  });

  it("hands versionTime to the core as a query parameter", async () => {
    const { core, ethr } = capture();
    await ethr(DID, parsed(), {} as never, {
      versionTime: "2026-01-01T00:00:00Z",
    });
    expect(
      new URLSearchParams(core.mock.calls[0][1].query).get("versionTime"),
    ).toBe("2026-01-01T00:00:00Z");
  });

  it("leaves a plain request untouched", async () => {
    const { core, ethr } = capture();
    await ethr(DID, parsed(), {} as never, {});
    expect(core.mock.calls[0][1].query).toBeUndefined();
  });

  it("refuses an option that differs from the DID URL's own value", async () => {
    const { core, ethr } = capture();
    const result = await ethr(DID, parsed("versionId=5"), {} as never, {
      versionId: "17",
    });
    expect(result.didResolutionMetadata.error).toBe("invalidOptions");
    expect(core).not.toHaveBeenCalled();
  });

  it("accepts the same value in both places", async () => {
    const { core, ethr } = capture();
    await ethr(DID, parsed("versionId=17"), {} as never, { versionId: "17" });
    expect(core.mock.calls[0][1].query).toBe("versionId=17");
  });
});
