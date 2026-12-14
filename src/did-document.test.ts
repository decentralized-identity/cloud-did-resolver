/**
 * The document check every served document passes (open item O1, owner's go
 * 2026-12-13): DID Resolution §4 statement 4 (6), with DID Core 1.0's rules.
 */
import { describe, expect, it } from "vitest";
import {
  didDocumentProblem,
  jwkProblem,
  multibaseProblem,
  servedContentType,
} from "./did-document";

const DID = "did:example:123";
const KEY = "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";

const vm = (extra: Record<string, unknown> = {}) => ({
  id: `${DID}#key-1`,
  type: "Multikey",
  controller: DID,
  publicKeyMultibase: KEY,
  ...extra,
});

/** A document using every core property, valid under DID Core 1.0. */
const full = () => ({
  "@context": ["https://www.w3.org/ns/did/v1", { extra: "https://x.test/" }],
  id: DID,
  controller: [DID, "did:example:456"],
  alsoKnownAs: ["https://example.com/me", "did:other:789"],
  verificationMethod: [
    vm(),
    {
      id: "#key-2",
      type: "JsonWebKey2020",
      controller: DID,
      publicKeyJwk: {
        kty: "OKP",
        crv: "Ed25519",
        x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      },
    },
  ],
  authentication: [`${DID}#key-1`, "#key-2", "did:example:456#k"],
  assertionMethod: [vm({ id: "#embedded" })],
  keyAgreement: ["#key-1"],
  capabilityInvocation: ["#key-1"],
  capabilityDelegation: ["#key-1"],
  service: [
    {
      id: "#files",
      type: "LinkedDomains",
      serviceEndpoint: "https://example.com",
    },
    {
      id: `${DID}#hub`,
      type: ["A", "B"],
      serviceEndpoint: [
        "https://a.example/",
        { origins: ["https://b.example/"] },
      ],
    },
    { id: "#profile", type: "Profile", serviceEndpoint: { name: "x" } },
  ],
  methodSpecific: { anything: [1, 2, null] },
});

describe("didDocumentProblem (DID Core 1.0 §4–§5)", () => {
  it("accepts a document that uses every core property", () => {
    expect(didDocumentProblem(full(), DID)).toBeNull();
  });

  it("accepts the smallest document: an id", () => {
    expect(didDocumentProblem({ id: DID }, DID)).toBeNull();
  });

  it("leaves serviceEndpoint normalization alone (owner's decision, 2026-12-13)", () => {
    // RFC 9110 §4.2.3's normal form is https://identity.foundation/
    const doc = {
      id: DID,
      service: [
        {
          id: "#web",
          type: "LinkedDomains",
          serviceEndpoint: "https://identity.foundation",
        },
      ],
    };
    expect(didDocumentProblem(doc, DID)).toBeNull();
  });

  it("reads a scheme-less endpoint as a relative DID URL (§3.2.2)", () => {
    // did:ens's Web3PublicProfile and did:nfd's AlgorandDepositAccount.
    const doc = {
      id: DID,
      service: [
        { id: "#p", type: "Web3PublicProfile", serviceEndpoint: "vitalik.eth" },
      ],
    };
    expect(didDocumentProblem(doc, DID)).toBeNull();
  });

  const cases: Array<
    [string, (d: ReturnType<typeof full>) => unknown, RegExp]
  > = [
    ["a non-object", () => [DID], /must be a JSON object/],
    [
      "an id that is not a DID",
      (d) => ({ ...d, id: "https://example.com" }),
      /id must be a DID/,
    ],
    [
      "another DID's document",
      (d) => ({ ...d, id: "did:example:999" }),
      /the DID resolved/,
    ],
    [
      "a controller that is not a DID",
      (d) => ({ ...d, controller: "#me" }),
      /controller must be a DID/,
    ],
    [
      "a controller set holding a DID twice",
      (d) => ({ ...d, controller: [DID, DID] }),
      /controller is a set/,
    ],
    [
      "alsoKnownAs as a string",
      (d) => ({ ...d, alsoKnownAs: "https://x.test/" }),
      /alsoKnownAs must be a set/,
    ],
    [
      "alsoKnownAs with a space",
      (d) => ({ ...d, alsoKnownAs: ["https://x .test/"] }),
      /alsoKnownAs\[0\] must be a URI/,
    ],
    [
      "verificationMethod as a map",
      (d) => ({ ...d, verificationMethod: vm() }),
      /verificationMethod must be a set/,
    ],
    [
      "a method without a type",
      (d) => ({ ...d, verificationMethod: [vm({ type: undefined })] }),
      /\.type must be a string/,
    ],
    [
      "a method with an empty type",
      (d) => ({ ...d, verificationMethod: [vm({ type: "" })] }),
      /\.type must be a string/,
    ],
    [
      "a method without a controller",
      (d) => ({ ...d, verificationMethod: [vm({ controller: undefined })] }),
      /\.controller must be a DID/,
    ],
    [
      "a method whose controller is relative",
      (d) => ({ ...d, verificationMethod: [vm({ controller: "#me" })] }),
      /\.controller must be a DID/,
    ],
    [
      "a method id that is an https URL",
      (d) => ({ ...d, verificationMethod: [vm({ id: "https://x.test/k" })] }),
      /\.id must be a DID URL/,
    ],
    [
      "a network-path method id",
      (d) => ({ ...d, verificationMethod: [vm({ id: "//host/k" })] }),
      /\.id must be a DID URL/,
    ],
    [
      "one key in two properties",
      (d) => ({ ...d, verificationMethod: [vm({ publicKeyBase58: "6Mkha" })] }),
      /more than one property \(publicKeyMultibase, publicKeyBase58/,
    ],
    [
      "a JWK with d",
      (d) => ({
        ...d,
        verificationMethod: [
          vm({
            publicKeyMultibase: undefined,
            publicKeyJwk: { kty: "OKP", x: "a", d: "b" },
          }),
        ],
      }),
      /private member "d"/,
    ],
    [
      "a multibase with no known prefix",
      (d) => ({
        ...d,
        verificationMethod: [vm({ publicKeyMultibase: "x123" })],
      }),
      /no registered multibase prefix/,
    ],
    [
      "a base58btc key with an O",
      (d) => ({
        ...d,
        verificationMethod: [vm({ publicKeyMultibase: "zOops" })],
      }),
      /not valid base58btc/,
    ],
    [
      "a relationship as an empty set",
      (d) => ({ ...d, authentication: [] }),
      /authentication must be a set of one or more/,
    ],
    [
      "a relationship reference with a space",
      (d) => ({ ...d, keyAgreement: ["#key 1"] }),
      /keyAgreement\[0\] must be a DID URL/,
    ],
    [
      "a relationship holding a reference twice",
      (d) => ({ ...d, keyAgreement: ["#key-1", "#key-1"] }),
      /keyAgreement is a set/,
    ],
    [
      "service as a map",
      (d) => ({
        ...d,
        service: { id: "#s", type: "T", serviceEndpoint: "https://x.test/" },
      }),
      /service must be a set/,
    ],
    [
      "two services with one id, relative and absolute",
      (d) => ({
        ...d,
        service: [
          { id: "#s", type: "T", serviceEndpoint: "https://x.test/" },
          { id: `${DID}#s`, type: "T", serviceEndpoint: "https://y.test/" },
        ],
      }),
      /two services with the id did:example:123#s/,
    ],
    [
      "a service without a type",
      (d) => ({
        ...d,
        service: [{ id: "#s", serviceEndpoint: "https://x.test/" }],
      }),
      /service\[0\]\.type must be a string or a set/,
    ],
    [
      "a service without an endpoint",
      (d) => ({ ...d, service: [{ id: "#s", type: "T" }] }),
      /serviceEndpoint must be a URI, a map, or a set of one or more/,
    ],
    [
      "an empty endpoint set",
      (d) => ({
        ...d,
        service: [{ id: "#s", type: "T", serviceEndpoint: [] }],
      }),
      /serviceEndpoint must be a URI, a map, or a set of one or more/,
    ],
    [
      "an endpoint number",
      (d) => ({ ...d, service: [{ id: "#s", type: "T", serviceEndpoint: 7 }] }),
      /serviceEndpoint must be a URI or a map/,
    ],
    [
      // The W3C test suite's did:cheqd testnet DID, served 2026-12-13.
      "an endpoint that is a name, not a URI",
      (d) => ({
        ...d,
        service: [
          {
            id: "#organization-1",
            type: "LinkedOrganization",
            serviceEndpoint: [
              "Global Registrar Information Directory (GRID)",
              "https://opensource.unicc.org/un/unece/uncefact/gtr",
            ],
          },
        ],
      }),
      /service\[0\]\.serviceEndpoint\[0\] must be a URI \(§5\.4\)/,
    ],
  ];

  it.each(cases)("refuses %s", (_name, mutate, message) => {
    const problem = didDocumentProblem(mutate(full()), DID);
    expect(problem).toMatch(message);
    expect(problem).toMatch(/^The DID document /);
  });
});

describe("jwkProblem (RFC 7517, DID Core §5.2.1)", () => {
  it.each([
    [{ kty: "EC", crv: "P-256", x: "a", y: "b" }, null],
    [{ kty: "Unknown-But-A-String" }, null],
    [{ crv: "P-256" }, /kty/],
    [{ kty: "RSA", n: "a", e: "AQAB", p: "x" }, /private member "p"/],
    [{ kty: "oct", k: "secret" }, /private member "k"/],
    [{ kty: "AKP", pub: "a", priv: "b" }, /private member "priv"/],
    [{ kty: "EC", key_ops: ["verify", "verify"] }, /must not repeat/],
    [{ kty: "EC", use: 1 }, /use must be a string/],
    [{ kty: "EC", x5c: ["not base64!"] }, /x5c/],
    [{ kty: "EC", "x5t#S256": "a+b" }, /x5t#S256 must be base64url/],
    [{ kty: "EC", x5u: "not a uri" }, /x5u must be a URI/],
  ])("%j → %s", (jwk, expected) => {
    const problem = jwkProblem(jwk);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe("multibaseProblem (DID Core §5.2.1, the multibase table)", () => {
  it.each([
    [KEY, null],
    ["uAQID", null],
    ["mAQID", null],
    ["MAQI=", null],
    ["bagaaiera", null],
    ["f0aff", null],
    ["FDEADBEEF", null],
    ["Fdeadbeef", /not valid base16upper/],
    ["k51qzi5uqu5dl", null],
    ["z", /encodes no key/],
    ["", /multibase string/],
    ["fABC", /not valid base16/],
    ["f0a0", /not valid base16/],
    ["MAQI==", /not valid base64pad/],
    ["uA", /not valid base64url/],
    ["zl0", /not valid base58btc/],
    ["Qabc", /no registered multibase prefix/],
  ])("%j → %s", (value, expected) => {
    const problem = multibaseProblem(value);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe("servedContentType (owner's decision, 2026-12-13)", () => {
  const ld = { "@context": "https://www.w3.org/ns/did/v1", id: DID };
  it.each([
    ["application/did+ld+json", ld, "application/did+ld+json"],
    [undefined, ld, "application/did+ld+json"],
    [
      "application/did+ld+json",
      {
        "@context": ["https://www.w3.org/ns/did/v1", "https://x.test/"],
        id: DID,
      },
      "application/did+ld+json",
    ],
    // ThisDID's did:sol driver: the old context.
    [
      "application/did+ld+json",
      {
        "@context": ["https://w3id.org/did/v1.0", "https://w3id.org/sol/v1"],
        id: DID,
      },
      "application/did+json",
    ],
    ["application/did+ld+json", { id: DID }, "application/did+json"],
    // Archon's DID 1.1 label.
    [
      "application/did",
      { "@context": ["https://www.w3.org/TR/did-1.1"], id: DID },
      "application/did+json",
    ],
    ["application/did+json", ld, "application/did+json"],
    ["application/ld+json", ld, "application/did+json"],
  ])("%s, %j → %s", (label, document, expected) => {
    expect(servedContentType(document, label)).toBe(expected);
  });
});
