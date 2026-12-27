// Builds and runs the Office navigation unit tests with the project Vite SSR bundle.
// Output is confined to verification/reading-v3/evidence/unit-office/.
// Usage: node verification/reading-v3/scripts/run-unit-office.mjs
import { build } from "vite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const outDir = path.join(root, "verification/reading-v3/evidence/unit-office");
fs.mkdirSync(outDir, { recursive: true });
const bundleName = "unit-office.bundle.mjs";
await build({
  configFile: false,
  root,
  logLevel: "warn",
  build: {
    ssr: path.join(root, "verification/reading-v3/scripts/unit-office.test.mjs"),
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
