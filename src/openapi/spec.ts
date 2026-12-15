import { FEATURED_METHODS, ALL_METHODS } from "../methods";

/**
 * An error response: the whole result with an RFC 9457 `error`, or the error
 * object alone as `application/problem+json` when a bare document was asked for.
 */
const errorContent = {
  "application/did-resolution": {
    schema: { $ref: "#/components/schemas/DIDResolutionResult" },
  },
  "application/problem+json": {
    schema: { $ref: "#/components/schemas/ProblemDetails" },
  },
};

/** OpenAPI 3.1 document for the ThisDID Resolver API. `origin` sets the server URL. */
export function openApiSpec(origin: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "ThisDID DIF Cloud and Edge DID Resolver API",
      version: "3.0.0",
      description:
        "ThisDID is a DIF cloud and edge DID resolver built on W3C DID Core v1.0. It implements the DIF " +
        "Universal Resolver HTTP binding (`GET /1.0/identifiers/{did}`) with smart routing: each method " +
        "is resolved through an ordered fallback chain of TS Universal Resolver drivers plus the " +
        "Godiddy, GoPlausible (did:algo and did:nfd only), Archon and OYD (did:oyd only) resolvers. ThisDID was built and donated to DIF " +
        "by GoPlausible, which continues to maintain it. Additional resolver integrations are welcome.\n\n" +
        "**API 3.0 follows W3C DID Resolution v1.0 (CRD 2026-11-30).** Breaking changes for clients of 2.x: " +
        "`didResolutionMetadata.error` is an RFC 9457 object read by its `type` URL, not a string; a DID URL is " +
        "answered with INVALID_DID; a deactivated DID is HTTP 410 with a null document; a lookup that no route " +
        "could answer is 503 PROVIDERS_UNAVAILABLE instead of notFound; a DID document media type in Accept " +
        "returns the bare document (send `application/did-resolution` for the whole result); query parameters " +
        "that are not resolution options are FEATURE_NOT_SUPPORTED. ThisDID's own error types: https://thisdid.com/errors.",
      license: { name: "MIT" },
    },
    servers: [{ url: origin }],
    tags: [
      {
        name: "Resolution",
        description: "DIF Universal Resolver HTTP binding",
      },
      {
        name: "Discovery",
        description: "Supported methods & service metadata",
      },
      {
        name: "Analytics",
        description: "Aggregate and paginated resolution telemetry",
      },
      { name: "MCP", description: "Model Context Protocol — agentic access" },
    ],
    paths: {
      "/1.0/identifiers/{did}": {
        get: {
          tags: ["Resolution"],
          operationId: "resolveDid",
          summary: "Resolve a DID to its DID document",
          description:
            "The HTTP(S) binding of W3C DID Resolution (CRD 2026-11-30, §9.1). Resolves a DID and returns " +
            "either the whole DID resolution result or the bare DID document, as the Accept header asks. " +
            "Errors are RFC 9457 objects in `didResolutionMetadata.error` (§8), with the HTTP status of §9.1; " +
            "ThisDID's own error types are defined at https://thisdid.com/errors. A deactivated DID is answered " +
            "with HTTP 410, a null `didDocument` and `didDocumentMetadata.deactivated: true` (§4.4). " +
            "The `didResolutionMetadata` is extended with ThisDID routing fields " +
            "(`route`, `resolver`, `network`, `durationMs`, `via`, and `verification` for methods under probation double-checking).",
          parameters: [
            {
              name: "did",
              in: "path",
              required: true,
              description:
                "The DID to resolve, e.g. `did:web:identity.foundation`. A DID URL (with a path, query or fragment) is not a DID and is answered with INVALID_DID. URL-encode the DID when sending resolution options.",
              schema: { type: "string" },
              example: "did:web:identity.foundation",
            },
            {
              name: "Accept",
              in: "header",
              required: false,
              description:
                '`application/did-resolution` (or no Accept, or `*/*`) for the whole DID resolution result. `application/did+ld+json` or `application/did+json` for the bare DID document in that representation (the `accept` resolution option); 406 if the document is not available in it. `application/ld+json` and `application/json` still return the whole result with the older Content-Type `application/ld+json;profile="https://w3id.org/did-resolution"`. `application/did` is not served yet (406). q-values are honoured.',
              schema: { type: "string" },
            },
            {
              name: "versionId",
              in: "query",
              required: false,
              description:
                "Resolve this version (DID Resolution §10.4). Only routes that honour it answer: ThisDID's did:webvh and did:ethr drivers, and an upstream whose capability the daily contract check confirmed (see `/status`). For any other method the answer is `featureNotSupported`, never the latest version. Not with `versionTime`.",
              schema: { type: "string" },
            },
            {
              name: "versionTime",
              in: "query",
              required: false,
              description:
                "Resolve the version valid at this time: exactly `YYYY-MM-DDThh:mm:ssZ` on a calendar date (DID Resolution §3.1). Honoured by ThisDID's did:webvh, did:cid and did:ethr drivers, and by confirmed upstreams. Not with `versionId`.",
              schema: { type: "string", example: "2026-01-01T00:00:00Z" },
            },
            {
              name: "versionNumber",
              in: "query",
              required: false,
              description: "did:webvh only: a positive integer version number.",
              schema: { type: "string" },
            },
            {
              name: "versionSequence",
              in: "query",
              required: false,
              description:
                "did:cid only: a non-negative integer sequence number.",
              schema: { type: "string" },
            },
            {
              name: "state",
              in: "query",
              required: false,
              description:
                "did:iden3 and did:polygonid only: resolve at this committed identity state (the did:iden3 specification, Resolve 5.2). 64 hexadecimal digits, little-endian, written as the document's `info.state`, optionally prefixed `0x`. A state the State contract does not hold for the identity is `notFound`, unless it is the identity's genesis state.",
              schema: { type: "string", pattern: "^(0x)?[0-9a-fA-F]{64}$" },
            },
            {
              name: "gist",
              in: "query",
              required: false,
              description:
                "did:iden3 and did:polygonid only: resolve under this GIST root (the did:iden3 specification, Resolve 5.3): the root's record and the identity's proof under it, and the identity's state at that root when the proof is of existence. 64 hexadecimal digits, little-endian, written as the document's `global.root`, optionally prefixed `0x`. A root the State contract does not hold is `notFound`. Not together with `state`.",
              schema: { type: "string", pattern: "^(0x)?[0-9a-fA-F]{64}$" },
            },
            {
              name: "noCache",
              in: "query",
              required: false,
              description:
                "`true` asks for a resolution without caches (DID Resolution §10.2): answered by ThisDID's own drivers, which keep no document cache, and never by an upstream. `false` is the default.",
              schema: { type: "string", enum: ["true", "false"] },
            },
          ],
          responses: {
            "200": {
              description:
                "The DID resolved: the whole result, or the bare document with the result's `contentType` as Content-Type.",
              content: {
                "application/did-resolution": {
                  schema: { $ref: "#/components/schemas/DIDResolutionResult" },
                },
                'application/ld+json;profile="https://w3id.org/did-resolution"':
                  {
                    schema: {
                      $ref: "#/components/schemas/DIDResolutionResult",
                    },
                  },
                "application/did+ld+json": {
                  schema: { $ref: "#/components/schemas/DIDDocument" },
                },
                "application/did+json": {
                  schema: { $ref: "#/components/schemas/DIDDocument" },
                },
              },
            },
            "400": {
              description:
                "INVALID_DID: not a DID, or a DID URL. INVALID_OPTIONS: an option repeated, both `versionId` and `versionTime`, a malformed `versionTime`, or `accept` sent as a query parameter instead of the Accept header.",
              content: errorContent,
            },
            "404": {
              description:
                "NOT_FOUND: a route said the DID does not exist. Never returned for a network failure or a timeout.",
              content: errorContent,
            },
            "406": {
              description:
                "REPRESENTATION_NOT_SUPPORTED: no requested media type can be served, or the DID document is not available in the requested representation.",
              content: errorContent,
            },
            "410": {
              description:
                "The DID is deactivated: `didDocument` is null and `didDocumentMetadata.deactivated` is true. Not an error.",
              content: {
                "application/did-resolution": {
                  schema: { $ref: "#/components/schemas/DIDResolutionResult" },
                },
              },
            },
            "429": {
              description:
                "RATE_LIMIT_EXCEEDED (https://thisdid.com/errors#RATE_LIMIT_EXCEEDED): this client sent too many requests.",
              content: errorContent,
            },
            "500": {
              description:
                "INVALID_DID_DOCUMENT: no route returned a DID document that DID Core 1.0 can represent (each answer is checked; `detail` names the rule a document broke), or a route returned another DID's document. INTERNAL_ERROR: an unexpected error.",
              content: errorContent,
            },
            "501": {
              description:
                "METHOD_NOT_SUPPORTED: no route serves the DID method. FEATURE_NOT_SUPPORTED: a resolution option no route can honour for this method.",
              content: errorContent,
            },
            "503": {
              description:
                "PROVIDERS_UNAVAILABLE: every route failed before answering (network failure, timeout, unexpected reply). PROVIDERS_RATE_LIMITED: every route was rate-limited. Nothing is known about the DID; retry later.",
              content: errorContent,
            },
          },
        },
      },
      "/methods": {
        get: {
          tags: ["Discovery"],
          operationId: "listMethods",
          summary: "List configured DID method routes",
          description:
            "Returns methods served by isolated TypeScript driver Workers and methods intentionally routed to upstream providers. A configured route is not a guarantee that every DID is resolvable.",
          responses: {
            "200": {
              description: "Supported methods.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      featured: {
                        type: "array",
                        items: { $ref: "#/components/schemas/MethodMeta" },
                      },
                      all: { type: "array", items: { type: "string" } },
                    },
                  },
                  example: { featured: FEATURED_METHODS, all: ALL_METHODS },
                },
              },
            },
          },
        },
      },
      "/health": {
        get: {
          tags: ["Discovery"],
          operationId: "health",
          summary: "Service health probe",
          responses: { "200": { description: "Service is healthy." } },
        },
      },
      "/health/outbound": {
        get: {
          tags: ["Discovery"],
          operationId: "healthOutbound",
          summary: "Outbound resolution health from the public origin",
          description:
            "Resolves two fixed canary DIDs whose routes reach resolvers outside Cloudflare (did:cid " +
            "via Archon's Gatekeeper, did:plc via plc.directory) and reports pass or fail per canary " +
            "with the per-step failures. No documents are returned and nothing is recorded in " +
            "analytics. Results are reused for 60 seconds; rate-limited like resolution. The " +
            "thisdid-probe sub-worker calls it every round, so `/status` covers this path as " +
            "`zone:<method>`.",
          responses: {
            "200": { description: "Every canary resolved." },
            "503": { description: "At least one canary failed." },
            "429": { description: "Rate limit exceeded." },
          },
        },
      },
      "/status": {
        get: {
          tags: ["Discovery"],
          operationId: "status",
          summary: "Per-resolver route health",
          description:
            "Live health of every resolver route (ThisDID local, GoPlausible, godiddy, archon), fed by " +
            "the thisdid-probe sub-worker: canary DID resolutions every five minutes (godiddy is probed via " +
            "its unmetered health endpoint instead — its public resolver API is quota-throttled, and a " +
            "throttled canary would misread as an outage). Returns the current " +
            "snapshot (status, EWMA latency, rolling success rate, consecutive failures) plus 24h " +
            "aggregates. `configured: false` until the probe worker has reported.",
          responses: {
            "200": {
              description: "Resolver health snapshot.",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/data": {
        get: {
          tags: ["Analytics"],
          operationId: "analytics",
          summary: "Resolution analytics aggregates (JSON)",
          description:
            "Aggregated analytics over the D1 resolution event log (totals, success rate, average & " +
            "total latency, counts by method / provider / route / country, timeline, and the first page " +
            "of recent events). Filter with `?range=&country=&method=`. The human analytics page is `/analytics`.",
          parameters: [
            {
              name: "range",
              in: "query",
              schema: {
                type: "string",
                enum: ["hourly", "day", "week", "month", "ytd", "all"],
              },
            },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "method", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Analytics summary.",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/recent": {
        get: {
          tags: ["Analytics"],
          operationId: "recent",
          summary: "Live resolution feed (cursor-paginated)",
          description:
            "One page of recent resolutions, newest first. Pass `before` = a prior response’s " +
            "`nextCursor` to page older. Respects the same `range`/`country`/`method` filters.",
          parameters: [
            {
              name: "before",
              in: "query",
              description: "Cursor from a previous `nextCursor`.",
              schema: { type: "string" },
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", default: 30, maximum: 100 },
            },
            {
              name: "range",
              in: "query",
              schema: {
                type: "string",
                enum: ["hourly", "day", "week", "month", "ytd", "all"],
              },
            },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "method", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "A page of recent events + nextCursor.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      recent: { type: "array" },
                      nextCursor: { type: ["string", "null"] },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          operationId: "mcp",
          summary: "Model Context Protocol endpoint (agentic access)",
          description:
            "Streamable-HTTP **MCP** endpoint that exposes the resolver to AI agents / MCP clients " +
            "as callable tools. Point any MCP-compatible agent at this URL.\n\n" +
            "**Tools**\n" +
            "- `resolve_did` — resolve a W3C DID to its DID resolution result with routing metadata; errors are RFC 9457 objects. Args: `did`; optional `versionId`, `versionTime`, `versionNumber` (did:webvh), `versionSequence` (did:cid), `state` and `gist` (did:iden3, did:polygonid), `noCache` (boolean), `accept` — checked like the query parameters of `GET /1.0/identifiers/{did}`.\n" +
            "- `list_did_methods` — list configured DID method routes and featured methods.\n" +
            "- `describe_routing` — return the ordered fallback chain (ThisDID / godiddy / archon) for a method. Args: `method`.\n" +
            "- `get_resolver_health` — report resolver service status.\n" +
            "- `dereference_did_url` — dereference a W3C DID URL (DID Resolution v1.0 §5) with the GoPlausible DID URL Dereferencer: the content or the error, the §5.6 errors and warnings, and a trace of every step. Args: `didUrl`; optional `fetch` (boolean; false stops before the request and returns the resource URLs), `resolvers` (per method, or `*`: `thisdid` or an HTTPS binding endpoint), `promote` (default `versionId`, `versionTime`), `relativeRef` (boolean). Fetching: https and public hosts only, 8 s per endpoint, 20 s in all, 1 MiB, 16 endpoints, 3 redirects, 30 fetching calls a minute per client. There is no REST dereferencing endpoint: the specification defines no HTTPS binding for dereferencing.\n\n" +
            "Transport: stateless JSON-RPC 2.0 over MCP Streamable HTTP. Use `POST /mcp`; server-to-client SSE sessions are not required by this server.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  description: "JSON-RPC 2.0 MCP request envelope.",
                },
                example: {
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: {
                    name: "resolve_did",
                    arguments: { did: "did:web:identity.foundation" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "JSON-RPC 2.0 MCP response." },
            "202": {
              description: "JSON-RPC notification accepted; no response body.",
            },
            "400": {
              description: "Malformed JSON or invalid/batch JSON-RPC request.",
            },
            "413": { description: "Request body exceeds 64 KiB." },
            "415": { description: "Content-Type is not `application/json`." },
            "429": { description: "Gateway rate limit exceeded." },
          },
        },
      },
    },
    components: {
      schemas: {
        MethodMeta: {
          type: "object",
          properties: {
            id: { type: "string" },
            network: { type: "string" },
            desc: { type: "string" },
            glyph: { type: "string" },
            example: { type: "string" },
            local: { type: "boolean" },
          },
          required: ["id", "network"],
        },
        ProblemDetails: {
          type: "object",
          description:
            "An RFC 9457 error object (W3C DID Resolution §8). `type` is a URL: https://www.w3.org/ns/did#… for the specification's types, https://thisdid.com/errors#… for ThisDID's own.",
          properties: {
            type: {
              type: "string",
              format: "uri",
              example: "https://www.w3.org/ns/did#NOT_FOUND",
            },
            title: { type: "string" },
            detail: { type: "string" },
            status: {
              type: "integer",
              description: "Only in `application/problem+json` bodies.",
            },
          },
          required: ["type", "title"],
        },
        DIDDocument: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        DIDResolutionResult: {
          type: "object",
          properties: {
            "@context": { oneOf: [{ type: "string" }, { type: "array" }] },
            didDocument: { type: ["object", "null"] },
            didResolutionMetadata: {
              type: "object",
              properties: {
                contentType: { type: "string" },
                error: { $ref: "#/components/schemas/ProblemDetails" },
                route: { type: "string", enum: ["local", "upstream"] },
                verification: {
                  type: "object",
                  description:
                    "Probation double-check outcome for new TS Universal Resolver drivers: the ThisDID result was compared against a redundant upstream.",
                  properties: {
                    status: {
                      type: "string",
                      enum: ["match", "mismatch", "unverified"],
                    },
                    provider: { type: "string" },
                    reason: { type: "string" },
                  },
                },
                resolver: { type: "string" },
                network: { type: "string" },
                durationMs: { type: "number" },
                via: { type: "string" },
                chain: {
                  type: "string",
                  description:
                    "Ordered fallback chain attempted, e.g. local→godiddy→archon",
                },
                attempted: { type: "array", items: { type: "string" } },
                attempts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      step: { type: "string" },
                      error: { type: "string" },
                      status: { type: "integer" },
                    },
                    required: ["step", "error"],
                  },
                },
              },
            },
            didDocumentMetadata: { type: "object" },
          },
          required: [
            "didDocument",
            "didResolutionMetadata",
            "didDocumentMetadata",
          ],
        },
      },
    },
  };
}
