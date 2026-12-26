// 用项目自带 Vite（SSR 打包）把纯逻辑单元测试打成一个 Node 可运行文件，然后 node --test 运行。
// 用法：node verification/daynight-v1/scripts/run-unit.mjs
import { build } from "vite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const outDir = path.join(root, "verification/daynight-v1/data");
fs.mkdirSync(outDir, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: "warn",
  build: {
    ssr: path.join(root, "verification/daynight-v1/scripts/unit-libs.test.mjs"),
    outDir,
    emptyOutDir: false,
    minify: false,
    target: "node22",
    rollupOptions: { output: { entryFileNames: "unit-libs.bundle.mjs" } },
  },
});

const r = spawnSync(process.execPath, ["--test", path.join(outDir, "unit-libs.bundle.mjs")], { stdio: "inherit", cwd: root });
process.exit(r.status ?? 1);