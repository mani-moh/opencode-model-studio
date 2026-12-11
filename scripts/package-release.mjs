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

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()) {
    throw new Error("Commit the reviewed release source before packaging.");
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  console.log(packageRelease(root, path.resolve(process.argv[2] ?? path.join(root, "dist/releases")), revision));
}
