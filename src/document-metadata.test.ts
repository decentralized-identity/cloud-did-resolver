/**
 * DID document metadata in the form DID Resolution v1.0 §3.1 and §4.3 require,
 * whichever step answered (step 0 guarantee G1). The cases are the two seen
 * live on 2026-12-12: milliseconds from the did:hedera driver, and a numeric
 * versionId from Archon for did:btcr2.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeDocumentMetadata, toUtcSeconds } from "./document-metadata";
import { resolveDid } from "./resolve";
import { resetHealthCache } from "./routing/health";
import type { Env } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  resetHealthCache();
});

describe("toUtcSeconds", () => {
  it("cuts a fraction and converts an offset to UTC", () => {
    expect(toUtcSeconds("2025-11-18T15:28:50.626Z")).toBe(
      "2025-11-18T15:28:50Z",
    );
    expect(toUtcSeconds("2025-11-18T15:28:50.999999Z")).toBe(
      "2025-11-18T15:28:50Z",
    );
    expect(toUtcSeconds("2026-01-01T02:00:00+02:00")).toBe(
      "2026-01-01T00:00:00Z",
    );
    expect(toUtcSeconds("2026-01-01T00:30:00.5-01:30")).toBe(
      "2026-01-01T02:00:00Z",
    );
  });

  it("leaves a conformant value, a value without a time zone, and a non-datetime as they are", () => {
    expect(toUtcSeconds("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00Z");
    expect(toUtcSeconds("2026-01-01T00:00:00")).toBe("2026-01-01T00:00:00");
    expect(toUtcSeconds("yesterday")).toBe("yesterday");
    expect(toUtcSeconds(1700000000)).toBe(1700000000);
  });
});

describe("normalizeDocumentMetadata", () => {
  it("adjusts the properties DID Resolution defines and nothing else", () => {
    const metadata = {
      created: "2025-11-18T15:28:50.626Z",
      updated: "2025-11-18T15:28:54.734Z",
      nextUpdate: "2026-01-01T02:00:00+02:00",
      versionId: 1,
      nextVersionId: 2,
      deactivated: false,
      versionTime: "2025-11-18T15:28:54.734Z",
      method: { anything: 1 },
    };
    normalizeDocumentMetadata(metadata);
    expect(metadata).toEqual({
      created: "2025-11-18T15:28:50Z",
      updated: "2025-11-18T15:28:54Z",
      nextUpdate: "2026-01-01T00:00:00Z",
      versionId: "1",
      nextVersionId: "2",
      deactivated: false,
      // method-specific metadata is the method's own
      versionTime: "2025-11-18T15:28:54.734Z",
      method: { anything: 1 },
    });
  });
});

describe("served results", () => {
  it("serves an upstream's metadata in DID Resolution's form", async () => {
    const DID = "did:indy:indicio:FHWCtLxHGcf2oeFrQLRuM5";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          didResolutionMetadata: { contentType: "application/did+ld+json" },
          didDocument: { id: DID },
          didDocumentMetadata: {
            created: "2024-03-01T10:00:00.123Z",
            updated: "2024-03-02T12:00:00+01:00",
            versionId: 7,
          },
        }),
      ),
    );
    const result = await resolveDid(DID, {
      GODIDDY_RESOLVER: "https://godiddy.test",
      ARCHON_RESOLVER: "https://archon.test",
    } as Env);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didDocumentMetadata).toMatchObject({
      created: "2024-03-01T10:00:00Z",
      updated: "2024-03-02T11:00:00Z",
      versionId: "7",
    });
  });
});
