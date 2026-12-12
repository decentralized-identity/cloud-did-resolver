import { describe, expect, it } from "vitest";
import { Resolver, type DIDResolutionResult } from "did-resolver";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64 } from "@scure/base";
import {
  applicationAddress,
  decodeAddress,
  getResolver,
  lookupLsigAddress,
} from "../resolver.js";
import ALGOD from "./__fixtures__/algod-2026-12-12.json";
import REFERENCE from "./__fixtures__/reference-2026-12-12.json";

type Answer = { status: number; body: unknown };
type Json = Record<string, unknown>;

const CAPTURED_AT = Date.parse(ALGOD.capturedAt);
const RECORDED = ALGOD.responses as Record<string, Answer>;
const REGISTRY = 760937186n;
const utf8 = new TextEncoder();

/** A fetch serving recorded or given algod answers; any other request fails the test. */
function algod(
  answers: Record<string, Answer | (() => never)> = RECORDED,
  seen: string[] = [],
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const path = `${url.pathname}${url.search}`;
    seen.push(path);
    const answer = answers[path];
    if (answer === undefined) throw new Error(`unexpected request ${path}`);
    if (typeof answer === "function") return answer();
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

function resolverWith(
  fetch: typeof fetch,
  now = CAPTURED_AT,
  extra: Json = {},
): Resolver {
  return new Resolver(getResolver({ fetch, now: () => now, ...extra }));
}

const boxPath = (appId: bigint, name: Uint8Array): string =>
  `/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${base64.encode(name)}`)}`;
const nameBox = (name: string): string =>
  boxPath(REGISTRY, sha256(utf8.encode(`name/${name}`)));

// ── The reference's output ───────────────────────────────────────────────────

/** Strings the Universal Resolver read as Latin-1 (UTF-8 bytes shown as "Ã©"). */
function repairLatin1(value: unknown): unknown {
  if (typeof value === "string") {
    if (!/[\u0080-ÿ]/.test(value) || /[^\u0000-ÿ]/.test(value)) {
      return value;
    }
    try {
      const bytes = Uint8Array.from(value, (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map(repairLatin1);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, repairLatin1(v)]),
    );
  }
  return value;
}

/**
 * The reference driver's document with the three documented differences
 * applied (REFERENCE-MAP.md): no `blockchainAccountId` (specification 7.1
 * step 5 and 7.2), an empty `alsoKnownAs` for an address without NFDs
 * (8.5), and the Universal Resolver's Latin-1 reading undone.
 */
function referenceDocument(did: string): Json | null {
  const entry = (REFERENCE.results as Record<string, { result: Json }>)[did];
  const doc = entry.result.didDocument as Json | null;
  if (!doc) return null;
  const copy = structuredClone(doc) as Json;
  for (const vm of (copy.verificationMethod as Json[] | undefined) ?? []) {
    delete vm.blockchainAccountId;
  }
  if (/^did:nfd:[A-Z2-7]{58}$/.test(did) && copy.alsoKnownAs === undefined) {
    copy.alsoKnownAs = [];
  }
  return repairLatin1(copy) as Json;
}

describe("golden vectors: TxnLab's driver (Archon) and algod, 2026-12-12", () => {
  const cases = Object.keys(REFERENCE.results);

  it.each(cases)("%s", async (did) => {
    const seen: string[] = [];
    const result = await resolverWith(algod(RECORDED, seen)).resolve(did);
    const reference = (REFERENCE.results as Record<string, { result: Json }>)[
      did
    ].result;
    const referenceError = (reference.didResolutionMetadata as Json | undefined)
      ?.error as Json | undefined;
    if (referenceError) {
      expect(referenceError.type).toBe("NOT_FOUND");
      expect(result.didResolutionMetadata.error).toBe("notFound");
      expect(result.didDocument).toBeNull();
      return;
    }
    expect(result.didResolutionMetadata.error).toBeUndefined();
    expect(result.didDocument).toEqual(referenceDocument(did));
    expect(result.didDocumentMetadata).toEqual(reference.didDocumentMetadata);
    expect(seen.length).toBeGreaterThan(0);
  });

  it("serves deactivation as a minimal document (for sale, expired)", async () => {
    for (const did of ["did:nfd:darthalgo.algo", "did:nfd:botuniverse.algo"]) {
      const result = await resolverWith(algod()).resolve(did);
      expect(result.didDocument).toEqual({
        "@context": [
          "https://www.w3.org/ns/did/v1",
          "https://w3id.org/security/suites/ed25519-2020/v1",
          "https://w3id.org/security/suites/x25519-2020/v1",
        ],
        id: did,
      });
      expect(result.didDocumentMetadata.deactivated).toBe(true);
    }
  });

  it("keeps botuniverse.algo active before its expiration, under the same chain data", async () => {
    // Its i.expirationTime, 1797083163 (2026-12-12 13:46:03 UTC), fell about
    // 90 minutes before the capture; one second earlier it was active.
    const state = (
      RECORDED["/v2/applications/3362549135"].body as {
        params: {
          "global-state": Array<{ key: string; value: { bytes: string } }>;
        };
      }
    ).params["global-state"];
    const entry = state.find(
      (e) =>
        new TextDecoder().decode(base64.decode(e.key)) === "i.expirationTime",
    )!;
    const bytes = base64.decode(entry.value.bytes);
    const expiration = new DataView(
      bytes.buffer,
      bytes.byteOffset,
    ).getBigUint64(0);
    expect(expiration).toBe(1797083163n);
    const earlier = Number(expiration) * 1000 - 1000;
    const result = await resolverWith(algod(), earlier).resolve(
      "did:nfd:botuniverse.algo",
    );
    expect(result.didDocumentMetadata.deactivated).toBe(false);
    expect(
      (result.didDocument as unknown as Json).verificationMethod,
    ).toBeDefined();
  });
});

// ── Identifiers ──────────────────────────────────────────────────────────────

describe("identifiers (specification 5)", () => {
  // 5, "Examples": the invalid rows, and the label and address limits.
  it.each([
    "did:nfd:a.b.c.algo",
    "did:nfd:Nfdomains.algo",
    "did:nfd:my-name.algo",
    "did:nfd:nfdomains.eth",
    "did:nfd:patrick",
    `did:nfd:${"a".repeat(28)}.algo`,
    "did:nfd:.algo",
    // An address in lowercase, and one with a broken checksum.
    "did:nfd:nrla7vz2yv6wos2lbs3uk25db463xrsng63bynqi6csggrofwvq2ekbqsi",
    "did:nfd:NRLA7VZ2YV6WOS2LBS3UK25DB463XRSNG63BYNQI6CSGGROFWVQ2EKBQSA",
  ])("refuses %s as invalidDid without a request", async (did) => {
    const seen: string[] = [];
    const result = await resolverWith(algod({}, seen)).resolve(did);
    expect(result.didResolutionMetadata.error).toBe("invalidDid");
    expect(seen).toEqual([]);
  });

  it("accepts a 27-character label and a single segment", async () => {
    for (const name of [`${"a".repeat(27)}.algo`, "mail.nfdomains.algo"]) {
      const lsig = lookupLsigAddress("name/", name, REGISTRY);
      const result = await resolverWith(
        algod({
          [nameBox(name)]: { status: 404, body: { message: "box not found" } },
          [`/v2/accounts/${lsig}/applications/${REGISTRY}`]: {
            status: 404,
            body: { message: "account application info not found" },
          },
        }),
      ).resolve(`did:nfd:${name}`);
      expect(result.didResolutionMetadata.error).toBe("notFound");
    }
  });

  it("decodes checksummed addresses only", () => {
    expect(
      decodeAddress(
        "NRLA7VZ2YV6WOS2LBS3UK25DB463XRSNG63BYNQI6CSGGROFWVQ2EKBQSI",
      ),
    ).toHaveLength(32);
    expect(
      decodeAddress(
        "NRLA7VZ2YV6WOS2LBS3UK25DB463XRSNG63BYNQI6CSGGROFWVQ2EKBQSA",
      ),
    ).toBeUndefined();
  });

  it("derives addresses the chain confirms (checked live 2026-12-12)", () => {
    // The V1 name-lookup account's registry local state held i.appid 763844423,
    // and the NFD application's own account held its 10 boxes.
    expect(lookupLsigAddress("name/", "nfdomains.algo", REGISTRY)).toBe(
      "PE6GCTZGVJRX6FHCUZUVB4DOLPMXD4MJFIYKB37R4YQACMI3ZWFR3FDXR4",
    );
    expect(lookupLsigAddress("name/", "patrick.algo", REGISTRY)).toBe(
      "OIRRICRGFOWSYZCAVCLR3IFFNPS3Q76SXSOVQXZUOUSWPKGJZ6TN3MEO7U",
    );
    expect(applicationAddress(763844423n)).toBe(
      "FQDCZYHSK6CHLESEN76AGMSZ4JMT2H5BKWSV6NN2YAKDF22NUAJAOZ4ZIY",
    );
  });
});

// ── A synthetic NFD ─────────────────────────────────────────────────────────

const OWNER = "NRLA7VZ2YV6WOS2LBS3UK25DB463XRSNG63BYNQI6CSGGROFWVQ2EKBQSI";
const OTHER = "LP6QRRBRDTDSP4HF7CSPWJV4AG4QWE437OYHGW7K5Y7DETKCSK5H3HCA7Q";
const APP = 1000n;

type StateValue = string | Uint8Array | bigint;

function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

function stateEntry(key: string, value: StateValue): Json {
  if (typeof value === "bigint") {
    return {
      key: base64.encode(utf8.encode(key)),
      value: { type: 2, uint: Number(value) },
    };
  }
  const bytes = typeof value === "string" ? utf8.encode(value) : value;
  return {
    key: base64.encode(utf8.encode(key)),
    value: { type: 1, bytes: base64.encode(bytes), uint: 0 },
  };
}

/** algod answers for one NFD `name` at application APP. */
function nfd(
  name: string,
  global: Record<string, StateValue>,
  boxes: Record<string, StateValue> = {},
): Record<string, Answer> {
  const answers: Record<string, Answer> = {
    [nameBox(name)]: {
      status: 200,
      body: { value: base64.encode(new Uint8Array([...u64(1n), ...u64(APP)])) },
    },
    [`/v2/applications/${APP}`]: {
      status: 200,
      body: {
        id: Number(APP),
        params: {
          "global-state": Object.entries(global).map(([k, v]) =>
            stateEntry(k, v),
          ),
        },
      },
    },
    [`/v2/applications/${APP}/boxes`]: {
      status: 200,
      body: {
        boxes: Object.keys(boxes).map((k) => ({
          name: base64.encode(utf8.encode(k)),
        })),
      },
    },
  };
  for (const [k, v] of Object.entries(boxes)) {
    const bytes = typeof v === "string" ? utf8.encode(v) : (v as Uint8Array);
    answers[boxPath(APP, utf8.encode(k))] = {
      status: 200,
      body: {
        name: base64.encode(utf8.encode(k)),
        value: base64.encode(bytes),
      },
    };
  }
  return answers;
}

const ownerKey = decodeAddress(OWNER)!;
const otherKey = decodeAddress(OTHER)!;

async function resolveSynthetic(
  global: Record<string, StateValue>,
  boxes: Record<string, StateValue> = {},
  options: { accept?: string; now?: number } = {},
): Promise<DIDResolutionResult> {
  return resolverWith(algod(nfd("x.algo", global, boxes)), options.now).resolve(
    "did:nfd:x.algo",
    options.accept ? { accept: options.accept } : {},
  );
}

const ACTIVE = {
  "i.owner.a": ownerKey,
  "i.name": "x.algo",
  "i.ver": "3.1",
  "i.timeCreated": u64(1_700_000_000n),
  "i.timeChanged": u64(1_700_000_100n),
};

const doc = (result: DIDResolutionResult): Json =>
  result.didDocument as unknown as Json;

describe("document construction (specification 7.1)", () => {
  it("builds the owner key, its X25519 key and the metadata (steps 5, 6)", async () => {
    const result = await resolveSynthetic(ACTIVE);
    expect(doc(result)).toEqual({
      "@context": [
        "https://www.w3.org/ns/did/v1",
        "https://w3id.org/security/suites/ed25519-2020/v1",
        "https://w3id.org/security/suites/x25519-2020/v1",
      ],
      id: "did:nfd:x.algo",
      controller: "did:nfd:x.algo",
      verificationMethod: [
        {
          id: "did:nfd:x.algo#owner",
          type: "Ed25519VerificationKey2020",
          controller: "did:nfd:x.algo",
          publicKeyMultibase:
            "z6MkmkABzkk9ypuGvPo3cVJmGmspdJpxc3QNiiDbS2DQEZmr",
        },
      ],
      authentication: ["did:nfd:x.algo#owner"],
      assertionMethod: ["did:nfd:x.algo#owner"],
      keyAgreement: [
        {
          id: "did:nfd:x.algo#x25519-owner",
          type: "X25519KeyAgreementKey2020",
          controller: "did:nfd:x.algo",
          publicKeyMultibase: expect.stringMatching(/^z6LS/),
        },
      ],
      service: [
        {
          id: "did:nfd:x.algo#deposit",
          type: "AlgorandDepositAccount",
          serviceEndpoint: OWNER,
        },
      ],
    });
    expect(result.didDocumentMetadata).toEqual({
      created: "2023-11-14T22:13:20Z",
      updated: "2023-11-14T22:15:00Z",
      deactivated: false,
      nfdAppId: 1000,
    });
    expect(result.didResolutionMetadata.contentType).toBe(
      "application/did+ld+json",
    );
  });

  it("gives u.controller the document and the owner key (steps 5, 14)", async () => {
    const result = await resolveSynthetic(ACTIVE, {
      "u.controller": "did:web:example.com",
    });
    expect(doc(result).controller).toBe("did:web:example.com");
    const [owner] = doc(result).verificationMethod as Json[];
    expect(owner.controller).toBe("did:web:example.com");
    const [x25519] = doc(result).keyAgreement as Json[];
    expect(x25519.controller).toBe("did:nfd:x.algo");
  });

  it("adds verified accounts in box order, zero keys skipped (step 7, 11)", async () => {
    const result = await resolveSynthetic(ACTIVE, {
      "v.caAlgo.1.as": otherKey,
      "v.caAlgo.0.as": new Uint8Array([...new Uint8Array(32), ...ownerKey]),
    });
    const methods = doc(result).verificationMethod as Json[];
    expect(methods.map((m) => m.id)).toEqual([
      "did:nfd:x.algo#owner",
      "did:nfd:x.algo#algo-0",
      "did:nfd:x.algo#algo-1",
    ]);
    expect(methods[2].publicKeyMultibase).toBe(
      "z6MkkeLvwGtuZTBovCALwgS9RyDNsmKDiukmVdwxJmSBH45f",
    );
    const deposit = (doc(result).service as Json[]).find(
      (s) => s.id === "did:nfd:x.algo#deposit",
    );
    expect(deposit?.serviceEndpoint).toBe(OWNER);
  });

  it("adds u.keys with prefixed ids and a default controller (step 8)", async () => {
    const jwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
    };
    const result = await resolveSynthetic(ACTIVE, {
      "u.keys": JSON.stringify([
        { id: "#k1", type: "JsonWebKey2020", publicKeyJwk: jwk },
        {
          id: "did:nfd:x.algo#k2",
          type: "Ed25519VerificationKey2020",
          controller: "did:web:example.com",
          publicKeyMultibase:
            "z6MkkeLvwGtuZTBovCALwgS9RyDNsmKDiukmVdwxJmSBH45f",
        },
      ]),
    });
    const methods = doc(result).verificationMethod as Json[];
    expect(methods[1]).toEqual({
      id: "did:nfd:x.algo#k1",
      type: "JsonWebKey2020",
      publicKeyJwk: jwk,
      controller: "did:nfd:x.algo",
    });
    expect(methods[2].controller).toBe("did:web:example.com");
  });

  it("drops all of u.keys or u.service when the JSON does not parse as objects", async () => {
    for (const bad of ["not json", '{"id":"#k"}', '[{"id":5}]', "[1]"]) {
      const result = await resolveSynthetic(ACTIVE, {
        "u.keys": bad,
        "u.service": bad,
      });
      expect((doc(result).verificationMethod as Json[]).length).toBe(1);
      expect((doc(result).service as Json[]).map((s) => s.id)).toEqual([
        "did:nfd:x.algo#deposit",
      ]);
    }
  });

  it("orders the services and lets #web follow v.domain > u.website > u.url (steps 9-12)", async () => {
    const result = await resolveSynthetic(ACTIVE, {
      "u.service": JSON.stringify([
        {
          id: "#messaging",
          type: "DIDCommMessaging",
          serviceEndpoint: "https://msg.example.com",
        },
        {
          id: "#web",
          type: "LinkedDomains",
          serviceEndpoint: "https://ignored.example",
        },
        {
          id: "#twitter",
          type: "SocialMedia",
          serviceEndpoint: "https://x.com/own",
        },
      ]),
      "u.url": "https://url.example",
      "u.website": "https://website.example",
      "v.domain": "verified.example",
      "u.name": "Name",
      "v.avatar": "https://verified/avatar.png",
      "u.avatar": "https://user/avatar.png",
      "u.twitter": "someone",
      "v.github": "https://github.com/already-a-url",
      "v.blueskydid": "did:plc:abc",
    });
    expect(doc(result).service).toEqual([
      {
        id: "did:nfd:x.algo#messaging",
        type: "DIDCommMessaging",
        serviceEndpoint: "https://msg.example.com",
      },
      {
        id: "did:nfd:x.algo#web",
        type: "LinkedDomains",
        serviceEndpoint: "verified.example",
      },
      {
        id: "did:nfd:x.algo#twitter",
        type: "SocialMedia",
        serviceEndpoint: "https://x.com/own",
      },
      {
        id: "did:nfd:x.algo#profile",
        type: "NFDProfile",
        serviceEndpoint: {
          name: "Name",
          avatar: "https://verified/avatar.png",
        },
      },
      {
        id: "did:nfd:x.algo#deposit",
        type: "AlgorandDepositAccount",
        serviceEndpoint: OWNER,
      },
      {
        id: "did:nfd:x.algo#github",
        type: "SocialMedia",
        serviceEndpoint: "https://github.com/already-a-url",
      },
      {
        id: "did:nfd:x.algo#bluesky",
        type: "SocialMedia",
        serviceEndpoint: "https://bsky.app/profile/did:plc:abc",
      },
    ]);
  });

  it("prepends #web when u.service has none", async () => {
    const result = await resolveSynthetic(ACTIVE, {
      "u.service": JSON.stringify([
        { id: "#a", type: "T", serviceEndpoint: "https://a.example" },
      ]),
      "u.url": "https://url.example",
    });
    expect((doc(result).service as Json[]).map((s) => s.id)).toEqual([
      "did:nfd:x.algo#web",
      "did:nfd:x.algo#a",
      "did:nfd:x.algo#deposit",
    ]);
  });

  it("joins split properties and builds alsoKnownAs (step 13)", async () => {
    // V1 NFDs split long values over global-state keys (bio_00, bio_01, …);
    // boxes are read only by their exact names, so split boxes are not.
    const result = await resolveSynthetic(
      { ...ACTIVE, "u.bio_01": " world", "u.bio_00": "hello" },
      {
        "u.bio_02": "never read",
        "u.alsoKnownAs": JSON.stringify(["did:web:example.com"]),
        "v.blueskydid": "did:plc:abc",
      },
    );
    const profile = (doc(result).service as Json[]).find(
      (s) => s.id === "did:nfd:x.algo#profile",
    );
    expect(profile?.serviceEndpoint).toEqual({ bio: "hello world" });
    expect(doc(result).alsoKnownAs).toEqual([
      "did:plc:abc",
      "did:web:example.com",
    ]);
  });

  it("reads 8-byte values as numbers for the internal uint64 keys only", async () => {
    const result = await resolveSynthetic(
      { ...ACTIVE, "i.timeCreated": 1_700_000_000n },
      { "u.name": "8 bytes!" },
    );
    expect(result.didDocumentMetadata.created).toBe("2023-11-14T22:13:20Z");
    const profile = (doc(result).service as Json[]).find(
      (s) => s.id === "did:nfd:x.algo#profile",
    );
    expect(profile?.serviceEndpoint).toEqual({ name: "8 bytes!" });
  });

  it("leaves keyAgreement out when the owner key is no curve point", async () => {
    // Find 32 bytes that are not an Ed25519 point.
    let bad = new Uint8Array(32);
    for (let i = 2; i < 255; i += 1) {
      bad = new Uint8Array(32).fill(i);
      const { ed25519 } = await import("@noble/curves/ed25519.js");
      try {
        ed25519.Point.fromBytes(bad);
      } catch {
        break;
      }
    }
    const result = await resolveSynthetic({ ...ACTIVE, "i.owner.a": bad });
    expect(doc(result).verificationMethod).toBeDefined();
    expect(doc(result).keyAgreement).toBeUndefined();
  });
});

describe("deactivation (specification 7.4, 8.4)", () => {
  const minimal = {
    "@context": [
      "https://www.w3.org/ns/did/v1",
      "https://w3id.org/security/suites/ed25519-2020/v1",
      "https://w3id.org/security/suites/x25519-2020/v1",
    ],
    id: "did:nfd:x.algo",
  };

  it("deactivates an NFD for sale, unowned, expired or switched off", async () => {
    const cases: Array<Record<string, StateValue>> = [
      { ...ACTIVE, "i.sellamt": u64(5n) },
      { ...ACTIVE, "i.owner.a": decodeAddress(applicationAddress(APP))! },
      { ...ACTIVE, "i.expirationTime": u64(1_000n) },
    ];
    for (const global of cases) {
      const result = await resolveSynthetic(global);
      expect(doc(result)).toEqual(minimal);
      expect(result.didDocumentMetadata).toEqual({
        deactivated: true,
        nfdAppId: 1000,
      });
    }
    const off = await resolveSynthetic(ACTIVE, { "u.deactivated": "true" });
    expect(doc(off)).toEqual(minimal);
    const on = await resolveSynthetic(ACTIVE, { "u.deactivated": "false" });
    expect(on.didDocumentMetadata.deactivated).toBe(false);
  });

  it("expires strictly after i.expirationTime", async () => {
    const global = { ...ACTIVE, "i.expirationTime": u64(2_000_000_000n) };
    const at = await resolveSynthetic(global, {}, { now: 2_000_000_000_000 });
    expect(at.didDocumentMetadata.deactivated).toBe(false);
    const after = await resolveSynthetic(
      global,
      {},
      { now: 2_000_000_000_001 },
    );
    expect(after.didDocumentMetadata.deactivated).toBe(true);
  });

  it("refuses a verified Bluesky DID on a contract before 3.0, unless the NFD is expired or unowned", async () => {
    const old = { ...ACTIVE, "i.ver": "2.11" };
    const active = await resolveSynthetic(old, {
      "v.blueskydid": "did:plc:abc",
    });
    expect(active.didResolutionMetadata.error).toBe("internalError");
    const off = await resolveSynthetic(old, {
      "v.blueskydid": "did:plc:abc",
      "u.deactivated": "true",
    });
    expect(off.didResolutionMetadata.error).toBe("internalError");
    const forSale = await resolveSynthetic(
      { ...old, "i.sellamt": u64(1n) },
      { "v.blueskydid": "did:plc:abc" },
    );
    expect(forSale.didDocumentMetadata.deactivated).toBe(true);
  });
});

describe("lookup and failures", () => {
  it("falls back to the V1 logic-signature account only when the registry has no box", async () => {
    const lsig = lookupLsigAddress("name/", "x.algo", REGISTRY);
    const answers = nfd("x.algo", ACTIVE);
    answers[nameBox("x.algo")] = {
      status: 404,
      body: { message: "box not found" },
    };
    answers[`/v2/accounts/${lsig}/applications/${REGISTRY}`] = {
      status: 200,
      body: {
        "app-local-state": {
          id: Number(REGISTRY),
          "key-value": [stateEntry("i.appid", u64(APP))],
        },
      },
    };
    const result = await resolverWith(algod(answers)).resolve("did:nfd:x.algo");
    expect(result.didDocumentMetadata.nfdAppId).toBe(1000);

    const empty = nfd("x.algo", ACTIVE);
    empty[nameBox("x.algo")] = { status: 404, body: {} };
    empty[`/v2/accounts/${lsig}/applications/${REGISTRY}`] = {
      status: 200,
      body: { "app-local-state": { "key-value": [] } },
    };
    const none = await resolverWith(algod(empty)).resolve("did:nfd:x.algo");
    expect(none.didResolutionMetadata.error).toBe("notFound");
  });

  it("answers a failing node as internalError (8.2), never notFound (D17)", async () => {
    const seen: string[] = [];
    const result = await resolverWith(
      algod(
        { [nameBox("x.algo")]: { status: 503, body: { message: "down" } } },
        seen,
      ),
    ).resolve("did:nfd:x.algo");
    expect(result.didResolutionMetadata.error).toBe("internalError");
    expect(seen).toHaveLength(1);

    const thrown = await resolverWith(
      algod({
        [nameBox("x.algo")]: () => {
          throw new TypeError("fetch failed");
        },
      }),
    ).resolve("did:nfd:x.algo");
    expect(thrown.didResolutionMetadata.error).toBe("internalError");
  });

  it("answers inconsistent chain data as internalError (8.2)", async () => {
    const short = nfd("x.algo", ACTIVE);
    short[nameBox("x.algo")] = {
      status: 200,
      body: { value: base64.encode(new Uint8Array(15)) },
    };
    expect(
      (await resolverWith(algod(short)).resolve("did:nfd:x.algo"))
        .didResolutionMetadata.error,
    ).toBe("internalError");

    const gone = nfd("x.algo", ACTIVE);
    gone[`/v2/applications/${APP}`] = { status: 404, body: {} };
    expect(
      (await resolverWith(algod(gone)).resolve("did:nfd:x.algo"))
        .didResolutionMetadata.error,
    ).toBe("internalError");

    const missingBox = nfd("x.algo", ACTIVE, { "u.name": "n" });
    missingBox[boxPath(APP, utf8.encode("u.name"))] = { status: 404, body: {} };
    expect(
      (await resolverWith(algod(missingBox)).resolve("did:nfd:x.algo"))
        .didResolutionMetadata.error,
    ).toBe("internalError");
  });

  it("reads only the boxes the method uses", async () => {
    const seen: string[] = [];
    await resolverWith(
      algod(
        nfd("x.algo", ACTIVE, {
          "u.name": "n",
          "u.caalgo": "x",
          "u.other": "y",
        }),
        seen,
      ),
    ).resolve("did:nfd:x.algo");
    expect(
      seen.filter((p) => p.includes(`/v2/applications/${APP}/box?`)),
    ).toEqual([boxPath(APP, utf8.encode("u.name"))]);
  });

  it("sends the configured algod URL and token", async () => {
    const urls: string[] = [];
    const headers: Array<Record<string, string>> = [];
    const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      headers.push(init?.headers as Record<string, string>);
      return new Response('{"message":"box not found"}', { status: 503 });
    }) as typeof fetch;
    await resolverWith(doFetch, CAPTURED_AT, {
      algodUrl: "https://algod.example/",
      algodToken: "t0ken",
    }).resolve("did:nfd:x.algo");
    expect(
      urls[0].startsWith(
        "https://algod.example/v2/applications/760937186/box?",
      ),
    ).toBe(true);
    expect(headers[0]["X-Algo-API-Token"]).toBe("t0ken");
  });

  it("calls an injected fetch unbound", async () => {
    let receiver: unknown = "unset";
    const doFetch = function (this: unknown) {
      receiver = this;
      return Promise.resolve(new Response("{}", { status: 503 }));
    } as unknown as typeof fetch;
    await resolverWith(doFetch).resolve("did:nfd:x.algo");
    expect(receiver).toBeUndefined();
  });
});

describe("reverse resolution (specification 8.5)", () => {
  const did = `did:nfd:${OWNER}`;
  const addrBox = boxPath(
    REGISTRY,
    sha256(new Uint8Array([...utf8.encode("addr/algo/"), ...ownerKey])),
  );

  it("gives an empty alsoKnownAs for an address without NFDs", async () => {
    const result = await resolverWith(
      algod({ [addrBox]: { status: 404, body: { message: "box not found" } } }),
    ).resolve(did);
    expect(doc(result).alsoKnownAs).toEqual([]);
    expect((doc(result).verificationMethod as Json[])[0]).toEqual({
      id: `${did}#owner`,
      type: "Ed25519VerificationKey2020",
      controller: did,
      publicKeyMultibase: "z6MkmkABzkk9ypuGvPo3cVJmGmspdJpxc3QNiiDbS2DQEZmr",
    });
    expect(result.didDocumentMetadata).toEqual({ deactivated: false });
  });

  it("lists the registry's NFDs, skipping deleted applications", async () => {
    const result = await resolverWith(
      algod({
        [addrBox]: {
          status: 200,
          body: {
            value: base64.encode(
              new Uint8Array([...u64(7n), ...u64(0n), ...u64(8n)]),
            ),
          },
        },
        "/v2/applications/7": {
          status: 200,
          body: {
            params: { "global-state": [stateEntry("i.name", "seven.algo")] },
          },
        },
        "/v2/applications/8": {
          status: 404,
          body: { message: "application does not exist" },
        },
      }),
    ).resolve(did);
    expect(doc(result).alsoKnownAs).toEqual(["did:nfd:seven.algo"]);
  });

  it("fails on a node failure or a malformed index", async () => {
    const down = await resolverWith(
      algod({
        [addrBox]: { status: 200, body: { value: base64.encode(u64(7n)) } },
        "/v2/applications/7": { status: 500, body: {} },
      }),
    ).resolve(did);
    expect(down.didResolutionMetadata.error).toBe("internalError");
    const odd = await resolverWith(
      algod({
        [addrBox]: {
          status: 200,
          body: { value: base64.encode(new Uint8Array(9)) },
        },
      }),
    ).resolve(did);
    expect(odd.didResolutionMetadata.error).toBe("internalError");
  });
});

describe("resolution options", () => {
  it("refuses versionId and versionTime without a request (8.3)", async () => {
    for (const option of [
      { versionId: "1" },
      { versionTime: "2026-01-01T00:00:00Z" },
    ]) {
      const seen: string[] = [];
      const result = await resolverWith(algod({}, seen)).resolve(
        "did:nfd:x.algo",
        option,
      );
      expect(result.didResolutionMetadata.error).toBe("featureNotSupported");
      expect(seen).toEqual([]);
    }
  });

  it("negotiates the representation", async () => {
    const plain = await resolveSynthetic(
      ACTIVE,
      {},
      { accept: "application/did+json" },
    );
    expect(doc(plain)["@context"]).toBeUndefined();
    expect(plain.didResolutionMetadata.contentType).toBe(
      "application/did+json",
    );
    const linked = await resolveSynthetic(
      ACTIVE,
      {},
      { accept: "application/did+ld+json" },
    );
    expect(doc(linked)["@context"]).toBeDefined();
    const other = await resolveSynthetic(ACTIVE, {}, { accept: "text/html" });
    expect(other.didResolutionMetadata.error).toBe(
      "representationNotSupported",
    );
  });
});
