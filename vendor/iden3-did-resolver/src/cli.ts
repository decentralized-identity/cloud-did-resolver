/**
 * Command-line resolution for @thisdid/iden3-did-resolver.
 *
 * `thisdid-resolve-iden3 <did>` resolves one did:iden3 (or did:polygonid) identifier with this
 * package alone — no resolver service, no Worker — and prints the DIF
 * resolution result as JSON on stdout.
 * Configuration comes from environment variables, so a `.dev.vars` file or a
 * production secret set drives the CLI unchanged.
 * Exit status: 0 resolved, 1 the resolver reported an error
 * (`didResolutionMetadata.error` is set), 2 usage or configuration error.
 *
 * `main()` is pure over its inputs (argv, env, an output sink) so it is unit
 * tested directly; `bin.ts` is the thin executable that binds it to the
 * process.
 */
import { Resolver, type DIDResolutionOptions } from "did-resolver";
import {
  getResolver,
  type Iden3Network,
  type Iden3ResolverOptions,
} from "./resolver.js";

export const COMMAND = "thisdid-resolve-iden3";

export const USAGE = `Usage: ${COMMAND} <did> [options]

Resolve a did:iden3 (or did:polygonid) identifier with @thisdid/iden3-did-resolver and print the DIF
resolution result as JSON on stdout. The same command serves did:polygonid.

Options:
  --state <hex>          resolve at this committed identity state: 64 hex digits,
                         little-endian, as the document's info.state is written
  --gist <hex>           resolve under this GIST root: 64 hex digits, little-endian,
                         as the document's global.root is written (not with --state)
  --version-id <id>      pass versionId to the resolver (did:iden3 defines none:
                         answered featureNotSupported)
  --version-time <iso>   pass versionTime to the resolver (likewise)
  --compact              single-line JSON (default: pretty-printed)
  -h, --help             show this help

Environment (per network, with ALCHEMY_API_KEY; an unconfigured network
reports notConfigured):
  IDEN3_RPC_POLYGON_MAIN_BASE_URL   Alchemy URL for Polygon mainnet, without the key
  IDEN3_RPC_POLYGON_AMOY_BASE_URL   Alchemy URL for Polygon Amoy, without the key
  ALCHEMY_API_KEY                   sent to the *_BASE_URL endpoints as an
                                    "Authorization: Bearer" header, never in the URL
  POLYGONID_RPC_POLYGON_*           accepted as aliases of the IDEN3_* variables
  IDEN3_TIMEOUT_MS                  integer — per-request bound in ms

Exit status: 0 resolved, 1 resolution error, 2 usage or configuration error.
`;

export type CliEnv = Readonly<Record<string, string | undefined>>;

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface ParsedArgs {
  did?: string;
  resolutionOptions: DIDResolutionOptions;
  compact: boolean;
  help: boolean;
  error?: string;
}

/** Thrown for a malformed environment value; reported as exit status 2. */
export class CliConfigError extends Error {}

/** An optional non-negative integer variable. */
export function envInteger(env: CliEnv, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new CliConfigError(
      `${name} must be a non-negative integer, got "${env[name]}"`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new CliConfigError(`${name} exceeds the maximum safe integer`);
  }
  return value;
}

/**
 * The Alchemy endpoint for a public URL variable and the ALCHEMY_API_KEY
 * secret, exactly as the ThisDID Worker composes it: the key is sent as an
 * `Authorization: Bearer` header and is never part of the URL, so it cannot
 * show wherever the URL is logged. Both halves must be present, and there is
 * no variable for a complete URL with the key in it.
 */
function alchemyRpc(
  base: string | undefined,
  key: string | undefined,
): { rpcUrl: string; rpcHeaders: Record<string, string> } | undefined {
  const trimmedBase = base?.trim();
  const trimmedKey = key?.trim();
  if (!trimmedBase || !trimmedKey) return undefined;
  return {
    rpcUrl: trimmedBase.replace(/\/+$/, ""),
    rpcHeaders: { Authorization: `Bearer ${trimmedKey}` },
  };
}

/** Map the documented environment variables onto `getResolver()` options. */
export function optionsFromEnv(env: CliEnv): Iden3ResolverOptions {
  const options: Iden3ResolverOptions = {};
  const networks: Record<string, Iden3Network> = {};
  for (const [network, suffix] of [
    ["polygon:main", "POLYGON_MAIN"],
    ["polygon:amoy", "POLYGON_AMOY"],
  ] as const) {
    const configured: Iden3Network | undefined =
      alchemyRpc(env[`IDEN3_RPC_${suffix}_BASE_URL`], env.ALCHEMY_API_KEY) ??
      alchemyRpc(env[`POLYGONID_RPC_${suffix}_BASE_URL`], env.ALCHEMY_API_KEY);
    if (configured) networks[network] = configured;
  }
  if (Object.keys(networks).length > 0) options.networks = networks;
  const timeoutMs = envInteger(env, "IDEN3_TIMEOUT_MS");
  if (timeoutMs !== undefined) options.timeoutMs = timeoutMs;
  return options;
}

/** Parse `<did> [--state h] [--gist h] [--version-id x] [--version-time t] [--compact] [--help]`. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    resolutionOptions: {},
    compact: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      parsed.help = true;
      return parsed;
    }
    if (arg === "--compact") {
      parsed.compact = true;
      continue;
    }
    if (
      arg === "--state" ||
      arg === "--gist" ||
      arg === "--version-id" ||
      arg === "--version-time"
    ) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) {
        return { ...parsed, error: `${arg} requires a value` };
      }
      if (arg === "--state") parsed.resolutionOptions.state = value;
      else if (arg === "--gist") parsed.resolutionOptions.gist = value;
      else if (arg === "--version-id")
        parsed.resolutionOptions.versionId = value;
      else parsed.resolutionOptions.versionTime = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ...parsed, error: `unknown option ${arg}` };
    }
    if (parsed.did !== undefined) {
      return { ...parsed, error: `unexpected argument ${arg}` };
    }
    parsed.did = arg;
  }
  if (parsed.did === undefined) return { ...parsed, error: "missing <did>" };
  return parsed;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run the CLI; returns the process exit status. Never throws. */
export async function main(
  argv: readonly string[],
  env: CliEnv,
  io: CliIo,
): Promise<number> {
  const args = parseArgs(argv);
  if (args.help) {
    io.stdout(USAGE);
    return 0;
  }
  if (args.error !== undefined || args.did === undefined) {
    io.stderr(`${COMMAND}: ${args.error ?? "missing <did>"}\n\n${USAGE}`);
    return 2;
  }

  let options: Iden3ResolverOptions;
  try {
    options = optionsFromEnv(env);
  } catch (error) {
    io.stderr(`${COMMAND}: ${describe(error)}\n`);
    return 2;
  }

  let result;
  try {
    const resolver = new Resolver(getResolver(options));
    result = await resolver.resolve(args.did, args.resolutionOptions);
  } catch (error) {
    // The driver reports its own failures as results; anything thrown is a
    // host-level fault, reported in the same DIF shape so callers parse one
    // format.
    result = {
      didResolutionMetadata: {
        error: "internalError",
        message: describe(error),
      },
      didDocument: null,
      didDocumentMetadata: {},
    };
  }
  io.stdout(`${JSON.stringify(result, null, args.compact ? undefined : 2)}\n`);
  return typeof result.didResolutionMetadata?.error === "string" ? 1 : 0;
}
