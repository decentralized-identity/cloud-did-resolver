import { describe, expect, it } from "vitest";
import { Resolver } from "did-resolver";
import { getResolver } from "../resolver.js";

// did:key documents are derived from the identifier itself, so the whole suite
// runs offline. The vector is the canary the ThisDID probe fires every minute.
const CANARY = "did:key:z6MktvqCyLxTsXUH1tUZncNdVeEZ7hNh7npPRbUU27GTrYb8";

describe("did:key DIF wrapper", () => {
  it("registers exactly the key method", () => {
    expect(Object.keys(getResolver())).toEqual(["key"]);
  });

  it("resolves the probe canary offline", async () => {
    const result = await new Resolver(getResolver()).resolve(CANARY);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didDocument?.id).toBe(CANARY);
    expect(result.didDocument?.verificationMethod?.length).toBeGreaterThan(0);
  });

  it("serves Multikey methods, the X25519 key referenced from keyAgreement (did:key v0.9)", async () => {
    // The specification's "Ed25519 with X25519" example keys.
    const did = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
    const x25519 = "z6LSj72tK8brWgZja8NLRwPigth2T9QRiG1uH9oKZuKjdh9p";
    const result = await new Resolver(getResolver()).resolve(did);
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+json",
    );
    expect(result.didDocument?.verificationMethod).toEqual([
      {
        id: `${did}#z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK`,
        type: "Multikey",
        controller: did,
        publicKeyMultibase: "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
      },
      {
        id: `${did}#${x25519}`,
        type: "Multikey",
        controller: did,
        publicKeyMultibase: x25519,
      },
    ]);
    expect(result.didDocument?.keyAgreement).toEqual([`${did}#${x25519}`]);
  });

  it("refuses application/did+ld+json until the DID 1.1 context resolves (owner, 2026-12-15)", async () => {
    const result = await new Resolver(getResolver()).resolve(CANARY, {
      accept: "application/did+ld+json",
    });
    expect(result.didResolutionMetadata.error).toBe(
      "representationNotSupported",
    );
    expect(result.didDocument).toBeNull();
    expect(result.didDocumentMetadata).toEqual({});
  });

  it("still serves application/did+json when asked for it", async () => {
    const result = await new Resolver(getResolver()).resolve(CANARY, {
      accept: "application/did+json",
    });
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+json",
    );
    expect(result.didDocument?.["@context"]).toBeUndefined();
  });
});
