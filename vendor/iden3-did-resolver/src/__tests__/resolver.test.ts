import { afterEach, describe, expect, it, vi } from "vitest";
import { getResolver } from "../resolver.js";
import {
  AMOY_DID,
  POLYGONID_MAIN_DID,
  RAW_GIST_PROOF_RETURN,
  RAW_MAIN_SUITE_STATE_RETURN,
  RAW_ROOT_INFO_RETURN,
  RAW_STATE_AT_STATE_RETURN,
  RAW_STATE_RETURN,
  REFERENCE_DOCUMENT,
} from "./fixture.js";

const NETWORKS = {
  "polygon:amoy": { rpcUrl: "https://amoy.rpc.test" },
  "polygon:main": { rpcUrl: "https://polygon.rpc.test" },
};

const registry = () => getResolver({ networks: NETWORKS });
const resolve = (did: string, reg = registry()) => {
  const method = did.split(":")[1] as "iden3" | "polygonid";
  return reg[method](did, null as never, null as never, {});
};

/** Two round-trips: batch [stateInfo, gistProof], then [rootInfo]. */
const stubChain = (
  overrides: {
    stateError?: string;
    expectUrl?: string;
  } = {},
) => {
  let call = 0;
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (overrides.expectUrl) expect(String(input)).toBe(overrides.expectUrl);
      const batch = JSON.parse(String(init?.body)) as { id: number }[];
      call++;
      if (call === 1) {
        expect(batch).toHaveLength(2);
        return Response.json([
          overrides.stateError
            ? {
                jsonrpc: "2.0",
                id: 0,
                error: { message: overrides.stateError },
              }
            : { jsonrpc: "2.0", id: 0, result: RAW_STATE_RETURN },
          { jsonrpc: "2.0", id: 1, result: RAW_GIST_PROOF_RETURN },
        ]);
      }
      expect(batch).toHaveLength(1);
      return Response.json([
        { jsonrpc: "2.0", id: 0, result: RAW_ROOT_INFO_RETURN },
      ]);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => vi.unstubAllGlobals());

describe("did:iden3 resolution (live Amoy captures)", () => {
  it("composes the reference document exactly from raw eth_call returns", async () => {
    stubChain({ expectUrl: "https://amoy.rpc.test" });
    const result = await resolve(AMOY_DID);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didDocument).toEqual(REFERENCE_DOCUMENT);
  });

  it("sends a network's rpcHeaders with every RPC request and keeps the URL as given", async () => {
    const fetchMock = stubChain({ expectUrl: "https://amoy.rpc.test/v2" });
    const result = await resolve(
      AMOY_DID,
      getResolver({
        networks: {
          "polygon:amoy": {
            rpcUrl: "https://amoy.rpc.test/v2",
            rpcHeaders: { Authorization: "Bearer secret-token" },
          },
        },
      }),
    );
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [input, init] of fetchMock.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer secret-token");
      expect(headers.get("content-type")).toBe("application/json");
      // the key travels in the header only
      expect(String(input)).not.toContain("secret-token");
      expect(String(init?.body)).not.toContain("secret-token");
    }
  });

  it("sends no authorization header for a network without rpcHeaders", async () => {
    const fetchMock = stubChain();
    await resolve(AMOY_DID);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
    }
  });

  it("treats an unpublished identity as published: false, never an error", async () => {
    stubChain({ stateError: "execution reverted: Identity does not exist" });
    const result = await resolve(AMOY_DID);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const vm = result.didDocument?.verificationMethod?.[0] as Record<
      string,
      unknown
    >;
    expect(vm.published).toBe(false);
    expect(vm.info).toBeUndefined();
    expect(vm.global).toBeDefined();
  });

  it("surfaces other state-contract reverts as networkError", async () => {
    stubChain({ stateError: "execution reverted: something else" });
    const result = await resolve(AMOY_DID);
    expect(result.didResolutionMetadata.error).toBe("networkError");
  });
});

describe("did:polygonid via the same engine", () => {
  it("resolves the Privado mainnet example (unpublished) with polygonid ids throughout", async () => {
    stubChain({
      stateError: "execution reverted: Identity does not exist",
      expectUrl: "https://polygon.rpc.test",
    });
    const result = await resolve(POLYGONID_MAIN_DID);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const doc = result.didDocument;
    expect(doc?.id).toBe(POLYGONID_MAIN_DID);
    const vm = doc?.verificationMethod?.[0] as Record<string, unknown>;
    expect(vm.id).toBe(`${POLYGONID_MAIN_DID}#state-info`);
    expect(vm.published).toBe(false);
    expect(vm.info).toBeUndefined();
    expect(vm.stateContractAddress).toBe(
      "137:0x624ce98D2d27b20b8f8d521723Df8fC4db71D79D",
    );
  });

  it("rejects method/ID type-byte mismatches in both directions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const reg = registry();
    // iden3-typed ID (0x01) presented as did:polygonid
    const asPolygonid = await reg.polygonid(
      AMOY_DID.replace("did:iden3:", "did:polygonid:"),
      null as never,
      null as never,
      {},
    );
    expect(asPolygonid.didResolutionMetadata.error).toBe("invalidDid");
    expect(asPolygonid.didResolutionMetadata.message).toContain("type byte");
    // polygonid-typed ID (0x02) presented as did:iden3
    const asIden3 = await reg.iden3(
      POLYGONID_MAIN_DID.replace("did:polygonid:", "did:iden3:"),
      null as never,
      null as never,
      {},
    );
    expect(asIden3.didResolutionMetadata.error).toBe("invalidDid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an ID whose network byte disagrees with the DID network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // The amoy-typed ID (network byte 0x13) claimed as polygon:main (0x11).
    const wrongNetwork = await resolve(
      AMOY_DID.replace(":polygon:amoy:", ":polygon:main:"),
    );
    expect(wrongNetwork.didResolutionMetadata.error).toBe("invalidDid");
    expect(wrongNetwork.didResolutionMetadata.message).toContain(
      "network byte",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("did:iden3 input handling", () => {
  it("rejects malformed identifiers offline", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const idPart = AMOY_DID.split(":")[4];
    const corrupted = idPart.slice(0, -1) + (idPart.endsWith("w") ? "x" : "w"); // breaks checksum
    for (const did of [
      `did:iden3:polygon:amoy:${corrupted}`,
      "did:iden3:polygon:amoy:!!!",
      "did:iden3:polygon:amoy:abc",
      "did:iden3:tooFewParts",
      `did:iden3:polygon:amoy:extra:${idPart}`,
    ]) {
      const result = await resolve(did);
      expect(result.didResolutionMetadata.error).toBe("invalidDid");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed for unconfigured networks", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // An unmapped blockchain:network pair skips the byte check and must then
    // fail closed on missing RPC configuration.
    const result = await resolve(
      AMOY_DID.replace(":polygon:amoy:", ":polygon:testnet:"),
    );
    expect(result.didResolutionMetadata.error).toBe("notConfigured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps RPC transport failures to networkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 503 })),
    );
    const result = await resolve(AMOY_DID);
    expect(result.didResolutionMetadata.error).toBe("networkError");
  });

  it("rejects an oversized RPC response before parsing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[".repeat(2 * 1024 * 1024))),
    );
    const result = await resolve(AMOY_DID);
    expect(result.didResolutionMetadata.error).toBe("networkError");
  });
});

describe("the state option (did:iden3 specification, Resolve 5.2)", () => {
  // AMOY_DID's state, as REFERENCE_DOCUMENT's info.state writes it.
  const STATE =
    "7a1a45d22b686cf1bd2f9fbecbed38b725a555e6d8ad68d3780feda9124b1a13";
  // The ID's 27 genesis bytes as the last 27 bytes of the state's
  // little-endian form, after 5 arbitrary bytes (go-iden3-core
  // CheckGenesisStateID).
  const GENESIS_STATE =
    "01020304057217a6846b57b76660b4f4044fd58ad87abf42e14439a2aae4be15";
  const leWord = (hex: string) =>
    (hex.match(/.{2}/g) as string[]).reverse().join("");
  const AMOY_ID_WORD =
    "000e1415bee4aaa23944e142bf7ad88ad54f04f4b46066b7576b84a617721301";
  const SELECTOR = "53c87312"; // getStateInfoByIdAndState(uint256,uint256)

  const resolveAt = (did: string, options: Record<string, unknown>) => {
    const method = did.split(":")[1] as "iden3" | "polygonid";
    return registry()[method](did, null as never, null as never, options);
  };

  /** One round-trip with one eth_call; records the call data. */
  const stubState = (reply: { result?: string; error?: string }) => {
    const data: string[] = [];
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const batch = JSON.parse(String(init?.body)) as {
          params: [{ data: string }];
        }[];
        expect(batch).toHaveLength(1);
        data.push(batch[0].params[0].data);
        return Response.json([
          reply.error
            ? { jsonrpc: "2.0", id: 0, error: { message: reply.error } }
            : { jsonrpc: "2.0", id: 0, result: reply.result },
        ]);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, data };
  };

  it("reads the same record getStateInfoById returns (live captures)", () => {
    expect(RAW_STATE_AT_STATE_RETURN).toBe(RAW_STATE_RETURN);
  });

  it("resolves the document at a committed state: info, and no GIST part", async () => {
    const { data } = stubState({ result: RAW_STATE_AT_STATE_RETURN });
    const result = await resolveAt(AMOY_DID, { state: STATE });
    expect(data).toEqual(["0x" + SELECTOR + AMOY_ID_WORD + leWord(STATE)]);
    expect(result.didResolutionMetadata).toEqual({
      contentType: "application/did+ld+json",
    });
    const reference = REFERENCE_DOCUMENT.verificationMethod[0];
    expect(result.didDocument).toEqual({
      "@context": [
        "https://www.w3.org/ns/did/v1",
        "https://schema.iden3.io/core/jsonld/auth.jsonld",
      ],
      id: AMOY_DID,
      verificationMethod: [
        {
          id: reference.id,
          type: "Iden3StateInfo2023",
          controller: AMOY_DID,
          stateContractAddress: reference.stateContractAddress,
          published: true,
          info: reference.info,
        },
      ],
    });
    expect(result.didDocumentMetadata).toEqual({});
  });

  it("takes the value with a 0x prefix and in either case", async () => {
    const { data } = stubState({ result: RAW_STATE_AT_STATE_RETURN });
    const result = await resolveAt(AMOY_DID, {
      state: "0x" + STATE.toUpperCase(),
    });
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(data[0].endsWith(leWord(STATE))).toBe(true);
  });

  it("answers notFound when the contract has no such state (the suite's case)", async () => {
    stubState({ error: "execution reverted: State does not exist" });
    const result = await resolveAt(AMOY_DID, {
      state: "0000000000000000000000000000000000000000000000000000000000000001",
    });
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didDocument).toBeNull();
  });

  it("resolves the identity's own genesis state unpublished, as at the latest state", async () => {
    stubState({ error: "execution reverted: State does not exist" });
    const result = await resolveAt(AMOY_DID, { state: GENESIS_STATE });
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const vm = result.didDocument?.verificationMethod?.[0] as Record<
      string,
      unknown
    >;
    expect(vm.published).toBe(false);
    expect(vm.info).toBeUndefined();
    expect(vm.global).toBeUndefined();
  });

  it("does not take a near-genesis state for the genesis one", async () => {
    stubState({ error: "execution reverted: State does not exist" });
    const altered = GENESIS_STATE.slice(0, 62) + "16";
    const result = await resolveAt(AMOY_DID, { state: altered });
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });

  it("refuses a record of another identity (5.2.2)", async () => {
    stubState({ result: RAW_MAIN_SUITE_STATE_RETURN });
    const result = await resolveAt(AMOY_DID, { state: STATE });
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
    expect(result.didDocument).toBeNull();
  });

  it("surfaces other reverts as networkError, never notFound", async () => {
    stubState({ error: "execution reverted: something else" });
    const result = await resolveAt(AMOY_DID, { state: STATE });
    expect(result.didResolutionMetadata.error).toBe("networkError");
  });

  it.each([
    ["too short", STATE.slice(2)],
    ["too long", STATE + "00"],
    ["not hex", "z" + STATE.slice(1)],
    ["empty", ""],
    ["a number", 1],
  ])(
    "answers invalidOptions for a state that is %s, before any RPC call",
    async (_label, state) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const result = await resolveAt(AMOY_DID, { state });
      expect(result.didResolutionMetadata.error).toBe("invalidOptions");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["gist", "versionId", "versionTime"])(
    "answers featureNotSupported for %s, never the latest state",
    async (name) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const result = await resolveAt(AMOY_DID, { [name]: "1" });
      expect(result.didResolutionMetadata.error).toBe("featureNotSupported");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("checks the DID before the options (DID Resolution §4.4)", async () => {
    const result = await resolveAt("did:iden3:polygon:amoy:nope", {
      state: "bad",
    });
    expect(result.didResolutionMetadata.error).toBe("invalidDid");
  });

  it("serves did:polygonid the same way", async () => {
    stubState({ error: "execution reverted: State does not exist" });
    const result = await resolveAt(POLYGONID_MAIN_DID, { state: STATE });
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });
});
