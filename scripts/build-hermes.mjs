import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugin = path.join(root, "plugins/local-model-info");
const native = path.join(root, "plugins/hermes-model-studio");
const require = createRequire(path.join(plugin, "package.json"));
const esbuild = require("esbuild");
function run(binary, args) {
  const result = spawnSync(process.execPath, [path.join(plugin, "node_modules", ...binary.split("/")), ...args], { cwd: plugin, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`Hermes build failed (${args[0]}).`);
}
run("typescript/bin/tsc", ["-p", "tsconfig.server.json"]);
await esbuild.build({ absWorkingDir: plugin, entryPoints: ["src/shared/rpc.ts"], bundle: true, format: "esm", platform: "node", outfile: "dist/shared/rpc.js" });
await esbuild.build({ absWorkingDir: plugin, entryPoints: ["src/hermes/core-cli.ts"], bundle: true, format: "esm", platform: "node", alias: { "@opencode/plugin/rpc": "./src/hermes/rpc.ts" }, outfile: "../hermes-model-studio/dist/core.mjs" });
const { StudioRpc } = await import(pathToFileURL(path.join(plugin, "dist/shared/rpc.js")).href);
fs.mkdirSync(path.join(native, "dist"), { recursive: true });
fs.writeFileSync(path.join(native, "dist/contract.json"), JSON.stringify(StudioRpc, null, 2) + "\n");
const skill = "skills/opencode-local/SKILL.md";
fs.mkdirSync(path.dirname(path.join(native, skill)), { recursive: true });
fs.copyFileSync(path.join(root, "integrations/hermes", skill), path.join(native, skill));
run("vite/bin/vite.js", ["build", "--config", "vite.hermes.config.ts"]);
const { build } = await import(pathToFileURL(require.resolve("vite")).href);
const { gui } = await import(pathToFileURL(path.join(plugin, "node_modules/@opencode/plugin/dist/gui/vite.js")).href);
await build({ configFile: false, root: plugin,
  plugins: [gui({ entry: "../hermes-tab/src/gui.tsx", outFile: "../hermes-tab/gui-experimental.cjs" })],
  build: { target: "esnext", minify: false },
});
