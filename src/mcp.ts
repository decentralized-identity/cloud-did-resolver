import { resolveDid } from "./resolve";
import { problemFor, toPublicResult } from "./did-errors";
import { baseType } from "./negotiate";
import { ALL_METHODS, FEATURED_METHODS } from "./methods";
import { chainFor } from "./resolvers/registry";
import { getHealth } from "./routing/health";
import type { Env } from "./types";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function isRpcRequest(value: unknown): value is RpcRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  const id = request.id;
  return (
    request.jsonrpc === "2.0" &&
    typeof request.method === "string" &&
    (request.params === undefined ||
      (!!request.params &&
        typeof request.params === "object" &&
        !Array.isArray(request.params))) &&
    (id === undefined ||
      id === null ||
      typeof id === "string" ||
      typeof id === "number")
  );
}

const TOOLS = [
  {
    name: "resolve_did",
    description:
      "Resolve a W3C DID (W3C DID Resolution). Returns the DID resolution result; errors are RFC 9457 objects in didResolutionMetadata.error. A DID URL (with a path, query or fragment) is not resolved.",
    inputSchema: {
      type: "object",
      properties: {
        did: { type: "string", description: "The DID to resolve." },
        versionId: {
          type: "string",
          description:
            "Resolve this version of the DID document, for methods that support it.",
        },
        versionTime: {
          type: "string",
          description:
            "Resolve the version valid at this time, YYYY-MM-DDThh:mm:ssZ (UTC), for methods that support it. Not with versionId.",
        },
        versionNumber: {
          type: "string",
          description: "did:webvh only: a positive integer version number.",
        },
        versionSequence: {
          type: "string",
          description: "did:cid only: a non-negative integer sequence number.",
        },
        state: {
          type: "string",
          description:
            "did:iden3 and did:polygonid only: resolve at this committed identity state, 64 hexadecimal digits (little-endian, as the document's info.state), optionally prefixed 0x.",
        },
        gist: {
          type: "string",
          description:
            "did:iden3 and did:polygonid only: resolve under this GIST root, 64 hexadecimal digits (little-endian, as the document's global.root), optionally prefixed 0x. Not with state.",
        },
        noCache: {
          type: "boolean",
          description:
            "true asks for a resolution without caches (DID Resolution §10.2), answered only by ThisDID's own drivers. false is the default.",
        },
        accept: {
          type: "string",
          enum: ["application/did+ld+json", "application/did+json"],
          description: "The representation wanted for the DID document.",
        },
      },
      required: ["did"],
      additionalProperties: false,
    },
  },
  {
    name: "list_did_methods",
    description: "List methods advertised by ThisDID and their routing mode.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "describe_routing",
    description: "Return the baseline route chain for a DID method.",
    inputSchema: {
      type: "object",
      properties: { method: { type: "string" } },
      required: ["method"],
      additionalProperties: false,
    },
  },
  {
    name: "get_resolver_health",
    description: "Return the current resolver health snapshot.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const ok = (id: RpcRequest["id"], result: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});
const error = (id: RpcRequest["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});
const toolText = (value: unknown, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  isError,
});

const ACCEPTED = new Set(["application/did+ld+json", "application/did+json"]);

/**
 * The resolution options resolve_did takes as string arguments: every option
 * the HTTP binding accepts as a query parameter (src/options.ts, the D20
 * tables in src/methods.ts and src/resolvers/capabilities.ts), except
 * `noCache`, which is a boolean here. They go through the same checks as a
 * query string, so the answers are the binding's (FEATURE_NOT_SUPPORTED,
 * INVALID_OPTIONS).
 */
export const MCP_STRING_OPTIONS = [
  "versionId",
  "versionTime",
  "versionNumber",
  "versionSequence",
  "state",
  "gist",
] as const;

/**
 * resolve_did: the same resolution as the HTTP binding, with the options as
 * tool arguments (Phase 1, D20) and the result in its public form (D16).
 */
async function resolveTool(args: Record<string, unknown>, env: Env) {
  if (typeof args.did !== "string") {
    return toolText(
      { error: problemFor("invalidOptions", "did must be a string.") },
      true,
    );
  }
  const query: Record<string, string[]> = {};
  for (const name of MCP_STRING_OPTIONS) {
    const value = args[name];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      return toolText(
        { error: problemFor("invalidOptions", `${name} must be a string.`) },
        true,
      );
    }
    query[name] = [value];
  }
  if (args.noCache !== undefined) {
    if (typeof args.noCache !== "boolean") {
      return toolText(
        { error: problemFor("invalidOptions", "noCache must be a boolean.") },
        true,
      );
    }
    query.noCache = [String(args.noCache)];
  }
  const accept = args.accept;
  if (
    accept !== undefined &&
    (typeof accept !== "string" || !ACCEPTED.has(accept))
  ) {
    return toolText(
      {
        error: problemFor(
          "representationNotSupported",
          "accept must be application/did+ld+json or application/did+json.",
        ),
      },
      true,
    );
  }
  const result = await resolveDid(args.did, env, undefined, query, accept);
  const out = toPublicResult(result);
  const served = baseType(
    result.didResolutionMetadata.contentType ?? "application/did+ld+json",
  );
  if (accept && result.didDocument && served !== accept) {
    // The document exists, but not in the representation asked for (D18).
    return toolText(
      {
        didResolutionMetadata: {
          ...out.didResolutionMetadata,
          error: problemFor(
            "representationNotSupported",
            `${accept} was requested, but the DID document is available only as ${served}.`,
          ),
        },
        didDocument: null,
        didDocumentMetadata: {},
      },
      true,
    );
  }
  return toolText(out, !!out.didResolutionMetadata.error);
}

export async function handleMcp(
  input: unknown,
  env: Env,
): Promise<Record<string, unknown> | null> {
  if (!isRpcRequest(input)) return error(undefined, -32600, "Invalid Request");
  const req = input;
  const notification = req.id === undefined;
  let response: Record<string, unknown>;
  if (req.method === "initialize") {
    response = ok(req.id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "ThisDID", version: "2.0.1" },
    });
  } else if (req.method === "ping") response = ok(req.id, {});
  else if (req.method === "tools/list") response = ok(req.id, { tools: TOOLS });
  else if (req.method === "tools/call") {
    const name = req.params?.name;
    const rawArgs = req.params?.arguments;
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    try {
      if (name === "resolve_did") {
        response = ok(req.id, await resolveTool(args, env));
      } else if (name === "list_did_methods")
        response = ok(
          req.id,
          toolText({
            featured: FEATURED_METHODS,
            methods: ALL_METHODS,
            semantics:
              "Configured local or upstream routes; routed availability depends on provider health.",
          }),
        );
      else if (name === "describe_routing") {
        if (typeof args.method !== "string")
          response = ok(
            req.id,
            toolText({ error: "method must be a string" }, true),
          );
        else
          response = ok(
            req.id,
            toolText({
              method: args.method.replace(/^did:/, "").toLowerCase(),
              chain: chainFor(args.method.replace(/^did:/, "").toLowerCase()),
            }),
          );
      } else if (name === "get_resolver_health")
        response = ok(req.id, toolText(await getHealth(env)));
      else response = error(req.id, -32602, `Unknown tool: ${String(name)}`);
    } catch {
      response = ok(
        req.id,
        toolText({ error: problemFor("internalError") }, true),
      );
    }
  } else response = error(req.id, -32601, "Method not found");
  return notification ? null : response;
}

export const MCP_TOOLS = TOOLS;
