import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { SwaggerUI } from "@hono/swagger-ui";
import { resolveDid } from "./resolve";
import { openApiSpec } from "./openapi/spec";
import { FEATURED_METHODS, ALL_METHODS, LOCAL_DRIVER_METHODS } from "./methods";
import { getDifBadges } from "./dif-badges";
import {
  ALL_TIME_TTL,
  getStats,
  parseFilter,
  recentPage,
  recordMismatch,
  recordResolution,
  summaryTtl,
} from "./analytics";
import { didMethod, isDid, isDidOrDidUrl } from "./did-syntax";
import {
  DID_URL_NOT_A_DID,
  problemFor,
  publicErrorResult,
  statusForResult,
  toPublicResult,
  type DidProblem,
} from "./did-errors";
import {
  baseType,
  negotiate,
  PROBLEM_MEDIA_TYPE,
  RESULT_MEDIA_TYPE,
  wantsMachineReadable,
  type Representation,
} from "./negotiate";
import { renderErrorsPage } from "./errors-page";
import { checkOutbound } from "./outbound-health";
import { getHealth } from "./routing/health";
import {
  capabilityKey,
  getCapabilities,
  upstreamHonours,
  UPSTREAM_OPTION_CAPABILITIES,
} from "./resolvers/capabilities";
import { providerTag, type Step } from "./resolvers/registry";
import { renderDashboard } from "./dashboard";
import { handleMcp } from "./mcp";
import type { Context } from "hono";
import type { Env, ThisDidResolution } from "./types";

const app = new Hono<{ Bindings: Env }>();

/**
 * Requests that came in through the ResolverBinding entrypoint (a service binding from another Worker on this
 * account), never from the internet. Only that entrypoint adds to it. They skip the rate limit and probation, and are
 * recorded nowhere (owner, 2026-12-15).
 */
const boundRequests = new WeakSet<Request>();

app.use("/1.0/*", cors());
app.use("/methods", cors());
app.use("/health", cors());
app.use("/openapi.json", cors());

// Baseline security headers for API and static responses alike.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
});

/** True when the client is asking for machine-readable JSON rather than the SPA. */
function wantsJson(accept: string | undefined): boolean {
  if (!accept) return false;
  return (
    /application\/(did\+)?(ld\+)?json/i.test(accept) ||
    accept.includes("application/json")
  );
}

/** An internal error-only result (no resolution ran). */
function errorOnly(error: string, message?: string): ThisDidResolution {
  return {
    didResolutionMetadata: message ? { error, message } : { error },
    didDocument: null,
    didDocumentMetadata: {},
  };
}

/** An RFC 9457 body (`application/problem+json`) with its HTTP status. */
function problemResponse(problem: DidProblem, status: number): Response {
  return new Response(JSON.stringify({ ...problem, status }), {
    status,
    headers: { "content-type": PROBLEM_MEDIA_TYPE, vary: "Accept" },
  });
}

/**
 * Answer a resolution request (DID Resolution §9.1; Phase 1, D16, D18, D19):
 * - the whole result: `error` as an RFC 9457 object, status per §9.1, 410 for
 *   a deactivated DID;
 * - a bare document: the document, with the result's contentType as
 *   Content-Type; 406 if the document came back in another representation;
 *   an error as `application/problem+json` (gap G21);
 * - a deactivated DID asked for as a bare document: there is no document, so
 *   the whole result, which carries `deactivated: true`, with 410 (gap G30).
 */
function respond(
  representation: Representation,
  result: ThisDidResolution,
): Response {
  const status = statusForResult(result);
  const publicResult = toPublicResult(result);
  const error = publicResult.didResolutionMetadata.error;
  if (representation.kind !== "result") {
    if (error) return problemResponse(error, status);
    if (representation.kind === "document" && result.didDocument) {
      const contentType =
        result.didResolutionMetadata.contentType ?? "application/did+ld+json";
      if (baseType(contentType) !== representation.accept) {
        return problemResponse(
          problemFor(
            "representationNotSupported",
            `${representation.accept} was requested, but the DID document is available only as ${baseType(contentType)}.`,
          ),
          406,
        );
      }
      return new Response(JSON.stringify(result.didDocument), {
        status: 200,
        headers: { "content-type": contentType, vary: "Accept" },
      });
    }
  }
  return new Response(JSON.stringify(publicResult), {
    status,
    headers: {
      "content-type":
        representation.kind === "result"
          ? representation.contentType
          : RESULT_MEDIA_TYPE,
      vary: "Accept",
    },
  });
}

/** 406 before resolution: nothing the client accepts can be served (D18). */
function notAcceptable(requested: string): Response {
  return problemResponse(
    problemFor(
      "representationNotSupported",
      `None of the requested media types can be served (${requested.slice(0, 200)}). ThisDID serves ${RESULT_MEDIA_TYPE}, application/did+ld+json and application/did+json.`,
    ),
    406,
  );
}

/** Log a resolution to D1 without blocking the response. Never throws. */
/** Option errors the client caused; never recorded as resolution failures. */
const CLIENT_OPTION_ERRORS = new Set(["invalidOptions", "featureNotSupported"]);

function track(
  c: Context<{ Bindings: Env }>,
  did: string,
  result: ThisDidResolution,
) {
  // A call through ResolverBinding is recorded nowhere: analytics count only
  // the calls of the web app and the public API (owner, 2026-12-15).
  if (boundRequests.has(c.req.raw)) return;
  try {
    // Only a syntactically valid DID is ever recorded (the routes refuse the
    // rest before resolution); its method is the DID Core method-name.
    const method = didMethod(did);
    if (method === null) return;
    // A misused resolution option is the client's error, not the method's:
    // recording it would lower the method's availability score (D20).
    if (CLIENT_OPTION_ERRORS.has(result.didResolutionMetadata.error ?? "")) {
      return;
    }
    const m = result.didResolutionMetadata;
    const cf = (c.req.raw as Request & { cf?: IncomingRequestCfProperties }).cf;
    c.executionCtx.waitUntil(
      recordResolution(c.env, {
        // Recorded exactly as requested: DIDs are case-sensitive (DID Core
        // §3.1), did:algo included (owner, 2026-11-18).
        did,
        method,
        route: m.route ?? null,
        provider: m.provider ?? null,
        resolver: m.resolver ?? null,
        via: m.via ?? null,
        network: m.network ?? null,
        durationMs: m.durationMs ?? 0,
        // A deactivated DID is an answer with no document (D19).
        success:
          (!!result.didDocument ||
            result.didDocumentMetadata?.deactivated === true) &&
          !m.error,
        error: m.error ?? null,
        chain: m.chain ?? null,
        country: (cf?.country as string) ?? null,
        colo: (cf?.colo as string) ?? null,
        verification: m.verification?.status ?? null,
        verifiedBy: m.verification?.provider ?? null,
        ts: Date.now(),
      }),
    );
  } catch {
    // analytics must never break resolution
  }
}

/** Resolve a DID and record analytics. Always returns a DIF resolution result. */
async function resolveAndTrack(
  c: Context<{ Bindings: Env }>,
  did: string,
  /** The request's query parameters: resolution options (D20). */
  query: Record<string, string[]> = {},
  /** The `accept` option of a bare-document request (D18). */
  accept?: string,
): Promise<ThisDidResolution> {
  let result: ThisDidResolution;
  try {
    result = await resolveDid(
      did,
      c.env,
      // Probation disagreements are logged with both documents as evidence. A
      // call through ResolverBinding gets no probation at all, and is recorded
      // nowhere (owner, 2026-12-15).
      boundRequests.has(c.req.raw)
        ? { skipProbation: true }
        : {
            onMismatch: (record) => {
              try {
                c.executionCtx.waitUntil(recordMismatch(c.env, record));
              } catch {
                // evidence logging must never break resolution
              }
            },
          },
      query,
      accept,
    );
  } catch {
    // An unexpected failure in ThisDID itself (DID Resolution §4.4).
    result = errorOnly("internalError");
  }
  track(c, did, result);
  return result;
}

/** The rate limiters' key for this client. */
async function clientKey(c: Context<{ Bindings: Env }>): Promise<string> {
  // Bucket strictly by the Cloudflare-set connecting IP. The client-supplied
  // Authorization header must NEVER influence the key: it is attacker-chosen,
  // so keying on it lets a caller mint an unlimited stream of fresh buckets
  // (a new bearer value per request) and bypass the limit entirely.
  const identity = c.req.header("cf-connecting-ip") ?? "anonymous";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(identity),
  );
  return `client:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Whether this client is over the resolution rate limit. */
async function overLimit(c: Context<{ Bindings: Env }>): Promise<boolean> {
  if (!c.env.RESOLUTION_RATE_LIMITER) return false;
  // A Worker calling through ResolverBinding has no client IP to key on, and is
  // one of ours: not rate-limited (owner, 2026-12-15).
  if (boundRequests.has(c.req.raw)) return false;
  const key = await clientKey(c);
  const { success } = await c.env.RESOLUTION_RATE_LIMITER.limit({ key });
  return !success;
}

/**
 * Whether this client may make one more MCP dereference that fetches a
 * resource: a server-side GET of a URL a DID controller chose (plan §10).
 */
async function mayFetch(c: Context<{ Bindings: Env }>): Promise<boolean> {
  if (!c.env.DEREFERENCE_RATE_LIMITER) return true;
  const key = await clientKey(c);
  const { success } = await c.env.DEREFERENCE_RATE_LIMITER.limit({ key });
  return success;
}

/** The rate limit's answer outside the resolution routes (MCP, outbound health). */
async function limited(
  c: Context<{ Bindings: Env }>,
): Promise<Response | null> {
  return (await overLimit(c))
    ? c.json(publicErrorResult("rateLimitExceeded"), 429)
    : null;
}

/**
 * One resolution request over the HTTP(S) binding: rate limit, the DID
 * (D15), the representation (D18), then resolution.
 */
async function resolutionRoute(c: Context<{ Bindings: Env }>) {
  const representation = negotiate(c.req.header("accept"));
  if (await overLimit(c)) {
    return respond(representation, errorOnly("rateLimitExceeded"));
  }
  // Hono already percent-decodes the route param exactly once; decoding again
  // would corrupt any DID whose identifier legitimately contains a `%XX`
  // (e.g. `did:web:example.com%3A3000`, a host with a port).
  const did = (c.req.param("did") ?? "").trim();
  // DID Resolution §4.4 step 1: a DID, and nothing else (D15). Neither a DID
  // URL nor any other input is resolved or recorded.
  if (did.length > 4096 || !isDid(did)) {
    return respond(
      representation,
      errorOnly(
        "invalidDid",
        did.length <= 4096 && isDidOrDidUrl(did)
          ? DID_URL_NOT_A_DID
          : undefined,
      ),
    );
  }
  if (representation.kind === "none") {
    return notAcceptable(representation.requested);
  }
  const result = await resolveAndTrack(
    c,
    did,
    c.req.queries(),
    representation.kind === "document" ? representation.accept : undefined,
  );
  return respond(representation, result);
}

// ── DIF Universal Resolver HTTP binding ────────────────────────────────────
app.get("/1.0/identifiers/:did{.+}", (c) => resolutionRoute(c));

// ── MCP Streamable HTTP (stateless JSON-RPC) ───────────────────────────────
app.use("/mcp", cors());
app.post("/mcp", async (c) => {
  const blocked = await limited(c);
  if (blocked) return blocked;
  if (
    !c.req.header("content-type")?.toLowerCase().startsWith("application/json")
  ) {
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Content-Type must be application/json",
        },
      },
      415,
    );
  }
  const declaredLength = Number(c.req.header("content-length") ?? 0);
  if (declaredLength > 64 * 1024)
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Request too large" },
      },
      413,
    );
  let request: unknown;
  try {
    const body = await c.req.text();
    if (new TextEncoder().encode(body).byteLength > 64 * 1024) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Request too large" },
        },
        413,
      );
    }
    request = JSON.parse(body) as unknown;
  } catch {
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      400,
    );
  }
  if (Array.isArray(request))
    return c.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Batch requests are not supported" },
      },
      400,
    );
  const response = await handleMcp(request, c.env, {
    mayFetch: () => mayFetch(c),
  });
  return response ? c.json(response) : c.body(null, 202);
});
app.get("/mcp", (c) =>
  c.json(
    { error: "methodNotAllowed", message: "Use POST with MCP JSON-RPC." },
    405,
    { Allow: "POST" },
  ),
);

// ── Discovery / docs ───────────────────────────────────────────────────────
app.get("/methods", async (c) =>
  c.json({
    featured: FEATURED_METHODS,
    all: ALL_METHODS,
    // DIF DID Methods WG badge sets (recommended/endorsed), read from the
    // directory worker's synced registry in shared D1 — see src/dif-badges.ts.
    dif: await getDifBadges(c.env, Date.now()),
    semantics: {
      all: "Methods with an intentionally configured local or upstream route; successful resolution depends on the selected provider.",
      local: LOCAL_DRIVER_METHODS,
      routing: "health-aware ordered fallback",
    },
  }),
);
app.get("/health", (c) =>
  c.json({ status: "ok", service: c.env.RESOLVER_LABEL }),
);
// Outbound health from inside the zone (src/outbound-health.ts): fixed
// canaries, never recorded in analytics, rate-limited like resolution.
app.get("/health/outbound", async (c) => {
  const blocked = await limited(c);
  if (blocked) return blocked;
  const report = await checkOutbound(c.env);
  return c.json(report, report.ok ? 200 : 503, {
    "cache-control": "no-store",
  });
});
app.get("/openapi.json", (c) => c.json(openApiSpec(new URL(c.req.url).origin)));
app.get("/docs", (c) =>
  c.html(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"/>' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
      "<title>ThisDID DIF Cloud and Edge DID Resolver API</title>" +
      '<meta name="description" content="OpenAPI documentation for the ThisDID cloud and edge DID resolver — DIF Universal Resolver-compatible resolution, discovery and analytics endpoints."/>' +
      '<link rel="canonical" href="https://thisdid.com/docs"/>' +
      '<meta property="og:type" content="website"/>' +
      '<meta property="og:url" content="https://thisdid.com/docs"/>' +
      '<meta property="og:site_name" content="ThisDID"/>' +
      '<meta property="og:title" content="ThisDID · Resolver API Docs"/>' +
      '<meta property="og:description" content="OpenAPI documentation for the ThisDID cloud and edge DID resolver."/>' +
      '<meta property="og:image" content="https://thisdid.com/poster.png"/>' +
      '<meta property="og:image:width" content="1599"/>' +
      '<meta property="og:image:height" content="1165"/>' +
      '<meta property="og:image:alt" content="ThisDID home page: a DID input and the routing of DID resolution to the ThisDID drivers and other resolvers"/>' +
      '<meta name="twitter:card" content="summary_large_image"/>' +
      '<meta name="twitter:title" content="ThisDID · Resolver API Docs"/>' +
      '<meta name="twitter:description" content="OpenAPI documentation for the ThisDID cloud and edge DID resolver."/>' +
      '<meta name="twitter:image" content="https://thisdid.com/poster.png"/>' +
      '<link rel="icon" href="/favicon.png" type="image/png"/></head><body>' +
      SwaggerUI({ url: "/openapi.json" }) +
      "</body></html>",
  ),
);

// ── Resolver-route health (probe sub-worker data; read-only, additive) ─────
// Snapshot comes from the `thisdid-probe` Worker via shared KV; 24h aggregates
// from its D1 `probes` table. Resolution never depends on this endpoint.
app.use("/status", cors());
app.get("/status", async (c) => {
  const snap = await getHealth(c.env);
  const capabilities = await getCapabilities(c.env);
  let last24h: Record<string, unknown>[] | null = null;
  try {
    if (c.env.DB) {
      const { results } = await c.env.DB.prepare(
        "SELECT provider, COUNT(*) AS probes, SUM(success) AS ok, " +
          "ROUND(AVG(CASE WHEN success = 1 THEN duration_ms END)) AS avgMs " +
          "FROM probes WHERE ts > ? GROUP BY provider ORDER BY provider",
      )
        .bind(Date.now() - 24 * 3600 * 1000)
        .all();
      last24h = results;
    }
  } catch {
    last24h = null; // probes table absent until the probe worker's first round
  }
  return c.json({
    updated: snap?.updatedTs ?? null,
    providers: snap
      ? Object.fromEntries(
          Object.entries(snap.providers).map(([step, h]) => [
            step.startsWith("local:") ? step : providerTag(step as Step),
            h,
          ]),
        )
      : null,
    last24h,
    configured: !!snap,
    // Upstream option capabilities and their daily contract checks (G7):
    // a capability is used only while its check is confirmed and fresh.
    capabilities: UPSTREAM_OPTION_CAPABILITIES.map((cap) => {
      const check =
        capabilities?.checks[capabilityKey(cap.step, cap.method, cap.option)];
      return {
        provider: providerTag(cap.step),
        method: cap.method,
        option: cap.option,
        evidence: cap.evidence,
        check: check ?? null,
        usable: upstreamHonours(
          cap.step,
          cap.method,
          [cap.option],
          capabilities,
          Date.now(),
        ),
      };
    }),
  });
});

// ── Analytics (D1 event log + KV cache) ────────────────────────────────────
app.use("/data", cors());
app.use("/recent", cors());
// Aggregated analytics (respects ?range=&country=&method=).
app.get("/data", async (c) => {
  const filter = parseFilter(new URL(c.req.url));
  // The landing page's all-time summary: browsers may reuse it as long as KV keeps it.
  if (filter.range === "all" && summaryTtl(filter))
    c.header("Cache-Control", `public, max-age=${ALL_TIME_TTL}`);
  return c.json(await getStats(c.env, filter));
});
// Cursor-paginated live feed: ?before=<cursor>&limit=<n> plus the same filters.
app.get("/recent", async (c) => {
  const url = new URL(c.req.url);
  const before = url.searchParams.get("before") || undefined;
  const limit = Number(url.searchParams.get("limit")) || undefined;
  return c.json(await recentPage(c.env, parseFilter(url), before, limit));
});
// Human analytics page (content-negotiates to /data JSON for machines).
app.get("/analytics", async (c) => {
  if (wantsJson(c.req.header("accept")))
    return c.json(await getStats(c.env, parseFilter(new URL(c.req.url))));
  return c.html(renderDashboard());
});
// ThisDID's own error types, the `type` URLs of src/did-errors.ts (D16).
app.get("/errors", (c) => c.html(renderErrorsPage()));
// Legacy path — permanently moved (keeps old links and bookmarks working).
app.get("/dashboard", (c) => c.redirect("/analytics", 301));

// ── /directory — the thisdid-directory worker under the main origin ─────────
// Normally the directory's own route (thisdid.com/directory*) answers before
// this Worker ever sees the request; this Service-Binding proxy is the
// guaranteed fallback so /directory works regardless of route precedence.
app.all("/directory", (c) =>
  c.env.DIRECTORY ? c.env.DIRECTORY.fetch(c.req.raw) : c.notFound(),
);
app.all("/directory/*", (c) =>
  c.env.DIRECTORY ? c.env.DIRECTORY.fetch(c.req.raw) : c.notFound(),
);

// ── Root & DID-at-root: content-negotiate SPA vs. JSON resolution ──────────
// `did:...` deep links (e.g. thisdid.com/did:web:example.com) resolve to JSON
// when JSON is requested, otherwise fall through to the SPA which reads them.
app.get("/:did{did:.+}", async (c) => {
  if (wantsMachineReadable(c.req.header("accept"))) return resolutionRoute(c);
  return c.env.ASSETS.fetch(c.req.raw);
});

app.get("/", async (c) => {
  if (wantsJson(c.req.header("accept"))) {
    return c.json({
      service: "ThisDID Cloud and Edge DID Resolver",
      spec: "/openapi.json",
      docs: "/docs",
      resolve: "/1.0/identifiers/{did}",
      methods: "/methods",
    });
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

// ── Everything else → static SPA assets ────────────────────────────────────
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

// Last-resort safety net: never leak a stack trace; always an RFC 9457 body.
app.onError(() => problemResponse(problemFor("internalError"), 500));

export default app;

/** The only path ResolverBinding serves. */
const BOUND_PATH = "/1.0/identifiers/";

/**
 * DID resolution for GoPlausible's Workers over a Cloudflare service binding (owner, 2026-12-15): goplausible-worker's
 * algo-worker resolves did:pkh and did:sol here, binding to this named entrypoint (`entrypoint = "ResolverBinding"`).
 * A named entrypoint is reachable only through a service binding from a Worker on this account, never from the
 * internet, so its requests skip the per-client rate limit: RESOLUTION_RATE_LIMITER keys on the client's IP, which a
 * Worker-to-Worker call does not have. No probation double-check runs for these calls, and nothing about them is
 * recorded (no analytics row, no mismatch evidence): analytics count only the web app's and the public API's calls
 * (owner, 2026-12-15). Everything else is the public route's: the DID check, content negotiation and resolution, with
 * its fallback. Only GET /1.0/identifiers/{did} is served.
 */
export class ResolverBinding extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    if (!new URL(request.url).pathname.startsWith(BOUND_PATH)) {
      return new Response(
        JSON.stringify({
          error: "notFound",
          message: `This binding serves GET ${BOUND_PATH}{did} only.`,
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    boundRequests.add(request);
    return app.fetch(request, this.env, this.ctx);
  }
}
