/**
 * Command-line resolution for @thisdid/nfd-did-resolver.
 *
 * `thisdid-resolve-nfd <did>` resolves one did:nfd identifier with this
 * package alone — no resolver service, no Worker — and prints the DIF
 * resolution result as JSON on stdout.
 * Configuration comes from environment variables, so a `.dev.vars` file or a
 * Worker's vars drive the CLI unchanged.
 * Exit status: 0 resolved, 1 the resolver reported an error
 * (`didResolutionMetadata.error` is set), 2 usage or configuration error.
 *
 * `main()` is pure over its inputs (argv, env, an output sink) so it is unit
 * tested directly; `bin.ts` is the thin executable that binds it to the
 * process.
 */
import { type DIDResolutionOptions } from "did-resolver";
import { type NfdResolverOptions } from "./resolver.js";
export declare const COMMAND = "thisdid-resolve-nfd";
export declare const USAGE = "Usage: thisdid-resolve-nfd <did> [options]\n\nResolve a did:nfd identifier (an NFD name, or an Algorand address for reverse\nresolution) with @thisdid/nfd-did-resolver and print the DIF resolution result\nas JSON on stdout. NFDs are read from the Algorand blockchain through an algod\nnode; no API key is needed.\n\nOptions:\n  --accept <type>        application/did+ld+json (default) or application/did+json\n  --version-id <id>      pass versionId to the resolver (did:nfd keeps no versions:\n                         answered featureNotSupported)\n  --version-time <iso>   pass versionTime to the resolver (likewise)\n  --compact              single-line JSON (default: pretty-printed)\n  -h, --help             show this help\n\nEnvironment:\n  NFD_ALGOD_URL          algod REST URL (default https://mainnet-api.4160.nodely.dev)\n  NFD_ALGOD_TOKEN        sent as X-Algo-API-Token when set\n  NFD_REGISTRY_ID        NFD Registry application id (default 760937186, mainnet)\n  NFD_TIMEOUT_MS         integer \u2014 per-request bound in ms (default 6000)\n\nExit status: 0 resolved, 1 resolution error, 2 usage or configuration error.\n";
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
export declare class CliConfigError extends Error {
}
/** An optional non-negative integer variable. */
export declare function envInteger(env: CliEnv, name: string): number | undefined;
/** Map the documented environment variables onto `getResolver()` options. */
export declare function optionsFromEnv(env: CliEnv): NfdResolverOptions;
/** Parse `<did> [--accept t] [--version-id x] [--version-time t] [--compact] [--help]`. */
export declare function parseArgs(argv: readonly string[]): ParsedArgs;
/** Run the CLI; returns the process exit status. Never throws. */
export declare function main(argv: readonly string[], env: CliEnv, io: CliIo): Promise<number>;
//# sourceMappingURL=cli.d.ts.map