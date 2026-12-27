// Builds and runs batch-3 unit tests with project Vite SSR bundle (output confined to daynight-v2 evidence).
// Usage: node verification/daynight-v2/scripts/run-unit-batch3.mjs [--which new|old]
import { build } from "vite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const whichIdx = process.argv.indexOf("--which");
const which = whichIdx >= 0 ? process.argv[whichIdx + 1] : "new";
const entry = which === "old" ? "unit-batch3-old.test.mjs" : "unit-batch3.test.mjs";
const outDir = path.join(root, "verification/daynight-v2/evidence/batch3", which === "old" ? "unit-old" : "unit");
fs.mkdirSync(outDir, { recursive: true });
const bundleName = `unit-batch3-${which}.bundle.mjs`;
await build({
  configFile: false,
  root,
  logLevel: "warn",
  build: {
    ssr: path.join(root, "verification/daynight-v2/scripts", entry),
    outDir,
    emptyOutDir: false,
    minify: false,
    target: "node22",
    rollupOptions: { output: { entryFileNames: bundleName } },
  },
});
const r = spawnSync(process.execPath, ["--test", path.join(outDir, bundleName)], { stdio: "inherit", cwd: root });
process.exit(r.status ?? 1);