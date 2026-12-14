/**
 * The DID document check every served document passes, whichever step
 * answered (open item O1 of the CRD conformance check, owner's go 2026-12-13).
 *
 * DID Resolution CRD 2026-11-30 §4, statement 4 (6): a successful
 * resolution's didDocument "MUST be a DID document that is capable of being
 * represented in one of the conformant representations of the Decentralized
 * Identifiers (DIDs) v1.0 specification", and 4 (7): its `id` "MUST be string
 * equal to the DID that was resolved". The rules below are DID Core 1.0's
 * (W3C Recommendation, 2022-07-19), each cited where it is applied:
 *
 * - §4 and §6.2.2: the document is a map (a JSON object);
 * - §5.1.1 `id`, §5.1.2 `controller`, §5.1.3 `alsoKnownAs`;
 * - §5.2 `verificationMethod`: `id` a DID URL, `type` a string, `controller`
 *   a DID; §5.2.1 verification material: `publicKeyJwk` a JSON Web Key
 *   (RFC 7517) with no private member, `publicKeyMultibase` a multibase
 *   string, and never two properties for the same material;
 * - §5.3 the five verification relationships: a set of one or more
 *   verification methods, each embedded or referenced by DID URL;
 * - §5.4 `service`: `id` a URI, `type` a string or set of strings,
 *   `serviceEndpoint` a URI, a map, or a set of one or more of them, and no
 *   two services with the same `id` (a conforming consumer MUST produce an
 *   error);
 * - §4: a set holds no item twice;
 * - §3.2.2: URL values may be relative DID URLs, resolved against the DID;
 * - §6: DID Core 1.0 defines two representations, JSON
 *   (`application/did+json`) and JSON-LD (`application/did+ld+json`);
 *   servedContentType() labels the document with the one it conforms to.
 *
 * One rule is not applied, by the owner's decision of 2026-12-13: §5.4 also
 * asks that a serviceEndpoint string be "normalized according to the
 * Normalization and Comparison rules in RFC3986" and its scheme's rules.
 * Only its URI syntax is checked. For https that normal form ends a bare host
 * with "/" (RFC 9110 §4.2.3), and on 2026-12-13 8 of the 33 endpoints in
 * ThisDID's live answers did not (every did:plc, did:web:identity.foundation
 * and others). DID 1.1 (Candidate Recommendation, 2026-03-05) has dropped the
 * rule; ThisDID raises it with the W3C DID Working Group.
 *
 * Properties DID Core does not define (method extensions, other
 * relationships, other key formats) are left as they are: DID Core lets a
 * document carry them. A verification method type's own rules (Multikey's
 * header, a JWK's curve parameters) belong to that type's specification, not
 * to DID Core; drivers that implement them (did:webvh) apply them.
 */
import { isDid, isDidOrDidUrl } from "./did-syntax";
import { isUri, resolveAgainstDid } from "./uri";

export const DID_CORE_CONTEXT = "https://www.w3.org/ns/did/v1";
export const DID_JSON = "application/did+json";
export const DID_LD_JSON = "application/did+ld+json";

const RELATIONSHIPS = [
  "authentication",
  "assertionMethod",
  "keyAgreement",
  "capabilityInvocation",
  "capabilityDelegation",
] as const;

/**
 * Verification material properties that carry a public key. DID Core §5.2.1
 * defines publicKeyJwk and publicKeyMultibase; the others are the DID
 * Specification Registries' older encodings of the same material. A method
 * MUST NOT carry more than one of them. `blockchainAccountId` names an
 * account, not a key, so it may sit beside one.
 */
const PUBLIC_KEY_PROPERTIES = [
  "publicKeyJwk",
  "publicKeyMultibase",
  "publicKeyBase58",
  "publicKeyHex",
  "publicKeyPem",
] as const;

/**
 * JWK members of the private information class, by key type: IANA "JSON Web
 * Key Parameters" registry (read 2026-12-13). DID Core §5.2.1: the map "MUST
 * NOT contain "d", or any other members of the private information class".
 */
const PRIVATE_JWK_MEMBERS: Record<string, readonly string[]> = {
  EC: ["d"],
  OKP: ["d"],
  RSA: ["d", "p", "q", "dp", "dq", "qi", "oth"],
  oct: ["k"],
  AKP: ["priv"],
};

class Problem extends Error {}

function fail(detail: string): never {
  throw new Problem(detail);
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isMap(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** DID Core §4: a set is ordered and "does not contain the same item twice". */
function assertSet(items: readonly unknown[], place: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const key = canonical(item);
    if (seen.has(key)) fail(`${place} is a set and holds an item twice`);
    seen.add(key);
  }
}

// ---------------------------------------------------------------- multibase

/**
 * Prefixes of the multibase table (multiformats/multibase multibase.csv,
 * read 2026-12-13) and the characters each encoding allows. "Case
 * insensitive" encodings accept both cases, as the table says.
 */
const MULTIBASE: Record<
  string,
  { name: string; body?: RegExp; length?: (n: number, body: string) => boolean }
> = {
  "0": { name: "base2", body: /^[01]+$/ },
  "7": { name: "base8", body: /^[0-7]+$/ },
  "9": { name: "base10", body: /^[0-9]+$/ },
  f: { name: "base16", body: /^[0-9a-f]+$/, length: (n) => n % 2 === 0 },
  F: { name: "base16upper", body: /^[0-9A-F]+$/, length: (n) => n % 2 === 0 },
  v: { name: "base32hex", body: /^[0-9A-Va-v]+$/, length: base32Length },
  V: { name: "base32hexupper", body: /^[0-9A-Va-v]+$/, length: base32Length },
  t: { name: "base32hexpad", body: /^[0-9A-Va-v]+=*$/, length: base32Pad },
  T: { name: "base32hexpadupper", body: /^[0-9A-Va-v]+=*$/, length: base32Pad },
  b: { name: "base32", body: /^[A-Za-z2-7]+$/, length: base32Length },
  B: { name: "base32upper", body: /^[A-Za-z2-7]+$/, length: base32Length },
  c: { name: "base32pad", body: /^[A-Za-z2-7]+=*$/, length: base32Pad },
  C: { name: "base32padupper", body: /^[A-Za-z2-7]+=*$/, length: base32Pad },
  h: { name: "base32z", body: /^[ybndrfg8ejkmcpqxot1uwisza345h769]+$/ },
  k: { name: "base36", body: /^[0-9A-Za-z]+$/ },
  K: { name: "base36upper", body: /^[0-9A-Za-z]+$/ },
  R: {
    name: "base45",
    body: /^[0-9A-Z $%*+\-./:]+$/,
    length: (n) => n % 3 !== 1,
  },
  z: {
    name: "base58btc",
    body: /^[1-9A-HJ-NP-Za-km-z]+$/,
  },
  Z: {
    name: "base58flickr",
    body: /^[1-9a-km-zA-HJ-NP-Z]+$/,
  },
  m: { name: "base64", body: /^[A-Za-z0-9+/]+$/, length: base64Length },
  M: { name: "base64pad", body: /^[A-Za-z0-9+/]+=*$/, length: base64Pad },
  u: { name: "base64url", body: /^[A-Za-z0-9\-_]+$/, length: base64Length },
  U: { name: "base64urlpad", body: /^[A-Za-z0-9\-_]+=*$/, length: base64Pad },
  // Experimental encodings with no alphabet transcribed here: a payload is
  // required, its characters are not checked.
  p: { name: "proquint" },
  "\u{1F680}": { name: "base256emoji" },
};

/** RFC 4648 §6 without padding: a final quantum of 2, 4, 5 or 7 characters. */
function base32Length(n: number): boolean {
  return [0, 2, 4, 5, 7].includes(n % 8);
}

/** RFC 4648 §6 with padding: whole quanta, 0, 1, 3, 4 or 6 "=". */
function base32Pad(n: number, body: string): boolean {
  const pad = body.length - body.replace(/=+$/, "").length;
  return n % 8 === 0 && [0, 1, 3, 4, 6].includes(pad);
}

/** RFC 4648 §4/§5 without padding: never one character in the last quantum. */
function base64Length(n: number): boolean {
  return n % 4 !== 1;
}

/** RFC 4648 §4/§5 with padding: whole quanta, at most two "=". */
function base64Pad(n: number, body: string): boolean {
  const pad = body.length - body.replace(/=+$/, "").length;
  return n % 4 === 0 && pad <= 2;
}

/**
 * DID Core §5.2.1: publicKeyMultibase "MUST be a string representation of a
 * [MULTIBASE] encoded public key". The bytes are not interpreted: what they
 * must hold is the verification method type's concern.
 */
export function multibaseProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) {
    return "must be a multibase string";
  }
  const prefix = String.fromCodePoint(value.codePointAt(0)!);
  const body = value.slice(prefix.length);
  const encoding = MULTIBASE[prefix];
  if (!encoding) return `has no registered multibase prefix ('${prefix}')`;
  if (body.length === 0) return "encodes no key";
  if (
    (encoding.body && !encoding.body.test(body)) ||
    (encoding.length && !encoding.length(body.length, body))
  ) {
    return `is not valid ${encoding.name}`;
  }
  return null;
}

// ---------------------------------------------------------------------- JWK

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL = /^[A-Za-z0-9\-_]+$/;

/**
 * DID Core §5.2.1: publicKeyJwk "MUST be a map representing a JSON Web Key
 * that conforms to [RFC7517]" and MUST NOT contain a private member.
 * RFC 7517 §4: `kty` MUST be present; the members it defines have the types
 * it gives them (§4.2–4.9); `key_ops` MUST NOT repeat a value (§4.3).
 */
export function jwkProblem(value: unknown): string | null {
  if (!isMap(value)) return "must be a JSON Web Key object";
  if (typeof value.kty !== "string" || value.kty.length === 0) {
    return "must have kty (RFC 7517 §4.1)";
  }
  for (const member of ["d", ...(PRIVATE_JWK_MEMBERS[value.kty] ?? [])]) {
    if (member in value)
      return `must not contain the private member "${member}"`;
  }
  for (const member of ["use", "alg", "kid"]) {
    if (member in value && typeof value[member] !== "string") {
      return `${member} must be a string (RFC 7517 §4)`;
    }
  }
  if ("key_ops" in value) {
    const ops = value.key_ops;
    if (!Array.isArray(ops) || !ops.every((op) => typeof op === "string")) {
      return "key_ops must be an array of strings (RFC 7517 §4.3)";
    }
    if (new Set(ops).size !== ops.length) {
      return "key_ops must not repeat a value (RFC 7517 §4.3)";
    }
  }
  if ("x5u" in value && !(typeof value.x5u === "string" && isUri(value.x5u))) {
    return "x5u must be a URI (RFC 7517 §4.6)";
  }
  if ("x5c" in value) {
    const chain = value.x5c;
    if (
      !Array.isArray(chain) ||
      chain.length === 0 ||
      !chain.every(
        (c) => typeof c === "string" && c.length > 0 && BASE64.test(c),
      )
    ) {
      return "x5c must be a non-empty array of base64 certificates (RFC 7517 §4.7)";
    }
  }
  for (const member of ["x5t", "x5t#S256"]) {
    if (
      member in value &&
      !(
        typeof value[member] === "string" &&
        BASE64URL.test(value[member] as string)
      )
    ) {
      return `${member} must be base64url (RFC 7517 §4.8–4.9)`;
    }
  }
  return null;
}

// --------------------------------------------------------------- the document

function checkVerificationMethod(
  vm: unknown,
  did: string,
  place: string,
): void {
  if (!isMap(vm)) fail(`${place} must be a verification method map (§5.2)`);
  const id = typeof vm.id === "string" ? resolveAgainstDid(vm.id, did) : null;
  if (id === null || !isDidOrDidUrl(id)) {
    fail(`${place}.id must be a DID URL (§5.2, §3.2)`);
  }
  if (typeof vm.type !== "string" || vm.type.length === 0) {
    fail(
      `${place}.type must be a string naming one verification method type (§5.2)`,
    );
  }
  if (typeof vm.controller !== "string" || !isDid(vm.controller)) {
    fail(`${place}.controller must be a DID (§5.2, §3.1)`);
  }
  const keys = PUBLIC_KEY_PROPERTIES.filter((name) => vm[name] !== undefined);
  if (keys.length > 1) {
    fail(
      `${place} carries the same verification material in more than one property (${keys.join(", ")}; §5.2.1)`,
    );
  }
  if (vm.publicKeyJwk !== undefined) {
    const problem = jwkProblem(vm.publicKeyJwk);
    if (problem) fail(`${place}.publicKeyJwk ${problem} (§5.2.1)`);
  }
  if (vm.publicKeyMultibase !== undefined) {
    const problem = multibaseProblem(vm.publicKeyMultibase);
    if (problem) fail(`${place}.publicKeyMultibase ${problem} (§5.2.1)`);
  }
}

function checkUrl(
  value: unknown,
  did: string,
  place: string,
  rule: string,
): string {
  const absolute =
    typeof value === "string" ? resolveAgainstDid(value, did) : null;
  if (absolute === null) fail(`${place} must be a URI (${rule})`);
  return absolute;
}

function hasDidCoreContext(document: Record<string, unknown>): boolean {
  const context = document["@context"];
  return (Array.isArray(context) ? context[0] : context) === DID_CORE_CONTEXT;
}

/**
 * The DID Core 1.0 representation a checked document is served in (owner's
 * decision, 2026-12-13): the answering step's label when the document
 * conforms to it, otherwise application/did+json. The document is never
 * changed.
 *
 * - A document that passes didDocumentProblem() conforms to the JSON
 *   representation (§6.2), where a JSON-LD `@context` is a
 *   representation-specific entry kept as it is (§6.1). A JSON producer
 *   "MUST specify a media type of application/did+json" (§6.2.1).
 * - JSON-LD (§6.3.1) also needs `@context`: the DID Core context, alone or
 *   first. ThisDID's did:sol driver writes `https://w3id.org/did/v1.0`.
 * - A label DID Core 1.0 does not define is not kept: Archon labels some
 *   answers `application/did`, DID 1.1's media type, while DID Resolution §4
 *   names DID 1.0's representations.
 */
export function servedContentType(
  document: Record<string, unknown>,
  label: string | undefined,
): string {
  const media = (label ?? DID_LD_JSON).split(";")[0].trim().toLowerCase();
  return media === DID_LD_JSON && hasDidCoreContext(document)
    ? DID_LD_JSON
    : DID_JSON;
}

/**
 * Why `document` is not a DID document for `did`, or null when it is.
 * Section numbers in the answer are DID Core 1.0's.
 */
export function didDocumentProblem(
  document: unknown,
  did: string,
): string | null {
  try {
    check(document, did);
    return null;
  } catch (error) {
    if (error instanceof Problem) return `The DID document ${error.message}.`;
    throw error;
  }
}

function check(document: unknown, did: string): void {
  if (!isMap(document)) fail("must be a JSON object (§4, §6.2.2)");
  if (typeof document.id !== "string" || !isDid(document.id)) {
    fail("id must be a DID (§5.1.1)");
  }
  if (document.id !== did) {
    fail(`id must be the DID resolved, ${did} (DID Resolution §4)`);
  }

  if (document.controller !== undefined) {
    const controllers = Array.isArray(document.controller)
      ? document.controller
      : [document.controller];
    if (!controllers.every((c) => typeof c === "string" && isDid(c))) {
      fail("controller must be a DID or a set of DIDs (§5.1.2)");
    }
    assertSet(controllers, "controller");
  }

  if (document.alsoKnownAs !== undefined) {
    if (!Array.isArray(document.alsoKnownAs)) {
      fail("alsoKnownAs must be a set of URIs (§5.1.3)");
    }
    document.alsoKnownAs.forEach((uri, i) =>
      checkUrl(uri, did, `alsoKnownAs[${i}]`, "§5.1.3"),
    );
    assertSet(document.alsoKnownAs, "alsoKnownAs");
  }

  if (document.verificationMethod !== undefined) {
    if (!Array.isArray(document.verificationMethod)) {
      fail("verificationMethod must be a set of verification methods (§5.2)");
    }
    document.verificationMethod.forEach((vm, i) =>
      checkVerificationMethod(vm, did, `verificationMethod[${i}]`),
    );
    assertSet(document.verificationMethod, "verificationMethod");
  }

  for (const relationship of RELATIONSHIPS) {
    const value = document[relationship];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length === 0) {
      fail(
        `${relationship} must be a set of one or more verification methods (§5.3)`,
      );
    }
    value.forEach((entry, i) => {
      const place = `${relationship}[${i}]`;
      if (typeof entry === "string") {
        const reference = resolveAgainstDid(entry, did);
        if (reference === null || !isDidOrDidUrl(reference)) {
          fail(
            `${place} must be a DID URL referencing a verification method (§5.3, §5.2.2)`,
          );
        }
        return;
      }
      checkVerificationMethod(entry, did, place);
    });
    assertSet(value, relationship);
  }

  if (document.service !== undefined) {
    if (!Array.isArray(document.service)) {
      fail("service must be a set of services (§5.4)");
    }
    const ids = new Set<string>();
    document.service.forEach((service, i) => {
      const place = `service[${i}]`;
      if (!isMap(service)) fail(`${place} must be a service map (§5.4)`);
      const id = checkUrl(service.id, did, `${place}.id`, "§5.4");
      if (ids.has(id)) fail(`has two services with the id ${id} (§5.4)`);
      ids.add(id);
      const type = service.type;
      if (Array.isArray(type)) {
        if (!type.every((t) => typeof t === "string")) {
          fail(`${place}.type must be a string or a set of strings (§5.4)`);
        }
        assertSet(type, `${place}.type`);
      } else if (typeof type !== "string") {
        fail(`${place}.type must be a string or a set of strings (§5.4)`);
      }
      const endpoint = service.serviceEndpoint;
      const endpoints = Array.isArray(endpoint) ? endpoint : [endpoint];
      if (endpoint === undefined || endpoints.length === 0) {
        fail(
          `${place}.serviceEndpoint must be a URI, a map, or a set of one or more of them (§5.4)`,
        );
      }
      endpoints.forEach((value, j) => {
        const where = Array.isArray(endpoint)
          ? `${place}.serviceEndpoint[${j}]`
          : `${place}.serviceEndpoint`;
        if (isMap(value)) return;
        if (typeof value !== "string") {
          fail(`${where} must be a URI or a map (§5.4)`);
        }
        checkUrl(value, did, where, "§5.4");
      });
      if (Array.isArray(endpoint))
        assertSet(endpoint, `${place}.serviceEndpoint`);
    });
    assertSet(document.service, "service");
  }
}
