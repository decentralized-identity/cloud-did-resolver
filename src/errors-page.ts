/**
 * thisdid.com/errors — the definition of ThisDID's own error types (Phase 1,
 * decision D16). DID Resolution §8: a specification that defines an error
 * type not in §8 MUST define the URL to use as its `type` value, and MAY
 * declare which §8 type it refines. Every type here refines INTERNAL_ERROR.
 * The `type` URLs in src/did-errors.ts point at the anchors of this page.
 */
import { SPEC_ERROR_BASE, THISDID_ERROR_TYPES } from "./did-errors";

const CRD = "https://www.w3.org/TR/2026/CRD-did-resolution-1.0-20261130/";

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export function renderErrorsPage(): string {
  const rows = Object.entries(THISDID_ERROR_TYPES)
    .map(
      ([name, t]) => `
    <section id="${name}">
      <h2>${name}</h2>
      <dl>
        <dt>type</dt><dd><code>${escapeHtml(t.type)}</code></dd>
        <dt>title</dt><dd>${escapeHtml(t.title)}</dd>
        <dt>HTTP status</dt><dd>${t.status}</dd>
        <dt>Refines</dt><dd><a href="${CRD}#INTERNAL_ERROR"><code>${SPEC_ERROR_BASE}INTERNAL_ERROR</code></a></dd>
      </dl>
      <p>${escapeHtml(t.description)}</p>
    </section>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>ThisDID error types</title>
<link rel="canonical" href="https://thisdid.com/errors"/>
<meta name="description" content="The error types ThisDID's DID resolver returns besides those of W3C DID Resolution, with their URLs and HTTP statuses."/>
<style>
  :root { color-scheme: light dark; --accent: #d97757; }
  body { font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 46rem; margin: 2.5rem auto; padding: 0 1.25rem; }
  h1 { font-size: 1.6rem; } h2 { font-size: 1.15rem; margin-top: 2rem; color: var(--accent); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; margin: .5rem 0; }
  dt { font-weight: 600; } dd { margin: 0; overflow-wrap: anywhere; }
  code { font: .9em ui-monospace, SFMono-Regular, Menlo, monospace; }
  a { color: inherit; }
</style>
</head>
<body>
<h1>ThisDID error types</h1>
<p>ThisDID's resolver reports errors as <a href="https://www.rfc-editor.org/rfc/rfc9457.html">RFC 9457</a> objects in <code>didResolutionMetadata.error</code>, as <a href="${CRD}#errors">W3C DID Resolution §8</a> describes. Most errors use the specification's own types (<code>${SPEC_ERROR_BASE}…</code>), with the HTTP statuses of <a href="${CRD}#bindings-https">§9.1</a>.</p>
<p>The types below are ThisDID's own. They describe what happened to the request, never the DID itself: when one is returned, nothing is known about whether the DID exists. Each refines <code>INTERNAL_ERROR</code>, as §8 allows.</p>
${rows}
<p><a href="/docs">API documentation</a> · <a href="/">ThisDID</a></p>
</body>
</html>`;
}
