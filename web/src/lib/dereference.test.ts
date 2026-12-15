import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserOptions,
  DEFAULT_SETTINGS,
  dereferenceInBrowser,
  endpointFor,
  endpointProblem,
  isDidUrlInput,
  loadSettings,
  previewOf,
  saveSettings,
  unreadEndpoints,
} from "./dereference";

const DID = "did:example:123";

function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
}

beforeEach(() => {
  vi.stubGlobal("window", {
    location: { origin: "https://thisdid.com" },
    localStorage: storage(),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the DID URL mode", () => {
  it("starts for a DID with a path, query or fragment, never for a bare DID", () => {
    expect(isDidUrlInput(DID)).toBe(false);
    expect(isDidUrlInput(`${DID}#key-1`)).toBe(true);
    expect(isDidUrlInput(`${DID}?service=files`)).toBe(true);
    expect(isDidUrlInput(`${DID}/path`)).toBe(true);
    expect(isDidUrlInput("not a did")).toBe(false);
  });

  it("checks a typed resolver endpoint", () => {
    expect(
      endpointProblem("https://resolver.example/1.0/identifiers"),
    ).toBeNull();
    expect(
      endpointProblem("http://resolver.example/1.0/identifiers"),
    ).toContain("https");
    expect(endpointProblem("https://u:p@resolver.example/x")).toContain(
      "user name",
    );
    expect(endpointProblem("https://resolver.example/x?y=1")).toContain(
      "No query",
    );
    expect(endpointProblem("resolver")).toBe("Not a URL.");
  });

  it("keeps the settings in this browser, dropping what it cannot use", () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    saveSettings({
      ...DEFAULT_SETTINGS,
      resolver: "dif",
      byMethod: { web: "https://resolver.example/1.0/identifiers" },
      fetchResources: false,
    });
    expect(loadSettings()).toMatchObject({
      resolver: "dif",
      byMethod: { web: "https://resolver.example/1.0/identifiers" },
      fetchResources: false,
      relativeRef: true,
    });
    window.localStorage.setItem(
      "thisdid:dereference-settings:v1",
      JSON.stringify({
        resolver: "http://insecure.example",
        byMethod: { WEB: "dif", key: "javascript:alert(1)", ok: "thisdid" },
      }),
    );
    expect(loadSettings()).toMatchObject({
      resolver: "thisdid",
      byMethod: { ok: "thisdid" },
    });
  });

  it("asks ThisDID on this origin, fetches without credentials or referrer, and lets the browser follow redirects", () => {
    expect(endpointFor("thisdid")).toBe("https://thisdid.com/1.0/identifiers");
    const options = browserOptions(DEFAULT_SETTINGS);
    expect(options.fetch).toMatchObject({
      enabled: true,
      redirectMode: "follow",
      requestInit: { credentials: "omit", referrerPolicy: "no-referrer" },
    });
    expect(options.promote).toEqual({
      parameters: ["versionId", "versionTime"],
    });
    expect(
      browserOptions({
        ...DEFAULT_SETTINGS,
        promoteVersions: false,
        fetchResources: false,
      }),
    ).toMatchObject({ promote: { parameters: [] }, fetch: { enabled: false } });
  });
});

describe("dereferencing in the browser", () => {
  const document = {
    id: DID,
    service: [
      {
        id: `${DID}#files`,
        type: "LinkedDomains",
        serviceEndpoint: "https://files.example/",
      },
    ],
  };

  it("resolves through ThisDID, then reports an endpoint the page could not read", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        expect(init).toMatchObject({
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (url.startsWith("https://thisdid.com/1.0/identifiers/")) {
          return Response.json(
            {
              didResolutionMetadata: {},
              didDocument: document,
              didDocumentMetadata: {},
            },
            { headers: { "content-type": "application/did-resolution" } },
          );
        }
        throw new TypeError("Failed to fetch");
      }),
    );
    const outcome = await dereferenceInBrowser(
      `${DID}?service=files`,
      DEFAULT_SETTINGS,
    );
    expect(calls).toEqual([
      `https://thisdid.com/1.0/identifiers/${encodeURIComponent(DID)}`,
      "https://files.example/",
    ]);
    expect(outcome).toMatchObject({
      status: "failed",
      error: { name: "DEREFERENCING_ERROR_NO_SERVICE_ENDPOINTS_SUCCEED" },
    });
    expect(unreadEndpoints(outcome)).toEqual([
      {
        resourceUrl: "https://files.example/",
        reason: "request failed: Failed to fetch",
      },
    ]);
  });

  it("previews JSON, text (HTML as text) and bytes by size only", () => {
    expect(previewOf({ a: 1 })).toEqual({
      kind: "json",
      text: '{\n  "a": 1\n}',
    });
    expect(previewOf("<b>x</b>", "text/html; charset=utf-8")).toEqual({
      kind: "text",
      text: "<b>x</b>",
      html: true,
    });
    expect(previewOf(new Uint8Array(3))).toEqual({
      kind: "binary",
      byteLength: 3,
    });
    expect(previewOf(undefined)).toEqual({ kind: "none" });
  });
});
