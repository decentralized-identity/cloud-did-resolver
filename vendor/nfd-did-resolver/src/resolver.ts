/**
 * did:nfd resolver for the DIF `did-resolver` interface.
 *
 * A port of TxnLab's reference driver (TxnLab/nfd-did at v0.1.1, `80a71b8`,
 * the image the DIF Universal Resolver runs; see REFERENCE-MAP.md) that reads
 * NFDs straight from the Algorand blockchain through an algod node's REST API
 * — no SDK, no indexer, no API key:
 *
 *  - an NFD name is looked up in the NFD Registry application (760937186 on
 *    mainnet): its box `SHA-256("name/" + name)` holds the NFD's ASA and
 *    application ids as two big-endian uint64s; without that box, the V1
 *    logic-signature account's local state carries `i.appid`;
 *  - the NFD application's global state carries the internal `i.*`
 *    properties, its boxes the user-defined `u.*` and verified `v.*` ones;
 *  - the document is built as the did:nfd specification's "DID Document
 *    Construction" (7.1) says: the owner's Ed25519 key and its X25519
 *    key-agreement key, verified Algorand accounts, `u.keys`, the services
 *    and `alsoKnownAs`; an expired, unowned, for-sale or explicitly
 *    deactivated NFD resolves to a minimal, deactivated document (7.4, 8.4);
 *  - `did:nfd:<ADDRESS>` is reverse resolution (5.2, 8.5): the address's key,
 *    and the NFDs the registry's `SHA-256("addr/algo/" + key)` box lists, in
 *    `alsoKnownAs`.
 *
 * Where the specification's normative text and the reference driver differ,
 * this package follows the specification; each case is listed in
 * REFERENCE-MAP.md.
 */
import type {
  DIDResolutionOptions,
  DIDResolutionResult,
  DIDResolver,
  ParsedDID,
  Resolvable,
} from "did-resolver";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256, sha512_256 } from "@noble/hashes/sha2.js";
import { base32nopad, base58, base64 } from "@scure/base";
import { applyRepresentation, DID_LD_JSON } from "./representation.js";

export interface NfdResolverOptions {
  /** algod REST base URL; default Nodely's public mainnet node. */
  algodUrl?: string;
  /** Sent as `X-Algo-API-Token` when set (Nodely's public node needs none). */
  algodToken?: string;
  /** NFD Registry application id; default 760937186 (mainnet). */
  registryAppId?: number | bigint;
  /** Per-request bound in milliseconds; default 6000. */
  timeoutMs?: number;
  /** Injected fetch (tests, platform guards); default the global fetch. */
  fetch?: typeof fetch;
  /** Clock in milliseconds, for the expiration check; default Date.now. */
  now?: () => number;
}

export const DEFAULT_ALGOD_URL = "https://mainnet-api.4160.nodely.dev";
export const DEFAULT_REGISTRY_APP_ID = 760937186n;
const DEFAULT_TIMEOUT_MS = 6000;

const METHOD_PREFIX = "did:nfd:";
/** 5.1: a root or single-segment NFD name. */
const NFD_NAME = /^([a-z0-9]{1,27}\.){1,2}algo$/;
/** 5.2: an uppercase base32 Algorand address. */
const ALGORAND_ADDRESS = /^[A-Z2-7]{58}$/;

const CONTEXTS = [
  "https://www.w3.org/ns/did/v1",
  "https://w3id.org/security/suites/ed25519-2020/v1",
  "https://w3id.org/security/suites/x25519-2020/v1",
];
const ED25519_TYPE = "Ed25519VerificationKey2020";
const X25519_TYPE = "X25519KeyAgreementKey2020";

/** The boxes the reference reads (FetchNfdDidVals); `*` is a prefix match. */
const PROPERTY_FILTER = [
  "u.website",
  "u.url",
  "u.service",
  "u.keys",
  "u.controller",
  "u.alsoKnownAs",
  "u.deactivated",
  "u.name",
  "u.bio",
  "u.avatar",
  "u.banner",
  "u.twitter",
  "u.discord",
  "u.telegram",
  "u.github",
  "u.linkedin",
  "v.domain",
  "v.blueskydid",
  "v.avatar",
  "v.banner",
  "v.twitter",
  "v.discord",
  "v.telegram",
  "v.github",
  "v.linkedin",
  "v.caAlgo*",
];

/** Internal keys whose 8-byte values are big-endian uint64s (reference). */
const UINT64_KEYS = new Set([
  "i.timeCreated",
  "i.timeChanged",
  "i.expirationTime",
  "i.sellamt",
  "i.asaid",
]);

/** 7.1 step 12: platform, fragment and URL template, in this order. */
const SOCIAL_PLATFORMS: ReadonlyArray<readonly [string, string, string]> = [
  ["twitter", "#twitter", "https://x.com/"],
  ["discord", "#discord", "https://discord.com/users/"],
  ["telegram", "#telegram", "https://t.me/"],
  ["github", "#github", "https://github.com/"],
  ["linkedin", "#linkedin", "https://linkedin.com/in/"],
  ["blueskydid", "#bluesky", "https://bsky.app/profile/"],
];

// ── Results ──────────────────────────────────────────────────────────────────

class ResolveFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function errorResult(code: string, message: string): DIDResolutionResult {
  return {
    didResolutionMetadata: { error: code, message },
    didDocument: null,
    didDocumentMetadata: {},
  };
}

// ── Encodings ────────────────────────────────────────────────────────────────

const utf8 = new TextEncoder();
/** Non-fatal: invalid UTF-8 becomes U+FFFD, as Go's JSON encoder writes it. */
const text = new TextDecoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uint64BE(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

function readUint64BE(bytes: Uint8Array, offset: number): bigint {
  return new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getBigUint64(offset);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/** Byte-order comparison of strings, as Go's sort.Strings orders them. */
function compareStrings(a: string, b: string): number {
  return compareBytes(utf8.encode(a), utf8.encode(b));
}

/** An Algorand address: base32(key ‖ last 4 bytes of SHA-512/256(key)). */
function encodeAddress(publicKey: Uint8Array): string {
  const checksum = sha512_256(publicKey).subarray(28, 32);
  return base32nopad.encode(concat(publicKey, checksum));
}

/** The 32-byte key of a checksummed Algorand address, or undefined. */
export function decodeAddress(address: string): Uint8Array | undefined {
  if (!ALGORAND_ADDRESS.test(address)) return undefined;
  let decoded: Uint8Array;
  try {
    decoded = base32nopad.decode(address);
  } catch {
    return undefined;
  }
  if (decoded.length !== 36) return undefined;
  const key = decoded.subarray(0, 32);
  const checksum = sha512_256(key).subarray(28, 32);
  return compareBytes(checksum, decoded.subarray(32)) === 0
    ? key.slice()
    : undefined;
}

/** The address of application `appId` (go-algorand-sdk GetApplicationAddress). */
export function applicationAddress(appId: bigint): string {
  return encodeAddress(
    sha512_256(concat(utf8.encode("appID"), uint64BE(appId))),
  );
}

function uvarint(value: number): Uint8Array {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return Uint8Array.from(out);
}

/**
 * The V1 name-lookup logic signature's address (reference getLookupLSIG):
 * the template program with the registry id in bytes 6–13, then the
 * uvarint-prefixed `prefix + lookup` as its bytecblock constant; the
 * address is SHA-512/256("Program" ‖ program).
 */
export function lookupLsigAddress(
  prefix: string,
  lookup: string,
  registryAppId: bigint,
): string {
  const template = Uint8Array.from([
    0x05, 0x20, 0x01, 0x01, 0x80, 0x08, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
    0x07, 0x08, 0x17, 0x35, 0x00, 0x31, 0x18, 0x34, 0x00, 0x12, 0x31, 0x10,
    0x81, 0x06, 0x12, 0x10, 0x31, 0x19, 0x22, 0x12, 0x31, 0x19, 0x81, 0x00,
    0x12, 0x11, 0x10, 0x40, 0x00, 0x01, 0x00, 0x22, 0x43, 0x26, 0x01,
  ]);
  template.set(uint64BE(registryAppId), 6);
  const constant = utf8.encode(prefix + lookup);
  const program = concat(template, uvarint(constant.length), constant);
  return encodeAddress(sha512_256(concat(utf8.encode("Program"), program)));
}

/** 10.2: base58btc multibase of the Ed25519 multicodec (0xed01) and the key. */
function ed25519Multibase(publicKey: Uint8Array): string {
  return `z${base58.encode(concat(Uint8Array.from([0xed, 0x01]), publicKey))}`;
}

/**
 * 10.3: the X25519 key for an Ed25519 key (birational map to Montgomery
 * form), multibase with the X25519 multicodec (0xec01); undefined when the
 * bytes are no curve point, where the reference leaves keyAgreement out.
 */
function x25519Multibase(publicKey: Uint8Array): string | undefined {
  try {
    ed25519.Point.fromBytes(publicKey);
    const montgomery = ed25519.utils.toMontgomery(publicKey);
    return `z${base58.encode(concat(Uint8Array.from([0xec, 0x01]), montgomery))}`;
  } catch {
    return undefined;
  }
}

// ── algod ────────────────────────────────────────────────────────────────────

interface AlgodAnswer {
  status: 200 | 404;
  body: Record<string, unknown>;
}

interface TealKeyValue {
  key?: unknown;
  value?: { type?: unknown; bytes?: unknown; uint?: unknown };
}

class Algod {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly doFetch: typeof fetch;

  constructor(
    url: string,
    token: string | undefined,
    doFetch: typeof fetch,
    private readonly timeoutMs: number,
  ) {
    this.base = url.replace(/\/+$/, "");
    this.headers = {
      accept: "application/json",
      ...(token ? { "X-Algo-API-Token": token } : {}),
    };
    this.doFetch = doFetch;
  }

  /** GET a path; 200 and 404 are answers, anything else a network failure. */
  async get(path: string): Promise<AlgodAnswer> {
    const doFetch = this.doFetch;
    let response: Response;
    try {
      response = await doFetch(`${this.base}${path}`, {
        headers: this.headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new ResolveFailure(
        "internalError",
        `algod request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status !== 200 && response.status !== 404) {
      throw new ResolveFailure(
        "internalError",
        `algod answered HTTP ${response.status}`,
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new ResolveFailure(
        "internalError",
        "algod answered with a body that is not JSON",
      );
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ResolveFailure(
        "internalError",
        "algod answered with a body that is not a JSON object",
      );
    }
    return {
      status: response.status as 200 | 404,
      body: body as Record<string, unknown>,
    };
  }

  box(appId: bigint, name: Uint8Array): Promise<AlgodAnswer> {
    return this.get(
      `/v2/applications/${appId}/box?name=${encodeURIComponent(`b64:${base64.encode(name)}`)}`,
    );
  }
}

function bytesOf(value: unknown, what: string): Uint8Array {
  if (typeof value !== "string") {
    throw new ResolveFailure("internalError", `algod gave no ${what}`);
  }
  try {
    return base64.decode(value);
  } catch {
    throw new ResolveFailure(
      "internalError",
      `algod gave a ${what} that is not base64`,
    );
  }
}

function globalState(app: Record<string, unknown>): TealKeyValue[] {
  const params = app.params as Record<string, unknown> | undefined;
  const state = params?.["global-state"];
  return Array.isArray(state) ? (state as TealKeyValue[]) : [];
}

/** A big-endian uint64 stored as bytes under `key` (reference FetchBToIFromState). */
function uint64FromState(state: TealKeyValue[], key: string): bigint {
  for (const entry of state) {
    if (typeof entry.key !== "string") continue;
    if (text.decode(base64.decode(entry.key)) !== key) continue;
    if (entry.value?.type !== 1 || typeof entry.value.bytes !== "string") {
      return 0n;
    }
    const value = base64.decode(entry.value.bytes);
    return value.length >= 8 ? readUint64BE(value, 0) : 0n;
  }
  return 0n;
}

// ── NFD properties ───────────────────────────────────────────────────────────

export interface NfdProperties {
  internal: Record<string, string>;
  userDefined: Record<string, string>;
  verified: Record<string, string>;
}

/** The registry's application id for a name, or undefined when there is none. */
async function findAppId(
  algod: Algod,
  registry: bigint,
  name: string,
): Promise<bigint | undefined> {
  const box = await algod.box(registry, sha256(utf8.encode(`name/${name}`)));
  if (box.status === 200) {
    // {ASA id}{application id}, packed big-endian uint64s.
    const value = bytesOf(box.body.value, "registry box value");
    if (value.length !== 16) {
      throw new ResolveFailure(
        "internalError",
        `the registry's box for ${name} holds ${value.length} bytes, not 16`,
      );
    }
    return readUint64BE(value, 8);
  }
  // No V2 box: the V1 logic-signature account's local state.
  const account = await algod.get(
    `/v2/accounts/${lookupLsigAddress("name/", name, registry)}/applications/${registry}`,
  );
  if (account.status === 404) return undefined;
  const local = account.body["app-local-state"] as
    Record<string, unknown> | undefined;
  const keyValue = Array.isArray(local?.["key-value"])
    ? (local["key-value"] as TealKeyValue[])
    : [];
  const appId = uint64FromState(keyValue, "i.appid");
  return appId === 0n ? undefined : appId;
}

function matchesFilter(name: string): boolean {
  return PROPERTY_FILTER.some((entry) =>
    entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : name === entry,
  );
}

/** Up to n 32-byte keys packed in a `.as` value, zero keys skipped. */
function packedAddresses(value: Uint8Array): string[] {
  if (value.length % 32 !== 0) {
    throw new Error(`data length ${value.length} is not a multiple of 32`);
  }
  const addresses: string[] = [];
  for (let offset = 0; offset < value.length; offset += 32) {
    const key = value.subarray(offset, offset + 32);
    if (key.every((b) => b === 0)) continue;
    addresses.push(encodeAddress(key));
  }
  return addresses;
}

/**
 * Global state and box values as `i.*`, `u.*` and `v.*` properties
 * (reference FetchAllStateAsNFDProperties). Boxes are read in name order,
 * where the reference's map iteration leaves their order open.
 */
export function decodeProperties(
  state: Array<{
    key: Uint8Array;
    type: number;
    bytes?: Uint8Array;
    uint?: bigint;
  }>,
  boxes: Array<{ name: string; value: Uint8Array }>,
): NfdProperties {
  const properties: NfdProperties = {
    internal: {},
    userDefined: {},
    verified: {},
  };
  const caAlgo: string[] = [];
  const store = (key: string, value: string): void => {
    const prefix = key.slice(0, 2);
    const name = key.slice(2);
    if (prefix === "i.") properties.internal[name] = value;
    else if (prefix === "u.") properties.userDefined[name] = value;
    else if (prefix === "v.") properties.verified[name] = value;
  };
  const processBytes = (key: string, value: Uint8Array): void => {
    if (key.endsWith(".as")) {
      try {
        caAlgo.push(...packedAddresses(value));
        return;
      } catch (error) {
        // The reference stores the decoding error under the raw key.
        store(key, (error as Error).message);
        return;
      }
    }
    if (value.length === 32 && key.endsWith(".a")) {
      store(key.slice(0, -2), encodeAddress(value));
    } else if (UINT64_KEYS.has(key) && value.length === 8) {
      store(key, readUint64BE(value, 0).toString());
    } else {
      store(key, text.decode(value));
    }
  };
  const sorted = [...state].sort((a, b) => compareBytes(a.key, b.key));
  for (const entry of sorted) {
    const key = text.decode(entry.key);
    if (entry.type === 1) processBytes(key, entry.bytes ?? new Uint8Array());
    else if (entry.type === 2) store(key, (entry.uint ?? 0n).toString());
    else store(key, "unknown");
  }
  for (const box of [...boxes].sort((a, b) => compareStrings(a.name, b.name))) {
    processBytes(box.name, box.value);
  }
  if (caAlgo.length > 0) properties.verified.caAlgo = caAlgo.join(",");
  properties.userDefined = mergeSplitProperties(properties.userDefined);
  return properties;
}

/** `bio_00`, `bio_01`, … joined into `bio`, in key order (reference MergeNFDProperties). */
function mergeSplitProperties(
  values: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const original of Object.keys(values).sort(compareStrings)) {
    const key = /^.+_[0-9]{2}$/.test(original)
      ? original.slice(0, -3)
      : original;
    merged[key] =
      key in merged ? merged[key] + values[original] : values[original];
  }
  return merged;
}

async function fetchProperties(
  algod: Algod,
  appId: bigint,
): Promise<NfdProperties> {
  const app = await algod.get(`/v2/applications/${appId}`);
  if (app.status === 404) {
    throw new ResolveFailure(
      "internalError",
      `the NFD Registry names application ${appId}, which does not exist`,
    );
  }
  const list = await algod.get(`/v2/applications/${appId}/boxes`);
  if (list.status === 404) {
    throw new ResolveFailure(
      "internalError",
      `algod has no box list for application ${appId}`,
    );
  }
  const names = (Array.isArray(list.body.boxes) ? list.body.boxes : [])
    .map((box) => bytesOf((box as { name?: unknown }).name, "box name"))
    .filter((name) => matchesFilter(text.decode(name)));
  const boxes = await Promise.all(
    names.map(async (name) => {
      const box = await algod.box(appId, name);
      if (box.status === 404) {
        throw new ResolveFailure(
          "internalError",
          `box ${text.decode(name)} of application ${appId} is listed but missing`,
        );
      }
      return {
        name: text.decode(name),
        value: bytesOf(box.body.value, "box value"),
      };
    }),
  );
  const state = globalState(app.body).flatMap((entry) => {
    if (typeof entry.key !== "string") return [];
    const type = Number(entry.value?.type);
    return [
      {
        key: base64.decode(entry.key),
        type,
        bytes:
          typeof entry.value?.bytes === "string"
            ? base64.decode(entry.value.bytes)
            : undefined,
        uint:
          typeof entry.value?.uint === "number"
            ? BigInt(entry.value.uint)
            : undefined,
      },
    ];
  });
  return decodeProperties(state, boxes);
}

function parseUnsigned(value: string | undefined): bigint {
  return value !== undefined && /^[0-9]+$/.test(value) ? BigInt(value) : 0n;
}

/** 8.4: `i.expirationTime` in the past (0 never expires). */
function isExpired(properties: NfdProperties, nowMs: number): boolean {
  const expiration = parseUnsigned(properties.internal.expirationTime);
  return expiration !== 0n && BigInt(Math.floor(nowMs)) > expiration * 1000n;
}

/** 8.4: not for sale, and not reverted to the NFD application's own account. */
function isOwned(appId: bigint, properties: NfdProperties): boolean {
  if (parseUnsigned(properties.internal.sellamt) !== 0n) return false;
  return properties.internal.owner !== applicationAddress(appId);
}

/** `major.minor` at least as given (reference IsContractVersionAtLeast). */
function versionAtLeast(version: string | undefined, major: number): boolean {
  const match = /^(\d+)\.(\d+)/.exec(version ?? "");
  return match !== null && Number(match[1]) >= major;
}

// ── Document ─────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

function rfc3339(seconds: string | undefined): string | undefined {
  if (seconds === undefined || !/^-?[0-9]+$/.test(seconds)) return undefined;
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime())
    ? undefined
    : date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A JSON array of objects, else undefined (a failed unmarshal drops them all). */
function jsonObjects(
  value: string | undefined,
  stringMembers: readonly string[],
): Json[] | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return undefined;
    }
    for (const member of stringMembers) {
      const v = (item as Json)[member];
      if (v !== undefined && typeof v !== "string") return undefined;
    }
  }
  return parsed as Json[];
}

function jsonStrings(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((v) => typeof v === "string")
      ? (parsed as string[])
      : undefined;
  } catch {
    return undefined;
  }
}

/** 7.1: the DID document of an active NFD. */
export function buildDocument(did: string, properties: NfdProperties): Json {
  const { internal, userDefined, verified } = properties;
  // 7.1 steps 5 and 14: u.controller, when set, controls the document and
  // the owner's verification method.
  const controller = userDefined.controller || did;
  const verificationMethod: Json[] = [];
  const keyAgreement: Json[] = [];
  const authentication: string[] = [];
  const assertionMethod: string[] = [];

  const ownerKey = internal.owner ? decodeOwner(internal.owner) : undefined;
  if (ownerKey) {
    const owner = {
      id: `${did}#owner`,
      type: ED25519_TYPE,
      controller,
      publicKeyMultibase: ed25519Multibase(ownerKey),
    };
    verificationMethod.push(owner);
    authentication.push(owner.id);
    assertionMethod.push(owner.id);
    const x25519 = x25519Multibase(ownerKey);
    if (x25519) {
      keyAgreement.push({
        id: `${did}#x25519-owner`,
        type: X25519_TYPE,
        controller: did,
        publicKeyMultibase: x25519,
      });
    }
  }

  // Step 7: verified Algorand accounts, indexed by their place in the list.
  if (verified.caAlgo) {
    verified.caAlgo.split(",").forEach((raw, index) => {
      const key = decodeOwner(raw.trim());
      if (!key) return;
      verificationMethod.push({
        id: `${did}#algo-${index}`,
        type: ED25519_TYPE,
        controller: did,
        publicKeyMultibase: ed25519Multibase(key),
      });
    });
  }

  // Step 8: additional verification methods from u.keys.
  const extraKeys = jsonObjects(userDefined.keys, [
    "id",
    "type",
    "controller",
    "publicKeyMultibase",
    "blockchainAccountId",
  ]);
  for (const key of extraKeys ?? []) {
    const id = typeof key.id === "string" ? key.id : "";
    verificationMethod.push({
      ...key,
      id: id.startsWith(did) ? id : `${did}${id}`,
      controller:
        typeof key.controller === "string" && key.controller !== ""
          ? key.controller
          : did,
    });
  }

  // Step 9: services from u.service, then #web by strict priority.
  let service: Json[] =
    jsonObjects(userDefined.service, ["id", "type"])?.map((entry) => {
      const id = typeof entry.id === "string" ? entry.id : "";
      return { ...entry, id: id.startsWith(did) ? id : `${did}${id}` };
    }) ?? [];
  const webUrl = verified.domain || userDefined.website || userDefined.url;
  if (webUrl) {
    const web = {
      id: `${did}#web`,
      type: "LinkedDomains",
      serviceEndpoint: webUrl,
    };
    const at = service.findIndex((entry) => entry.id === web.id);
    if (at >= 0) service[at] = web;
    else service = [web, ...service];
  }
  const existing = new Set(service.map((entry) => entry.id));

  // Step 10: #profile.
  const avatar = verified.avatar || userDefined.avatar;
  const banner = verified.banner || userDefined.banner;
  const name = userDefined.name;
  const bio = userDefined.bio;
  if (!existing.has(`${did}#profile`) && (name || bio || avatar || banner)) {
    service.push({
      id: `${did}#profile`,
      type: "NFDProfile",
      serviceEndpoint: {
        ...(name ? { name } : {}),
        ...(bio ? { bio } : {}),
        ...(avatar ? { avatar } : {}),
        ...(banner ? { banner } : {}),
      },
    });
  }

  // Step 11: #deposit — the first verified account, else the owner.
  if (!existing.has(`${did}#deposit`)) {
    const deposit = verified.caAlgo
      ? verified.caAlgo.split(",")[0]
      : internal.owner;
    if (deposit) {
      service.push({
        id: `${did}#deposit`,
        type: "AlgorandDepositAccount",
        serviceEndpoint: deposit,
      });
    }
  }

  // Step 12: social media, verified handles first.
  for (const [key, fragment, prefix] of SOCIAL_PLATFORMS) {
    const handle = verified[key] || userDefined[key];
    if (!handle || existing.has(`${did}${fragment}`)) continue;
    service.push({
      id: `${did}${fragment}`,
      type: "SocialMedia",
      serviceEndpoint: handle.startsWith(prefix)
        ? handle
        : `${prefix}${handle}`,
    });
  }

  // Step 13: alsoKnownAs — the verified Bluesky DID first.
  const alsoKnownAs = [
    ...(verified.blueskydid ? [verified.blueskydid] : []),
    ...(jsonStrings(userDefined.alsoKnownAs) ?? []),
  ];

  return {
    "@context": CONTEXTS,
    id: did,
    controller,
    ...(verificationMethod.length > 0 ? { verificationMethod } : {}),
    ...(authentication.length > 0 ? { authentication } : {}),
    ...(assertionMethod.length > 0 ? { assertionMethod } : {}),
    ...(keyAgreement.length > 0 ? { keyAgreement } : {}),
    ...(service.length > 0 ? { service } : {}),
    ...(alsoKnownAs.length > 0 ? { alsoKnownAs } : {}),
  };
}

/** The key of an address read from the chain (base32, no checksum check, as the reference). */
function decodeOwner(address: string): Uint8Array | undefined {
  if (address.length !== 58) return undefined;
  try {
    const decoded = base32nopad.decode(address.toUpperCase());
    return decoded.length === 36 ? decoded.slice(0, 32) : undefined;
  } catch {
    return undefined;
  }
}

// ── Resolution ───────────────────────────────────────────────────────────────

async function resolveName(
  algod: Algod,
  registry: bigint,
  did: string,
  name: string,
  nowMs: number,
): Promise<DIDResolutionResult> {
  const appId = await findAppId(algod, registry, name);
  if (appId === undefined) {
    return errorResult("notFound", `the NFD Registry has no NFD named ${name}`);
  }
  const properties = await fetchProperties(algod, appId);
  // An expired or unowned NFD's properties are ignored (reference FetchNFD).
  const ignored = isExpired(properties, nowMs) || !isOwned(appId, properties);
  const deactivated = ignored || properties.userDefined.deactivated === "true";
  if (
    !ignored &&
    properties.verified.blueskydid &&
    !versionAtLeast(properties.internal.ver, 3)
  ) {
    // The reference refuses a verified Bluesky DID on a contract before 3.0.
    throw new ResolveFailure(
      "internalError",
      `the NFD contract (version ${properties.internal.ver ?? "unknown"}) is older than 3.0 and cannot carry a verified Bluesky DID`,
    );
  }
  if (deactivated) {
    // 7.4: a minimal document.
    return {
      didResolutionMetadata: { contentType: DID_LD_JSON },
      didDocument: { "@context": CONTEXTS, id: did } as never,
      didDocumentMetadata: { deactivated: true, nfdAppId: Number(appId) },
    };
  }
  const created = rfc3339(properties.internal.timeCreated);
  const updated = rfc3339(properties.internal.timeChanged);
  return {
    didResolutionMetadata: { contentType: DID_LD_JSON },
    didDocument: buildDocument(did, properties) as never,
    didDocumentMetadata: {
      ...(created ? { created } : {}),
      ...(updated ? { updated } : {}),
      deactivated: false,
      nfdAppId: Number(appId),
    },
  };
}

/** 8.5: reverse resolution of `did:nfd:<ADDRESS>`. */
async function resolveAddress(
  algod: Algod,
  registry: bigint,
  did: string,
  key: Uint8Array,
): Promise<DIDResolutionResult> {
  const box = await algod.box(
    registry,
    sha256(concat(utf8.encode("addr/algo/"), key)),
  );
  const names: string[] = [];
  if (box.status === 200) {
    const value = bytesOf(box.body.value, "registry box value");
    if (value.length % 8 !== 0) {
      throw new ResolveFailure(
        "internalError",
        `the registry's address box holds ${value.length} bytes, not a multiple of 8`,
      );
    }
    for (let offset = 0; offset < value.length; offset += 8) {
      const appId = readUint64BE(value, offset);
      if (appId === 0n) continue;
      const app = await algod.get(`/v2/applications/${appId}`);
      if (app.status === 404) continue; // an NFD application since deleted
      for (const entry of globalState(app.body)) {
        if (
          typeof entry.key === "string" &&
          text.decode(base64.decode(entry.key)) === "i.name" &&
          typeof entry.value?.bytes === "string"
        ) {
          names.push(text.decode(base64.decode(entry.value.bytes)));
          break;
        }
      }
    }
  }
  const owner = {
    id: `${did}#owner`,
    type: ED25519_TYPE,
    controller: did,
    publicKeyMultibase: ed25519Multibase(key),
  };
  const x25519 = x25519Multibase(key);
  return {
    didResolutionMetadata: { contentType: DID_LD_JSON },
    didDocument: {
      "@context": CONTEXTS,
      id: did,
      verificationMethod: [owner],
      authentication: [owner.id],
      assertionMethod: [owner.id],
      ...(x25519
        ? {
            keyAgreement: [
              {
                id: `${did}#x25519-owner`,
                type: X25519_TYPE,
                controller: did,
                publicKeyMultibase: x25519,
              },
            ],
          }
        : {}),
      // 8.5: an address without NFDs has an empty alsoKnownAs.
      alsoKnownAs: names.map((name) => `${METHOD_PREFIX}${name}`),
    } as never,
    didDocumentMetadata: { deactivated: false },
  };
}

export function getResolver(options: NfdResolverOptions = {}): {
  nfd: DIDResolver;
} {
  const registry = BigInt(options.registryAppId ?? DEFAULT_REGISTRY_APP_ID);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;

  async function resolve(
    did: string,
    parsed: ParsedDID,
    _resolver: Resolvable,
    resolutionOptions: DIDResolutionOptions = {},
  ): Promise<DIDResolutionResult> {
    // 8.3: did:nfd keeps no versions.
    for (const name of ["versionId", "versionTime"]) {
      if (resolutionOptions[name] !== undefined) {
        return errorResult(
          "featureNotSupported",
          `did:nfd keeps no versions: the document always reflects the current on-chain state, so \`${name}\` is not supported`,
        );
      }
    }
    const id = parsed.id;
    const algod = new Algod(
      options.algodUrl ?? DEFAULT_ALGOD_URL,
      options.algodToken,
      doFetch,
      timeoutMs,
    );
    try {
      let result: DIDResolutionResult;
      if (NFD_NAME.test(id)) {
        result = await resolveName(algod, registry, did, id, now());
      } else {
        const key = decodeAddress(id);
        if (!key) {
          return errorResult(
            "invalidDid",
            "the identifier is neither an NFD name (name.algo or segment.name.algo, a-z and 0-9, 1 to 27 characters a label) nor a checksummed uppercase Algorand address",
          );
        }
        result = await resolveAddress(algod, registry, did, key);
      }
      return applyRepresentation(result, resolutionOptions.accept);
    } catch (error) {
      if (error instanceof ResolveFailure) {
        return errorResult(error.code, error.message);
      }
      return errorResult(
        "internalError",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  return { nfd: resolve };
}
