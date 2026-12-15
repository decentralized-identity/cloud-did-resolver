/**
 * DID URL dereferencing in ThisDID's gateway (W3C DID Resolution v1.0 §5; plan
 * Phase 3, owner's decisions of 2026-12-15): the GoPlausible DID URL
 * Dereferencer library (`vendor/did-url-dereferencer`), configured for the
 * server side. The MCP tool `dereference_did_url` runs it.
 *
 * There is no REST dereferencing endpoint: the specification defines no HTTPS
 * binding for dereferencing (plan D23), so one would be an improvised binding.
 *
 * What ThisDID adds to the library:
 * - its own resolution as the default trusted resolver for every method, run
 *   in-process (the same pipeline as GET /1.0/identifiers and `resolve_did`);
 * - the DID URL User's choice of resolver per method (§5.1.1 step 5): ThisDID
 *   or an HTTPS binding endpoint (§9.1), checked like any fetched destination;
 * - the server-side fetch limits of plan §10, which are the library's
 *   defaults, plus a refusal of ThisDID's own host;
 * - `versionId` and `versionTime` promoted by default, as the library's CLI
 *   does (decision D13: the application lists what it promotes);
 * - a JSON-safe view of the outcome (`publicOutcome`).
 *
 * Nothing here is recorded: MCP calls are not recorded in D1, and the tool
 * never logs resource URLs (plan §10, privacy).
 */

import {
  classifyHost,
  dereference,
  functionResolver,
  httpBindingResolver,
  type DereferenceOptions,
  type DidResolutionResult,
  type DidResolver,
  type Outcome,
} from "@thisdid/did-url-dereferencer";
import { toPublicResult } from "./did-errors";
import { resolveDid } from "./resolve";
import type { Env } from "./types";

/** The resolver choice that means ThisDID itself. */
export const THISDID_RESOLVER = "thisdid";

/** How ThisDID's own resolution appears in an outcome's trace. */
export const THISDID_RESOLVER_LABEL =
  "ThisDID, in-process (https://thisdid.com/1.0/identifiers)";

/** The parameters promoted unless the caller lists others (decision D13). */
export const DEFAULT_PROMOTED = ["versionId", "versionTime"] as const;

/** The key of `resolvers` that sets the resolver for every other method. */
export const EVERY_METHOD = "*";

const MAX_DID_URL = 4096;
const MAX_ENDPOINT = 2048;
const MAX_RESOLVER_ENTRIES = 16;
const MAX_PROMOTED = 8;
/** A DID method name (DID 1.1 §3.1: lowercase letters and digits). */
const METHOD_NAME = /^[a-z0-9]{1,64}$/;
/** A DID parameter name to promote: letters, digits, ".", "_", "-". */
const PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
/** ThisDID's own hosts: the server-side dereferencer never requests them. */
const OWN_HOST = /(^|\.)thisdid\.com\.?$/i;

/** A dereferencing request, as the MCP tool takes it. */
export interface DereferenceRequest {
  didUrl: string;
  /** false stops before "Dereference Resource URL" (§5.3): no request is made. */
  fetch?: boolean;
  /** Resolver per DID method: "thisdid" or an HTTPS binding endpoint; "*" for every other method. */
  resolvers?: Record<string, string>;
  /** DID URL query parameters passed to the resolver as resolution options. */
  promote?: string[];
  /** Apply `relativeRef` in the Default Service Handler (decision D4). */
  relativeRef?: boolean;
}

export type ParsedRequest =
  { ok: true; request: DereferenceRequest } | { ok: false; message: string };

/**
 * Why an endpoint chosen as a resolver is refused, or null. The endpoint is
 * requested from ThisDID's servers, so it passes the same destination checks
 * as a fetched resource: https only, no user information, a public host, not
 * ThisDID's own (choose "thisdid" instead), and no query or fragment, since
 * the DID is appended to the path (§9.1).
 */
export function resolverEndpointProblem(value: string): string | null {
  if (value.length > MAX_ENDPOINT) {
    return `a resolver endpoint is at most ${MAX_ENDPOINT} characters`;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${value} is not a URL`;
  }
  if (url.protocol !== "https:") return `${value} is not an https URL`;
  if (url.username || url.password) {
    return `${value} has user information`;
  }
  if (url.search || url.hash || value.includes("?") || value.includes("#")) {
    return `${value} has a query or a fragment; the DID is appended to its path (§9.1)`;
  }
  // A WHATWG hostname, IPv6 in brackets: the form classifyHost takes.
  const kind = classifyHost(url.hostname);
  if (kind === "non-public-address" || kind === "local-name") {
    return `${url.hostname} is not a public host`;
  }
  if (OWN_HOST.test(url.hostname)) {
    return `${url.hostname} is ThisDID itself: choose "${THISDID_RESOLVER}"`;
  }
  return null;
}

/** Checks the MCP tool's arguments. */
export function parseDereferenceArgs(
  args: Record<string, unknown>,
): ParsedRequest {
  const known = new Set([
    "didUrl",
    "fetch",
    "resolvers",
    "promote",
    "relativeRef",
  ]);
  for (const name of Object.keys(args)) {
    if (!known.has(name))
      return { ok: false, message: `unknown argument ${name}` };
  }
  const { didUrl } = args;
  if (typeof didUrl !== "string" || didUrl.trim() === "") {
    return { ok: false, message: "didUrl must be a non-empty string" };
  }
  if (didUrl.length > MAX_DID_URL) {
    return {
      ok: false,
      message: `didUrl is at most ${MAX_DID_URL} characters`,
    };
  }
  const request: DereferenceRequest = { didUrl: didUrl.trim() };
  for (const flag of ["fetch", "relativeRef"] as const) {
    const value = args[flag];
    if (value === undefined) continue;
    if (typeof value !== "boolean") {
      return { ok: false, message: `${flag} must be a boolean` };
    }
    request[flag] = value;
  }
  if (args.promote !== undefined) {
    const { promote } = args;
    if (
      !Array.isArray(promote) ||
      promote.length > MAX_PROMOTED ||
      !promote.every((p) => typeof p === "string" && PARAMETER_NAME.test(p))
    ) {
      return {
        ok: false,
        message: `promote must be a list of at most ${MAX_PROMOTED} parameter names`,
      };
    }
    request.promote = [...new Set(promote as string[])];
  }
  if (args.resolvers !== undefined) {
    const { resolvers } = args;
    if (
      !resolvers ||
      typeof resolvers !== "object" ||
      Array.isArray(resolvers)
    ) {
      return {
        ok: false,
        message:
          'resolvers must be an object: {"<method>": "thisdid" | "https://…"}',
      };
    }
    const entries = Object.entries(resolvers as Record<string, unknown>);
    if (entries.length > MAX_RESOLVER_ENTRIES) {
      return {
        ok: false,
        message: `resolvers has at most ${MAX_RESOLVER_ENTRIES} entries`,
      };
    }
    const chosen: Record<string, string> = {};
    for (const [method, value] of entries) {
      if (method !== EVERY_METHOD && !METHOD_NAME.test(method)) {
        return {
          ok: false,
          message: `resolvers: ${method} is not a DID method name (lowercase letters and digits) or "${EVERY_METHOD}"`,
        };
      }
      if (typeof value !== "string") {
        return { ok: false, message: `resolvers.${method} must be a string` };
      }
      if (value !== THISDID_RESOLVER) {
        const problem = resolverEndpointProblem(value);
        if (problem)
          return { ok: false, message: `resolvers.${method}: ${problem}` };
      }
      chosen[method] = value;
    }
    request.resolvers = chosen;
  }
  return { ok: true, request };
}

/**
 * ThisDID's own resolution, in-process: the pipeline of GET
 * /1.0/identifiers, with the promoted parameters as its resolution options
 * (they get the binding's checks: FEATURE_NOT_SUPPORTED, INVALID_OPTIONS).
 * The result is the public one, errors as RFC 9457 objects.
 */
export function thisDidResolver(env: Env): DidResolver {
  return functionResolver(async (did, options) => {
    const query: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(options)) {
      if (name !== "accept") query[name] = [value];
    }
    const result = await resolveDid(did, env, undefined, query);
    return toPublicResult(result) as unknown as DidResolutionResult;
  }, THISDID_RESOLVER_LABEL);
}

/**
 * The request a chosen resolver endpoint gets: redirects are not followed, so
 * a checked endpoint cannot send the request on to an unchecked host.
 */
const noRedirectFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, redirect: "manual" });

/** Refuses ThisDID's own host as a resource destination. */
async function refuseOwnHost(url: URL): Promise<void> {
  if (OWN_HOST.test(url.hostname)) {
    throw new Error(`${url.hostname} is ThisDID's own host`);
  }
}

/**
 * The library's options for one request. `overrides` is for ThisDID's PR #20
 * harness only, which registers the suite's test resolver, strategies and
 * handlers (decision D3: test handlers live only in a harness).
 */
export function dereferenceOptions(
  env: Env,
  request: DereferenceRequest,
  overrides: Partial<DereferenceOptions> = {},
): DereferenceOptions {
  const thisdid = thisDidResolver(env);
  const pick = (choice: string): DidResolver =>
    choice === THISDID_RESOLVER
      ? thisdid
      : httpBindingResolver(choice, {
          fetch: noRedirectFetch,
          timeoutMs: 8_000,
          maxBytes: 2 * 1024 * 1024,
        });
  const byMethod: Record<string, DidResolver> = {};
  let fallback = thisdid;
  for (const [method, choice] of Object.entries(request.resolvers ?? {})) {
    if (method === EVERY_METHOD) fallback = pick(choice);
    else byMethod[method] = pick(choice);
  }
  return {
    resolvers: { byMethod, fallback },
    promote: { parameters: request.promote ?? [...DEFAULT_PROMOTED] },
    relativeRef: request.relativeRef ?? true,
    fetch: {
      enabled: request.fetch !== false,
      checkDestination: refuseOwnHost,
    },
    ...overrides,
  };
}

/**
 * Dereferences a DID URL for ThisDID's server side. Never throws.
 * `overrides`: see dereferenceOptions (the PR #20 harness only).
 */
export function dereferenceDidUrl(
  env: Env,
  request: DereferenceRequest,
  overrides?: Partial<DereferenceOptions>,
): Promise<Outcome> {
  return dereference(
    request.didUrl,
    dereferenceOptions(env, request, overrides),
  );
}

/** Content as JSON can carry it: bytes become their size only (plan §10). */
function contentView(content: unknown): unknown {
  if (content instanceof Uint8Array) {
    return { binary: true, byteLength: content.byteLength };
  }
  return content;
}

/**
 * The outcome as the MCP tool returns it. This is ThisDID's own structure,
 * the library's `Outcome` made JSON-safe: the specification defines no
 * dereferencing result structure (§5.1.5).
 */
export function publicOutcome(outcome: Outcome): Record<string, unknown> {
  const base = {
    status: outcome.status,
    didUrl: outcome.didUrl,
    ...(outcome.resource ? { resource: outcome.resource } : {}),
    promoted: outcome.promoted,
    errors: outcome.errors,
    warnings: outcome.warnings,
  };
  if (outcome.status === "failed") {
    return { ...base, error: outcome.error, trace: outcome.trace };
  }
  const resolution = {
    didResolutionMetadata: outcome.resolution.didResolutionMetadata,
    didDocumentMetadata: outcome.resolution.didDocumentMetadata,
  };
  if (outcome.status === "not-fetched") {
    return {
      ...base,
      strategy: outcome.strategy,
      resourceUrls: outcome.resourceUrls,
      note: "Executed up to Dereference Resource URL (DID Resolution v1.0 §5.3): no request was made.",
      resolution,
      trace: outcome.trace,
    };
  }
  return {
    ...base,
    strategy: outcome.strategy,
    ...(outcome.contentType !== undefined
      ? { contentType: outcome.contentType }
      : {}),
    ...(outcome.resourceUrl !== undefined
      ? { resourceUrl: outcome.resourceUrl }
      : {}),
    ...(outcome.finalUrl !== undefined ? { finalUrl: outcome.finalUrl } : {}),
    ...(outcome.fragment ? { fragment: outcome.fragment } : {}),
    fallback: outcome.fallback,
    ...(outcome.integrity ? { integrity: outcome.integrity } : {}),
    content: contentView(outcome.content),
    resolution,
    trace: outcome.trace,
  };
}
