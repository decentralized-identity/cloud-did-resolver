import { describe, expect, it } from "vitest";
import type { ResolverRegistry } from "did-resolver";
import { createDriverWorker } from "./runtime";

describe("driver runtime response", () => {
  it("sends a relationship array shared in memory as a real array (did:near, 2026-12-11)", async () => {
    const did = "did:near:registrar.near";
    // Same shape as @thisdid/near-did-resolver: one `ids` array for both.
    const ids = [`${did}#owner`];
    const worker = createDriverWorker({
      method: "near",
      packageName: "test-near",
      packageVersion: "0.0.0",
      registry: () =>
        ({
          near: async () => ({
            didResolutionMetadata: { contentType: "application/did+ld+json" },
            didDocument: {
              id: did,
              verificationMethod: [
                {
                  id: ids[0],
                  type: "Ed25519VerificationKey2018",
                  controller: did,
                  publicKeyBase58:
                    "6TviHsz2TR2o4kYjb7aUjxVqJE6Rvdsq2XXTnFXFBTki",
                },
              ],
              authentication: ids,
              assertionMethod: ids,
            },
            didDocumentMetadata: {},
          }),
        }) as unknown as ResolverRegistry,
    });
    const res = await worker.fetch(
      new Request("https://driver.internal/resolve", {
        method: "POST",
        body: JSON.stringify({ protocol: 1, did }),
      }),
      {},
    );
    const text = await res.text();
    expect(text).not.toContain("[Circular]");
    const body = JSON.parse(text) as {
      result: { didDocument: Record<string, unknown> };
    };
    expect(body.result.didDocument.assertionMethod).toEqual(ids);
    expect(body.result.didDocument.authentication).toEqual(ids);
  });
});
