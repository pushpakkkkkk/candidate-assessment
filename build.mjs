// Bundles the site into one file for the Netlify function (run by Netlify's build: `npm run build`).
// Bundling ourselves means Netlify doesn't have to work out which packages the function needs.
import { build } from 'esbuild';

await build({
  entryPoints: ['functions-src/server.mjs'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // pdf-parse loads its pdf.js worker from its own folder, so it ships as files (see netlify.toml).
  // node:sqlite is only used for local runs. The rest are optional extras packages probe for.
  external: ['pdf-parse', 'node:sqlite', 'cloudflare:sockets', 'pg-native', 'bufferutil', 'utf-8-validate', 'supports-color'],
  // Bundled CommonJS packages (Express etc.) call require() for Node built-ins. Set it globally rather than
  // declaring it, because Netlify's own bundling step adds a top-level 'require' of its own.
  banner: { js: "import { createRequire as __cr } from 'node:module'; globalThis.require ??= __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.log('Built dist/server.mjs');
