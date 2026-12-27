// Builds and runs the PDF text-layer unit tests with the project Vite SSR bundle.
// Output is confined to verification/reading-v3/evidence/unit-pdftext/.
// Usage: node verification/reading-v3/scripts/run-unit-pdftext.mjs
import { build } from "vite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const outDir = path.join(root, "verification/reading-v3/evidence/unit-pdftext");
fs.mkdirSync(outDir, { recursive: true });
const bundleName = "unit-pdftext.bundle.mjs";
await build({
  configFile: false,
  root,
  logLevel: "warn",
  build: {
    ssr: path.join(root, "verification/reading-v3/scripts/unit-pdftext.test.mjs"),
    outDir,
    emptyOutDir: false,
    minify: false,
    target: "node22",
    rollupOptions: { output: { entryFileNames: bundleName } },
  },
});
const r = spawnSync(process.execPath, ["--test", path.join(outDir, bundleName)], {
  stdio: "inherit",
  cwd: root,
});
process.exit(r.status ?? 1);
