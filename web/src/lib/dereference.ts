/**
 * DID URL dereferencing in the browser (W3C DID Resolution v1.0 §5; plan
 * Phase 3, owner's decisions of 2026-12-15): the GoPlausible DID URL
 * Dereferencer library, run client-side. ThisDID's servers resolve the DID
 * when ThisDID is the chosen resolver; everything else (the strategy, the
 * fetch of a service resource, the fragment) happens in this browser.
 *
 * - Settings (plan R2, R3) live in localStorage only: the resolver to trust
 *   per DID method (ThisDID, DIF's Universal Resolver, or an HTTPS binding
 *   endpoint), whether service resources are fetched or only shown, whether
 *   relativeRef is applied, and whether versionId and versionTime are
 *   promoted to resolution options (decision D13; on by default, as in the
 *   library's CLI and ThisDID's MCP tool).
 * - Fetches leave with no credentials and no referrer; redirects are
 *   followed by the browser and the final URL is checked (the library's
 *   "follow" mode, since a browser hides redirect targets).
 * - Where the browser will not let the page read a response (CORS), the
 *   resource URL is shown and opened by navigation, labelled "not observed"
 *   (plan D24).
 */

import {
  dereference,
  httpBindingResolver,
  isDid,
  isDidUrl,
  type DereferenceOptions,
  type DidResolver,
  type Outcome,
} from "@thisdid/did-url-dereferencer";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

/** DIF's Universal Resolver, which answers browsers on thisdid.com (checked 2026-12-15). */
export const DIF_RESOLVER = "https://uniresolver.io/1.0/identifiers";

/** "thisdid", "dif", or the HTTPS binding endpoint of another resolver. */
export type ResolverChoice = string;

export interface DerefSettings {
  /** The resolver for every method without its own entry. */
  resolver: ResolverChoice;
  /** Resolver per DID method name. */
  byMethod: Record<string, ResolverChoice>;
  /** true: fetch service resources in this browser; false: show their URLs. */
  fetchResources: boolean;
  relativeRef: boolean;
  promoteVersions: boolean;
}

export const DEFAULT_SETTINGS: DerefSettings = {
  resolver: "thisdid",
  byMethod: {},
  fetchResources: true,
  relativeRef: true,
  promoteVersions: true,
};

const STORAGE_KEY = "thisdid:dereference-settings:v1";

const METHOD_NAME = /^[a-z0-9]{1,64}$/;

/** Why an endpoint typed as a resolver cannot be used, or null. */
export function endpointProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Not a URL.";
  }
  if (url.protocol !== "https:") return "Use an https:// endpoint.";
  if (url.username || url.password)
    return "No user name or password in the URL.";
  if (url.search || url.hash) {
    return "No query or fragment: the DID is appended to the path (§9.1).";
  }
  return null;
}

function validChoice(choice: unknown): choice is ResolverChoice {
  return (
    choice === "thisdid" ||
    choice === "dif" ||
    (typeof choice === "string" && endpointProblem(choice) === null)
  );
}

/** The settings kept in this browser, with anything unusable dropped. */
export function loadSettings(): DerefSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const value = JSON.parse(raw) as Partial<DerefSettings>;
    const byMethod: Record<string, ResolverChoice> = {};
    for (const [method, choice] of Object.entries(value.byMethod ?? {})) {
      if (METHOD_NAME.test(method) && validChoice(choice))
        byMethod[method] = choice;
    }
    return {
      resolver: validChoice(value.resolver) ? value.resolver : "thisdid",
      byMethod,
      fetchResources: value.fetchResources !== false,
      relativeRef: value.relativeRef !== false,
      promoteVersions: value.promoteVersions !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: DerefSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode or a full store: the settings last for this page only.
  }
}

/** The HTTPS binding endpoint a choice stands for. */
export function endpointFor(choice: ResolverChoice): string {
  if (choice === "thisdid") {
    return new URL(`${API_BASE}/1.0/identifiers`, window.location.origin).href;
  }
  if (choice === "dif") return DIF_RESOLVER;
  return choice;
}

/** A label for a choice, for the settings and the result. */
export function choiceLabel(choice: ResolverChoice): string {
  if (choice === "thisdid") return "ThisDID";
  if (choice === "dif") return "DIF Universal Resolver (uniresolver.io)";
  return choice;
}

/** Whether the input is a DID URL with more than a DID: a path, query or fragment. */
export function isDidUrlInput(input: string): boolean {
  const value = input.trim();
  return !isDid(value) && isDidUrl(value);
}

/** The browser fetch for the library: no credentials, no referrer, no cache. */
const REQUEST_INIT: RequestInit = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
  mode: "cors",
  cache: "no-store",
};

const browserFetch: typeof fetch = (input, init) =>
  fetch(input, { ...REQUEST_INIT, ...init });

export function browserOptions(settings: DerefSettings): DereferenceOptions {
  const resolvers = new Map<string, DidResolver>();
  const resolverFor = (choice: ResolverChoice): DidResolver => {
    const endpoint = endpointFor(choice);
    let resolver = resolvers.get(endpoint);
    if (!resolver) {
      resolver = httpBindingResolver(endpoint, {
        fetch: browserFetch,
        timeoutMs: 20_000,
      });
      resolvers.set(endpoint, resolver);
    }
    return resolver;
  };
  const byMethod: Record<string, DidResolver> = {};
  for (const [method, choice] of Object.entries(settings.byMethod)) {
    byMethod[method] = resolverFor(choice);
  }
  return {
    resolvers: { byMethod, fallback: resolverFor(settings.resolver) },
    promote: {
      parameters: settings.promoteVersions ? ["versionId", "versionTime"] : [],
    },
    relativeRef: settings.relativeRef,
    fetch: {
      enabled: settings.fetchResources,
      redirectMode: "follow",
      requestInit: REQUEST_INIT,
    },
  };
}

/** Dereferences a DID URL in this browser. Never throws. */
export function dereferenceInBrowser(
  didUrl: string,
  settings: DerefSettings,
): Promise<Outcome> {
  return dereference(didUrl.trim(), browserOptions(settings));
}

/** What a content preview shows. */
export type Preview =
  | { kind: "json"; text: string }
  | { kind: "text"; text: string; html: boolean }
  | { kind: "binary"; byteLength: number }
  | { kind: "none" };

/** The preview of dereferenced content: JSON, text (HTML as text), or the size of bytes (plan §10). */
export function previewOf(content: unknown, contentType?: string): Preview {
  if (content === undefined) return { kind: "none" };
  if (content instanceof Uint8Array) {
    return { kind: "binary", byteLength: content.byteLength };
  }
  if (typeof content === "string") {
    const mediaType = (contentType ?? "").split(";")[0].trim().toLowerCase();
    return {
      kind: "text",
      text: content,
      html: mediaType === "text/html" || mediaType === "application/xhtml+xml",
    };
  }
  return { kind: "json", text: JSON.stringify(content, null, 2) };
}

/** An endpoint the browser could not read: a network failure, CORS among them. */
export interface Unread {
  resourceUrl: string;
  reason: string;
}

/**
 * The endpoints whose request failed in the browser itself, as distinct from
 * an HTTP error or a refused destination. The browser does not say whether it
 * was CORS, a network error or a blocked request (plan D24).
 */
export function unreadEndpoints(outcome: Outcome): Unread[] {
  if (outcome.status !== "failed") return [];
  const cause = outcome.error.cause as
    { attempts?: Array<Record<string, unknown>> } | undefined;
  return (cause?.attempts ?? [])
    .filter(
      (a) =>
        typeof a.resourceUrl === "string" &&
        typeof a.failed === "string" &&
        a.failed.startsWith("request failed"),
    )
    .map((a) => ({
      resourceUrl: a.resourceUrl as string,
      reason: a.failed as string,
    }));
}
