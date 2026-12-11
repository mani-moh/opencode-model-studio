import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const runtimeFiles = ["package.json", "index.js", "gui-experimental.cjs", "dist/server/plugin.mjs", "dist/shared/rpc.js"];
const documents = [
  "README.md", "CHANGELOG.md", "THIRD_PARTY_NOTICES.md", "SECURITY.md", "CONTRIBUTING.md", "LICENSES",
  "docs/INSTALL.md", "docs/SCORER_PROVENANCE.md", "docs/TRANSPORT_COMPATIBILITY.md",
  "docs/ENDPOINT_VERIFICATION.md", "docs/ERROR_REDACTION_VERIFICATION.md", "docs/BASELINE_VERIFICATION.md",
  "docs/IMPROVEMENT_PLAN.md", "docs/fingerprinting-research-2026-12-11.md", "docs/DEPENDENCY_AUDIT.md", "docs/RELEASE_1.0.0.md",
];
const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export function packageRelease(root, outputDirectory, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Release requires a full Git revision.");
  const plugin = path.join(root, "plugins/local-model-info");
  const { version } = JSON.parse(fs.readFileSync(path.join(plugin, "package.json"), "utf8"));
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Release requires a numbered version.");
  for (const file of runtimeFiles) {
    if (!fs.statSync(path.join(plugin, file)).isFile()) throw new Error(`Missing build file: ${file}`);
  }
  for (const file of documents) fs.accessSync(path.join(root, file));
  const archive = path.join(outputDirectory, `opencode-model-studio-v${version}.tar.gz`);
  if (fs.existsSync(archive)) throw new Error(`Release archive already exists: ${archive}`);
  fs.mkdirSync(outputDirectory, { recursive: true });
  const staging = fs.mkdtempSync(path.join(outputDirectory, ".release-"));
  const destination = path.join(staging, "opencode-model-studio");
  try {
    for (const [source, files] of [[plugin, runtimeFiles], [root, documents]]) {
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(destination, file)), { recursive: true });
        fs.cpSync(path.join(source, file), path.join(destination, file), { recursive: true });
      }
    }
    const files = Object.fromEntries(fs.readdirSync(destination, { recursive: true })
      .filter(file => fs.statSync(path.join(destination, file)).isFile())
      .sort()
      .map(file => [file.replaceAll("\\", "/"), sha256(path.join(destination, file))]));
    fs.writeFileSync(path.join(destination, "release.json"), JSON.stringify({ version, revision, files }, null, 2) + "\n");
    execFileSync("tar", ["-czf", path.basename(archive), "-C", path.basename(staging), "opencode-model-studio"], { cwd: outputDirectory });
    fs.writeFileSync(path.join(outputDirectory, "SHA256SUMS"), `${sha256(archive)}  ${path.basename(archive)}\n`);
    return archive;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function packageHermesRelease(root, outputDirectory, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Release requires a full Git revision.");
  const plugin = path.join(root, "plugins/hermes-model-studio");
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "plugins/local-model-info/package.json"), "utf8"));
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Release requires a numbered version.");
  const manifest = fs.readFileSync(path.join(plugin, "plugin.yaml"), "utf8");
  if (manifest.match(/^version:\s*["']?([^\s"']+)/m)?.[1] !== version) throw new Error("Hermes and Studio release versions must match.");
  const required = ["__init__.py", "generate_worker.py", "plugin.yaml", "dashboard/manifest.json", "dashboard/plugin_api.py", "dist/core.mjs", "dist/contract.json", "desktop/plugin.js", "skills/opencode-local/SKILL.md"];
  for (const file of required) if (!fs.statSync(path.join(plugin, file)).isFile()) throw new Error(`Missing Hermes build file: ${file}`);
  const files = fs.readdirSync(plugin, { recursive: true }).map(file => file.replaceAll("\\", "/"))
    .filter(file => required.includes(file) || /^(studio|dashboard)\/(?!.*__pycache__\/)[A-Za-z0-9_/-]+\.py$/.test(file));
  const nativeDocs = ["THIRD_PARTY_NOTICES.md", "LICENSES", "docs/INSTALL_HERMES.md", "docs/HERMES_PORT.md", "docs/HERMES_VERIFICATION.md"];
  const integrations = ["README.md", "sync-opencode-providers-to-hermes.py", "import-studio.py", "sync-providers-auto.ps1", "sync-providers-hidden.vbs", "skills/opencode-local/SKILL.md"];
  const embed = ["package.json", "gui-experimental.cjs", "README.md"];
  for (const file of [...files.map(file => path.join(plugin, file)), ...nativeDocs.map(file => path.join(root, file)),
    ...integrations.map(file => path.join(root, "integrations/hermes", file)), ...embed.map(file => path.join(root, "plugins/hermes-tab", file))]) {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error("Release inputs must not be symbolic links.");
  }
  const archive = path.join(outputDirectory, `hermes-model-studio-v${version}.tar.gz`);
  if (fs.existsSync(archive)) throw new Error(`Release archive already exists: ${archive}`);
  fs.mkdirSync(outputDirectory, { recursive: true });
  const staging = fs.mkdtempSync(path.join(outputDirectory, ".hermes-release-"));
  const destination = path.join(staging, "model-studio");
  try {
    for (const [source, names] of [[plugin, files], [root, nativeDocs]]) {
      for (const file of names) {
        fs.mkdirSync(path.dirname(path.join(destination, file)), { recursive: true });
        fs.cpSync(path.join(source, file), path.join(destination, file), { recursive: true });
      }
    }
    for (const [source, target, names] of [["integrations/hermes", "integrations/hermes", integrations], ["plugins/hermes-tab", "integrations/hermes/hermes-tab", embed]]) {
      for (const file of names) {
        const destinationFile = path.join(destination, target, file);
        fs.mkdirSync(path.dirname(destinationFile), { recursive: true });
        fs.copyFileSync(path.join(root, source, file), destinationFile);
      }
    }
    const hashes = Object.fromEntries(fs.readdirSync(destination, { recursive: true })
      .filter(file => fs.statSync(path.join(destination, file)).isFile()).sort()
      .map(file => [file.replaceAll("\\", "/"), sha256(path.join(destination, file))]));
    fs.writeFileSync(path.join(destination, "release.json"), JSON.stringify({ version, revision, files: hashes }, null, 2) + "\n");
    execFileSync("tar", ["-czf", path.basename(archive), "-C", path.basename(staging), "model-studio"], { cwd: outputDirectory });
    fs.appendFileSync(path.join(outputDirectory, "SHA256SUMS"), `${sha256(archive)}  ${path.basename(archive)}\n`);
    return archive;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()) {
    throw new Error("Commit the reviewed release source before packaging.");
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const output = path.resolve(process.argv[2] ?? path.join(root, "dist/releases"));
  console.log(packageRelease(root, output, revision));
  console.log(packageHermesRelease(root, output, revision));
}
