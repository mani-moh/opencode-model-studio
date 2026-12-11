import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { packageRelease } from "../scripts/package-release.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(root, "plugins/local-model-info");
  const write = (name, value = "fixture") => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), value);
  };
  write("plugins/local-model-info/package.json", JSON.stringify({ name: "local-model-info", version: "1.0.0" }));
  for (const file of ["index.js", "gui-experimental.cjs", "dist/server/plugin.mjs", "dist/shared/rpc.js"]) {
    write(`plugins/local-model-info/${file}`, `fixture ${file}`);
  }
  for (const file of [
    "README.md", "CHANGELOG.md", "THIRD_PARTY_NOTICES.md", "SECURITY.md", "CONTRIBUTING.md", "LICENSES/fixture.txt",
    "docs/INSTALL.md", "docs/SCORER_PROVENANCE.md", "docs/TRANSPORT_COMPATIBILITY.md",
    "docs/ENDPOINT_VERIFICATION.md", "docs/ERROR_REDACTION_VERIFICATION.md", "docs/BASELINE_VERIFICATION.md",
    "docs/IMPROVEMENT_PLAN.md", "docs/fingerprinting-research-2026-12-11.md", "docs/DEPENDENCY_AUDIT.md", "docs/RELEASE_1.0.0.md",
  ]) write(file);
  write("opencode.jsonc", "private-fixture-config");
  write("plugins/local-model-info/.env", "private-fixture-env");
  write("plugins/local-model-info/node_modules/private.txt", "private-fixture-dependency");
  return { root, plugin, output: path.join(root, "output") };
}

test("release archive contains the versioned runnable plugin, checksums and notices, excluding private files", (t) => {
  const f = fixture(t);
  const revision = "a".repeat(40);
  const archive = packageRelease(f.root, f.output, revision);
  assert.equal(path.basename(archive), "opencode-model-studio-v1.0.0.tar.gz");
  const entries = execFileSync("tar", ["-tzf", path.basename(archive)], { cwd: f.output, encoding: "utf8" });
  assert.match(entries, /opencode-model-studio\/dist\/server\/plugin\.mjs/);
  assert.match(entries, /opencode-model-studio\/LICENSES\/fixture\.txt/);
  assert.doesNotMatch(entries, /opencode\.jsonc|\.env|node_modules|\.git\//);
  const unpacked = path.join(f.root, "unpacked");
  fs.mkdirSync(unpacked);
  execFileSync("tar", ["-xzf", path.basename(archive), "-C", "../unpacked"], { cwd: f.output });
  const extracted = path.join(unpacked, "opencode-model-studio");
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, "release.json"), "utf8"));
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.revision, revision);
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(hash, createHash("sha256").update(fs.readFileSync(path.join(extracted, file))).digest("hex"), file);
  }
  const archiveHash = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  assert.equal(fs.readFileSync(path.join(f.output, "SHA256SUMS"), "utf8"), `${archiveHash}  ${path.basename(archive)}\n`);
});

test("release packaging rejects incomplete builds, invalid versions and invalid revisions before creating an archive", (t) => {
  const f = fixture(t);
  assert.throws(() => packageRelease(f.root, f.output, "not-a-revision"), /revision/i);
  fs.writeFileSync(path.join(f.plugin, "package.json"), JSON.stringify({ version: "../escape" }));
  assert.throws(() => packageRelease(f.root, f.output, "a".repeat(40)), /version/i);
  fs.writeFileSync(path.join(f.plugin, "package.json"), JSON.stringify({ version: "1.0.0" }));
  fs.unlinkSync(path.join(f.plugin, "dist/server/plugin.mjs"));
  assert.throws(() => packageRelease(f.root, f.output, "a".repeat(40)), /plugin\.mjs/);
  assert.equal(fs.existsSync(f.output), false);
});

test("built release imports both server and RPC entrypoints without a dependency installation", (t) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "studio-release-import-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const archive = packageRelease(root, output, "a".repeat(40));
  execFileSync("tar", ["-xzf", path.basename(archive)], { cwd: output });
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from 'node:assert/strict';
    const server = await import('./index.js');
    const contract = await import('./dist/shared/rpc.js');
    assert.ok(server.default);
    assert.equal(contract.StudioRpc.id, 'local-model-info');
    assert.ok(contract.StudioRpc.methods.modelEndpointSet);
  `], { cwd: path.join(output, "opencode-model-studio"), encoding: "utf8" });
});
