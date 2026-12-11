import { afterEach, describe, expect, it, vi } from "vitest";
import { getResolver } from "../resolver.js";
import {
  AMOY_DID,
  ETH_MAIN_DID,
  POLYGONID_MAIN_DID,
  RAW_ETH_GIST_PROOF_BY_ROOT,
  RAW_GIST_PROOF_RETURN,
  RAW_MAIN_SUITE_STATE_RETURN,
  RAW_ROOT_INFO_RETURN,
  RAW_STATE_AT_STATE_RETURN,
  RAW_STATE_RETURN,
  RAW_SUITE_GIST_PROOF_BY_ROOT,
  RAW_SUITE_ROOT_INFO,
  RAW_SUITE_STATE_AT_GIST,
  REFERENCE_DOCUMENT,
  SPEC_ETH_EXAMPLE_DID,
  SUITE_GIST_ROOT,
  SUITE_MAIN_DID,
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

  it.each(["versionId", "versionTime"])(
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

const leWord = (hex: string) =>
  (hex.match(/.{2}/g) as string[]).reverse().join("");

/** Round-trips of batched eth_calls, answered in order; records call data. */
const stubRounds = (rounds: { result?: string; error?: string }[][]) => {
  const data: string[][] = [];
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const batch = JSON.parse(String(init?.body)) as {
        params: [{ data: string }];
      }[];
      const replies = rounds[data.length];
      expect(replies, "an unexpected RPC round-trip").toBeDefined();
      expect(batch).toHaveLength(replies.length);
      data.push(batch.map((entry) => entry.params[0].data));
      return Response.json(
        replies.map((reply, id) =>
          reply.error
            ? { jsonrpc: "2.0", id, error: { message: reply.error } }
            : { jsonrpc: "2.0", id, result: reply.result },
        ),
      );
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, data };
};

const resolveWith = (
  did: string,
  options: Record<string, unknown>,
  reg = registry(),
) => {
  const method = did.split(":")[1] as "iden3" | "polygonid";
  return reg[method](did, null as never, null as never, options);
};

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** An Ethereum-controlled did:iden3 ID (go-iden3-core
 * `GenesisFromEthAddress`): 7 zero genesis bytes, then the address. */
const ethControlledDid = (
  network: string,
  networkByte: number,
  address: string,
) => {
  const bytes = [
    0x01,
    networkByte,
    ...new Array<number>(7).fill(0),
    ...(address.slice(2).match(/.{2}/g) as string[]).map((b) =>
      parseInt(b, 16),
    ),
  ];
  const sum = bytes.reduce((a, b) => a + b, 0) & 0xffff;
  bytes.push(sum & 0xff, sum >> 8);
  let value = bytes.reduce((v, b) => (v << 8n) + BigInt(b), 0n);
  let encoded = "";
  while (value > 0n) {
    encoded = BASE58[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return `did:iden3:${network}:${encoded}`;
};

const SUITE_ID_WORD =
  "000dfa2530de32f0f2a974126e47ff46bbbad937b5d72d6e4f34d79942971101";
const SEL_GIST_PROOF_BY_ROOT = "e12a36c0"; // getGISTProofByRoot(uint256,uint256)
const SEL_GIST_ROOT_INFO = "7c1a66de"; // getGISTRootInfo(uint256)
const SEL_STATE_BY_ID_AND_STATE = "53c87312";
const SUITE_STATE_AT_ROOT =
  "81b5ea5b4d78123bd96a5dbbdf4da2c9b31112ea0795ee9a85b901edc2672c16";
const SUITE_LATEST_STATE =
  "02dcd0af531ed40575e4710923746b49c03f03fae04e34dbb62c16f9b566e319";
const SUITE_ROOT_RECORD = {
  root: SUITE_GIST_ROOT,
  replacedByRoot:
    "a0cb2761a5e8e436e4eb2ba9442de5b3eadd0a9717ef04b8ff94ce39e2855c14",
  createdAtTimestamp: "1769537409",
  replacedAtTimestamp: "1769685908",
  createdAtBlock: "82208710",
  replacedAtBlock: "82282959",
};
const CONTEXT = {
  did: "https://www.w3.org/ns/did/v1",
  auth: "https://schema.iden3.io/core/jsonld/auth.jsonld",
  proofs: "https://schema.iden3.io/core/jsonld/iden3proofs.jsonld",
  secp: "https://w3id.org/security/suites/secp256k1recovery-2020/v2",
};
const ETH_ADDRESS_EIP55 = "0x57DB5bcbB79AE281F3fac4e25F1bB42b54C98DFc";

describe("the gist option (did:iden3 specification, Resolve 5.3; live Polygon mainnet captures)", () => {
  it("resolves the identity's state under a past GIST root: info, and that root's record and proof", async () => {
    const { data } = stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_SUITE_ROOT_INFO },
      ],
      [{ result: RAW_SUITE_STATE_AT_GIST }],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(data).toEqual([
      [
        "0x" + SEL_GIST_PROOF_BY_ROOT + SUITE_ID_WORD + leWord(SUITE_GIST_ROOT),
        "0x" + SEL_GIST_ROOT_INFO + leWord(SUITE_GIST_ROOT),
      ],
      [
        "0x" +
          SEL_STATE_BY_ID_AND_STATE +
          SUITE_ID_WORD +
          leWord(SUITE_STATE_AT_ROOT),
      ],
    ]);
    expect(result.didResolutionMetadata).toEqual({
      contentType: "application/did+ld+json",
    });
    const doc = result.didDocument as unknown as {
      "@context": string[];
      verificationMethod: Record<string, unknown>[];
    };
    expect(doc["@context"]).toEqual([
      CONTEXT.did,
      CONTEXT.auth,
      CONTEXT.proofs,
    ]);
    expect(doc.verificationMethod).toHaveLength(1);
    const vm = doc.verificationMethod[0];
    expect(vm.id).toBe(`${SUITE_MAIN_DID}#state-info`);
    expect(vm.stateContractAddress).toBe(
      "137:0x624ce98D2d27b20b8f8d521723Df8fC4db71D79D",
    );
    expect(vm.published).toBe(true);
    expect(vm.info).toEqual({
      id: SUITE_MAIN_DID,
      state: SUITE_STATE_AT_ROOT,
      replacedByState: SUITE_LATEST_STATE,
      createdAtTimestamp: "1765213809",
      replacedAtTimestamp: "1769685908",
      createdAtBlock: "80054383",
      replacedAtBlock: "82282959",
    });
    const global = vm.global as Record<string, unknown>;
    expect(global).toMatchObject(SUITE_ROOT_RECORD);
    const proof = global.proof as Record<string, unknown>;
    expect(proof.type).toBe("Iden3SparseMerkleTreeProof");
    expect(proof.existence).toBe(true);
    expect(proof.siblings).toHaveLength(8);
    expect(proof.node_aux).toBeUndefined();
  });

  it("resolves an identity absent from the root unpublished, with the non-existence proof and its auxiliary leaf", async () => {
    const { data } = stubRounds([
      [{ result: RAW_ETH_GIST_PROOF_BY_ROOT }, { result: RAW_SUITE_ROOT_INFO }],
    ]);
    const result = await resolveWith(ETH_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(data).toHaveLength(1);
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const vms = result.didDocument?.verificationMethod as unknown as Record<
      string,
      unknown
    >[];
    const vm = vms[vms.length - 1];
    expect(vm.published).toBe(false);
    expect(vm.info).toBeUndefined();
    const global = vm.global as Record<string, unknown>;
    expect(global).toMatchObject(SUITE_ROOT_RECORD);
    expect(global.proof).toEqual({
      type: "Iden3SparseMerkleTreeProof",
      existence: false,
      siblings: expect.any(Array),
      node_aux: {
        key: "11566549178217551435438306417710346553886575049277833222451448755515716574209",
        value:
          "8800109104280773311959773140975142422137855560893292122239556479483058355490",
      },
    });
    const siblings = (global.proof as { siblings: string[] }).siblings;
    expect(siblings).toHaveLength(8);
    expect(siblings[0]).toBe(
      "11018122192114956510944669946149027340305262067722633230986299612759907085369",
    );
    expect(siblings[7]).toBe(
      "11967072543988135163218706465756479825021478209044162648625624117854356328542",
    );
  });

  it("answers notFound for a root the contract does not know", async () => {
    stubRounds([
      [
        { error: "execution reverted: Root does not exist" },
        { error: "execution reverted: Root does not exist" },
      ],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, {
      gist: "0000000000000000000000000000000000000000000000000000000000000001",
    });
    expect(result.didResolutionMetadata.error).toBe("notFound");
    expect(result.didDocument).toBeNull();
  });

  it("answers notFound when the root's state of the identity has no record", async () => {
    stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_SUITE_ROOT_INFO },
      ],
      [{ error: "execution reverted: State does not exist" }],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });

  it("refuses a proof under another root", async () => {
    stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_SUITE_ROOT_INFO },
      ],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, {
      gist: SUITE_GIST_ROOT.slice(0, 62) + "02",
    });
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
  });

  it("refuses another root's record", async () => {
    stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_ROOT_INFO_RETURN },
      ],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
  });

  it("refuses another identity's state record (5.2.2, as for state)", async () => {
    stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_SUITE_ROOT_INFO },
      ],
      [{ result: RAW_STATE_RETURN }],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
  });

  it("surfaces other reverts as networkError, never notFound", async () => {
    stubRounds([
      [
        { error: "execution reverted: something else" },
        { result: RAW_SUITE_ROOT_INFO },
      ],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, { gist: SUITE_GIST_ROOT });
    expect(result.didResolutionMetadata.error).toBe("networkError");
  });

  it("takes the root with a 0x prefix and in either case", async () => {
    const { data } = stubRounds([
      [
        { result: RAW_SUITE_GIST_PROOF_BY_ROOT },
        { result: RAW_SUITE_ROOT_INFO },
      ],
      [{ result: RAW_SUITE_STATE_AT_GIST }],
    ]);
    const result = await resolveWith(SUITE_MAIN_DID, {
      gist: "0x" + SUITE_GIST_ROOT.toUpperCase(),
    });
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(data[0][1]).toBe(
      "0x" + SEL_GIST_ROOT_INFO + leWord(SUITE_GIST_ROOT),
    );
  });

  it.each([
    ["too short", SUITE_GIST_ROOT.slice(2)],
    ["too long", SUITE_GIST_ROOT + "00"],
    ["not hex", "z" + SUITE_GIST_ROOT.slice(1)],
    ["empty", ""],
    ["a number", 1],
  ])(
    "answers invalidOptions for a gist that is %s, before any RPC call",
    async (_label, gist) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const result = await resolveWith(SUITE_MAIN_DID, { gist });
      expect(result.didResolutionMetadata.error).toBe("invalidOptions");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("answers invalidOptions for state and gist together, before any RPC call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolveWith(SUITE_MAIN_DID, {
      state: SUITE_LATEST_STATE,
      gist: SUITE_GIST_ROOT,
    });
    expect(result.didResolutionMetadata.error).toBe("invalidOptions");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves did:polygonid the same way", async () => {
    stubRounds([
      [
        { error: "execution reverted: Root does not exist" },
        { error: "execution reverted: Root does not exist" },
      ],
    ]);
    const result = await resolveWith(POLYGONID_MAIN_DID, {
      gist: SUITE_GIST_ROOT,
    });
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });
});

describe("Ethereum-controlled identities (did:iden3 specification, Resolve 6.2)", () => {
  /** The latest view: [StateInfo, GistProof], then [RootInfo]. */
  const latestRounds = (state: { result?: string; error?: string }) => [
    [state, { result: RAW_GIST_PROOF_RETURN }],
    [{ result: RAW_ROOT_INFO_RETURN }],
  ];

  it("builds the test DIDs as go-iden3-core does", () => {
    expect(
      ethControlledDid(
        "polygon:main",
        0x11,
        "0x57db5bcbb79ae281f3fac4e25f1bb42b54c98dfc",
      ),
    ).toBe(ETH_MAIN_DID);
  });

  it("adds the specification example's method, with the address in EIP-55 case", async () => {
    stubRounds(
      latestRounds({ error: "execution reverted: Identity does not exist" }),
    );
    const result = await resolveWith(
      SPEC_ETH_EXAMPLE_DID,
      {},
      getResolver({
        networks: {
          "privado:main": {
            rpcUrl: "https://privado.rpc.test",
            stateContract: "0x975556428F077dB5877Ea2474D783D6C69233742",
            chainId: 21000,
          },
        },
      }),
    );
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const doc = result.didDocument as unknown as {
      "@context": string[];
      verificationMethod: Record<string, unknown>[];
    };
    expect(doc["@context"]).toEqual([
      CONTEXT.did,
      CONTEXT.auth,
      CONTEXT.secp,
      CONTEXT.proofs,
    ]);
    expect(doc.verificationMethod[0]).toEqual({
      id: `${SPEC_ETH_EXAMPLE_DID}#ethereum-based-id`,
      type: "EcdsaSecp256k1RecoveryMethod2020",
      controller: SPEC_ETH_EXAMPLE_DID,
      blockchainAccountId: `eip155:21000:${ETH_ADDRESS_EIP55}`,
    });
    // The example writes the same account in lowercase.
    expect(
      String(doc.verificationMethod[0].blockchainAccountId).toLowerCase(),
    ).toBe("eip155:21000:0x57db5bcbb79ae281f3fac4e25f1bb42b54c98dfc");
    expect(doc.verificationMethod[1]).toMatchObject({
      id: `${SPEC_ETH_EXAMPLE_DID}#state-info`,
      type: "Iden3StateInfo2023",
      stateContractAddress: "21000:0x975556428F077dB5877Ea2474D783D6C69233742",
      published: false,
    });
  });

  it.each([
    "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
    "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
    "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
  ])("writes ERC-55's test vector %s in its checksum case", async (address) => {
    stubRounds(
      latestRounds({ error: "execution reverted: Identity does not exist" }),
    );
    const did = ethControlledDid("polygon:amoy", 0x13, address.toLowerCase());
    const result = await resolveWith(did, {});
    const vm = result.didDocument?.verificationMethod?.[0] as Record<
      string,
      unknown
    >;
    expect(vm.blockchainAccountId).toBe(`eip155:80002:${address}`);
  });

  it("adds the method at a committed state, without the proofs context", async () => {
    // A StateInfo record of ETH_MAIN_DID (its ID as a uint256: the 31 bytes
    // read little-endian), at an arbitrary state, created at block 1.
    const idBytes = [...ETH_MAIN_DID.split(":")[4]].reduce(
      (v, c) => v * 58n + BigInt(BASE58.indexOf(c)),
      0n,
    );
    const idWord = (
      idBytes.toString(16).padStart(62, "0").match(/.{2}/g) as string[]
    )
      .reverse()
      .join("")
      .padStart(64, "0");
    const zero = "0".repeat(64);
    const one = zero.slice(1) + "1";
    const record =
      "0x" +
      idWord +
      leWord(SUITE_STATE_AT_ROOT) +
      zero +
      one +
      zero +
      one +
      zero;
    stubRounds([[{ result: record }]]);
    const result = await resolveWith(ETH_MAIN_DID, {
      state: SUITE_STATE_AT_ROOT,
    });
    expect(result.didResolutionMetadata.error).toBeUndefined();
    const doc = result.didDocument as unknown as {
      "@context": string[];
      verificationMethod: Record<string, unknown>[];
    };
    expect(doc["@context"]).toEqual([CONTEXT.did, CONTEXT.auth, CONTEXT.secp]);
    expect(doc.verificationMethod.map((vm) => vm.type)).toEqual([
      "EcdsaSecp256k1RecoveryMethod2020",
      "Iden3StateInfo2023",
    ]);
    expect(doc.verificationMethod[0].blockchainAccountId).toBe(
      `eip155:137:${ETH_ADDRESS_EIP55}`,
    );
  });

  it("never takes a value above the BN254 field order for a genesis state", async () => {
    // The genesis bytes (7 zero bytes, then the address) as the last 27 of
    // 32 little-endian bytes: the address's last byte, 0xfc, makes the value
    // larger than any field element, so it is no state at all.
    stubRounds([[{ error: "execution reverted: State does not exist" }]]);
    const result = await resolveWith(ETH_MAIN_DID, {
      state:
        "0102030405" +
        "00000000000000" +
        "57db5bcbb79ae281f3fac4e25f1bb42b54c98dfc",
    });
    expect(result.didResolutionMetadata.error).toBe("notFound");
  });

  it("adds the method under a GIST root", async () => {
    stubRounds([
      [{ result: RAW_ETH_GIST_PROOF_BY_ROOT }, { result: RAW_SUITE_ROOT_INFO }],
    ]);
    const result = await resolveWith(ETH_MAIN_DID, { gist: SUITE_GIST_ROOT });
    const doc = result.didDocument as unknown as {
      "@context": string[];
      verificationMethod: Record<string, unknown>[];
    };
    expect(doc["@context"]).toEqual([
      CONTEXT.did,
      CONTEXT.auth,
      CONTEXT.secp,
      CONTEXT.proofs,
    ]);
    expect(doc.verificationMethod[0].blockchainAccountId).toBe(
      `eip155:137:${ETH_ADDRESS_EIP55}`,
    );
  });

  it("adds nothing for an identity whose genesis does not start with 7 zero bytes", async () => {
    stubRounds(latestRounds({ result: RAW_STATE_RETURN }));
    const result = await resolveWith(AMOY_DID, {});
    expect(result.didDocument?.verificationMethod).toHaveLength(1);
    expect(result.didDocument?.["@context"]).not.toContain(CONTEXT.secp);
  });
});

describe("the latest view's record checks (as the reference's verifyContractState)", () => {
  it("refuses a latest state record of another identity", async () => {
    stubRounds([
      [
        { result: RAW_MAIN_SUITE_STATE_RETURN },
        { result: RAW_GIST_PROOF_RETURN },
      ],
    ]);
    const result = await resolveWith(AMOY_DID, {});
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
  });

  it("refuses the record of another root than the proof's", async () => {
    stubRounds([
      [{ result: RAW_STATE_RETURN }, { result: RAW_GIST_PROOF_RETURN }],
      [{ result: RAW_SUITE_ROOT_INFO }],
    ]);
    const result = await resolveWith(AMOY_DID, {});
    expect(result.didResolutionMetadata.error).toBe("invalidResponse");
  });

  it("writes the auxiliary leaf of a non-existence proof", async () => {
    stubRounds([
      [
        { error: "execution reverted: Identity does not exist" },
        { result: RAW_ETH_GIST_PROOF_BY_ROOT },
      ],
      [{ result: RAW_SUITE_ROOT_INFO }],
    ]);
    const result = await resolveWith(ETH_MAIN_DID, {});
    const vms = result.didDocument?.verificationMethod as unknown as Record<
      string,
      unknown
    >[];
    const proof = (vms[1].global as Record<string, unknown>).proof as Record<
      string,
      unknown
    >;
    expect(proof.existence).toBe(false);
    expect(proof.node_aux).toEqual({
      key: "11566549178217551435438306417710346553886575049277833222451448755515716574209",
      value:
        "8800109104280773311959773140975142422137855560893292122239556479483058355490",
    });
  });
});
