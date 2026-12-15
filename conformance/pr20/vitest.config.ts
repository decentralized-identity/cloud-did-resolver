import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("../../", import.meta.url));
const vendor = `${root}vendor/`;

// ThisDID's run of the W3C DID WG's draft DID URL dereferencing suite
// (`npm run conformance:pr20`). Not part of `npm test`: it fetches the suite's
// resources from GitHub Pages. The aliases are the root vitest config's.
export default defineConfig({
  root,
  resolve: {
    alias: [
      {
        find: /^@thisdid\/did-url-dereferencer$/,
        replacement: `${vendor}did-url-dereferencer/lib/index.js`,
      },
      { find: /^@thisdid\/(.+)$/, replacement: `${vendor}$1` },
      { find: /^did-resolver$/, replacement: `${vendor}did-resolver` },
    ],
  },
  test: {
    server: { deps: { external: [/\/vendor\//] } },
    include: ["conformance/pr20/*.test.ts"],
    testTimeout: 180_000,
  },
});
