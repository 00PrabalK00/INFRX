#!/usr/bin/env node
import { build, context } from "esbuild";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes("--watch");

const outFile = path.join(__dirname, "dist", "infrencex-cli.mjs");
await mkdir(path.dirname(outFile), { recursive: true });

// Banner intentionally does NOT advertise a source repo URL — the bundle
// is the only artifact the user is meant to see.
const banner = {
  js: [
    "#!/usr/bin/env node",
    "import { createRequire as __cli_createRequire } from 'node:module';",
    "const require = __cli_createRequire(import.meta.url);",
  ].join("\n"),
};

const config = {
  entryPoints: [path.join(__dirname, "src", "main.tsx")],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  jsx: "automatic",
  banner,
  // Mark Node built-ins external; bundle everything else (ink, react, etc.)
  external: ["node:*"],
  plugins: [
    {
      name: "stub-optional",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^(react-devtools-core|yoga-wasm-web)$/ }, (args) => ({
          path: args.path,
          namespace: "stub-optional",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "stub-optional" }, () => ({
          contents: "export default {}; export const connectToDevTools = () => {};",
          loader: "js",
        }));
      },
    },
  ],
  loader: { ".tsx": "tsx", ".ts": "ts" },
  legalComments: "none",
  // Production bundle: full minify + identifier/property mangle so the
  // downloaded artifact stays unreadable even after a beautifier pass.
  // Underscore-prefixed properties get renamed; external API surfaces
  // (no leading underscore) survive untouched.
  minify: true,
  minifyIdentifiers: true,
  minifySyntax: true,
  minifyWhitespace: true,
  mangleProps: /^_/,
  treeShaking: true,
  drop: ["debugger"],
  sourcemap: false,
  keepNames: false,
  logLevel: "info",
};

if (watch) {
  const ctx = await context(config);
  await ctx.watch();
  console.error("[cli build] watching...");
} else {
  await build(config);
  await chmod(outFile, 0o755);
  console.error(`[cli build] wrote ${outFile}`);
}
