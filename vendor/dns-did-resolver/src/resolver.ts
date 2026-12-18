/**
 * did:dns resolver for the DIF `did-resolver` interface.
 *
 * A clean-room implementation of the did:dns method specification
 * (https://danubetech.github.io/did-method-dns/) over DNS-over-HTTPS:
 * sequential URI records `_key1._did.<domain>`, `_key2._did.<domain>`, … (the
 * specification does not say how record names are found; this is the
 * reference driver's convention) each holding a did:key DID. The document is
 * built by the specification's Read text, not its example, where the two
 * disagree (owner, 2026-12-15):
 * - each did:key is resolved offline via `key-did-resolver` (the only network
 *   I/O is DoH), and its signature verification method (the first, did:key's
 *   Document Creation Algorithm step 6) is copied with `id` `<did>#<id>`, `<id>`
 *   the record name's label (`key1`), and `controller` the input DID;
 * - `authentication` and `assertionMethod` hold each method's id;
 * - notFound only when the domain name does not exist (step 4); an existing
 *   domain without matching records resolves to a document with only its `id`.
 * The example instead uses the did:key's fragment as id, copies the X25519
 * key-agreement key too and lists every relationship.
 */
import {
  Resolver,
  type DIDDocument,
  type DIDResolutionResult,
  type DIDResolver,
  type ResolverRegistry,
  type VerificationMethod,
} from "did-resolver";
import { getResolver as getKeyResolver } from "key-did-resolver";

export interface DnsResolverOptions {
  /** DNS-over-HTTPS JSON endpoint. Defaults to Cloudflare's resolver. */
  dohUrl?: string;
  /** Per-request wall-clock bound. Default 6000 ms. */
  timeoutMs?: number;
  /** Upper bound on sequential `_keyN` lookups. Default 10. */
  maxKeys?: number;
}

const DEFAULT_DOH_URL = "https://cloudflare-dns.com/dns-query";
/**
 * The one representation served. The verification methods are copied from
 * did:key documents, which are `Multikey` (did:key v0.9); their JSON-LD
 * representation needs the context the did:key specification names for
 * `Multikey`, https://www.w3.org/ns/did/v1.1, which does not resolve yet
 * (2026-12-15). So, as for did:key, only application/did+json is served and
 * application/did+ld+json is `representationNotSupported` (owner, 2026-12-15).
 * Until then every document was labelled application/did+ld+json with only the
 * DID Core 1.0 context, which defines none of its key terms, and
 * application/did+json was refused.
 */
const DID_JSON = "application/did+json";
const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_MAX_KEYS = 10;
/** DNS messages cap at 64 KiB; anything past this bound is not a DoH answer. */
const MAX_RESPONSE_BYTES = 256 * 1024;
const DOMAIN_RE =
  /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/i;

function errorResult(error: string, message?: string): DIDResolutionResult {
  return {
    didResolutionMetadata: { error, ...(message ? { message } : {}) },
    didDocument: null,
    didDocumentMetadata: {},
  };
}

interface DohAnswer {
  type: number;
  data: string;
}

/**
 * Read at most MAX_RESPONSE_BYTES of a response body, cancelling the stream
 * the moment it exceeds the bound — the guard runs before any buffering or
 * parsing, so an oversized endpoint cannot make this worker hold it in memory.
 */
async function readBounded(response: Response): Promise<string | null> {
  if (
    Number(response.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES
  ) {
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Extract the URI record target from either presentation format
 * (`100 10 "did:key:…"`) or RFC 3597 generic format
 * (`\# <len> <hex…>`, as returned by Cloudflare DoH), skipping the
 * 4 priority/weight bytes.
 */
export function uriRecordTarget(data: string): string | undefined {
  const trimmed = data.trim();
  if (trimmed.startsWith("\\#")) {
    const hex = trimmed.split(/\s+/).slice(2).join("");
    if (hex.length < 10 || hex.length % 2 !== 0) return undefined;
    const bytes = hex.match(/.{2}/g);
    if (!bytes) return undefined;
    try {
      return bytes
        .slice(4) // priority (2) + weight (2)
        .map((b) => String.fromCharCode(parseInt(b, 16)))
        .join("");
    } catch {
      return undefined;
    }
  }
  const match = trimmed.match(/^\d+\s+\d+\s+"?([^"]+)"?$/);
  return match ? match[1] : undefined;
}

export function getResolver(options?: DnsResolverOptions): ResolverRegistry {
  const dohUrl = options?.dohUrl ?? DEFAULT_DOH_URL;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxKeys = options?.maxKeys ?? DEFAULT_MAX_KEYS;
  const keyResolver = new Resolver(getKeyResolver() as ResolverRegistry);

  /** One DoH query: the answer, or an error for anything but NOERROR / NXDOMAIN. */
  async function query(
    name: string,
    type: string,
  ): Promise<{ Status?: number; Answer?: DohAnswer[] }> {
    const url = `${dohUrl}?name=${encodeURIComponent(name)}&type=${type}`;
    const response = await fetch(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`DoH HTTP ${response.status}`);
    const text = await readBounded(response);
    if (text === null) throw new Error("DoH response exceeds the size bound");
    const payload = JSON.parse(text) as {
      Status?: number;
      Answer?: DohAnswer[];
    };
    if (payload.Status !== 0 && payload.Status !== 3) {
      throw new Error(`DNS status ${payload.Status}`);
    }
    return payload;
  }

  /** The target of the URI record at `fqdn`, if any. */
  async function lookup(fqdn: string): Promise<string | undefined> {
    const payload = await query(fqdn, "URI");
    const record = (payload.Answer ?? []).find((a) => a.type === 256);
    return record ? uriRecordTarget(record.data) : undefined;
  }

  /** Whether the domain name exists: NXDOMAIN (status 3) means it does not. */
  async function domainExists(domain: string): Promise<boolean> {
    return (await query(domain, "SOA")).Status !== 3;
  }

  const dns: DIDResolver = async (did, _parsed, _resolver, options = {}) => {
    try {
      const segments = did.split(":");
      if (segments.length !== 3) return errorResult("invalidDid");
      const domain = segments[2].toLowerCase();
      if (!DOMAIN_RE.test(domain) || domain.length > 253) {
        return errorResult("invalidDid");
      }
      if ((options.accept ?? DID_JSON) !== DID_JSON) {
        return errorResult("representationNotSupported");
      }

      const verificationMethod: VerificationMethod[] = [];
      const authentication: string[] = [];
      const assertionMethod: string[] = [];

      for (let i = 1; i <= maxKeys; i++) {
        const label = `key${i}`;
        const target = await lookup(`_${label}._did.${domain}`);
        if (!target) break;
        // Only a did:key DID makes a verification method; other records are ignored.
        if (!target.startsWith("did:key:")) continue;
        const keyDoc = (await keyResolver.resolve(target)).didDocument;
        const signing = keyDoc?.verificationMethod?.[0];
        if (!signing) continue;
        const id = `${did}#${label}`;
        const { id: _keyId, controller: _keyController, ...material } = signing;
        verificationMethod.push({ id, controller: did, ...material });
        authentication.push(id);
        assertionMethod.push(id);
      }

      let didDocument: DIDDocument;
      if (verificationMethod.length === 0) {
        if (!(await domainExists(domain))) return errorResult("notFound");
        didDocument = { id: did };
      } else {
        didDocument = {
          id: did,
          verificationMethod,
          authentication,
          assertionMethod,
        };
      }
      return {
        didResolutionMetadata: { contentType: DID_JSON },
        didDocument,
        didDocumentMetadata: {},
      };
    } catch (cause) {
      return errorResult(
        "networkError",
        cause instanceof Error ? cause.message.slice(0, 200) : undefined,
      );
    }
  };

  return { dns } as ResolverRegistry;
}
