import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as release from '../scripts/package-release.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), value); };
  write('plugins/local-model-info/package.json', '{"version":"1.1.0"}');
  write('plugins/hermes-model-studio/plugin.yaml', 'name: model-studio\nversion: 1.1.0\n');
  write('plugins/hermes-model-studio/__init__.py', 'def register(ctx): pass\n');
  write('plugins/hermes-model-studio/studio/service.py', 'class StudioService: pass\n');
  write('plugins/hermes-model-studio/dashboard/plugin_api.py', 'router = object()\n');
  write('plugins/hermes-model-studio/dashboard/manifest.json', '{"name":"model-studio","api":"plugin_api.py"}');
  write('plugins/hermes-model-studio/dist/core.mjs', 'process.stdout.write(JSON.stringify({ok:true}));');
  write('plugins/hermes-model-studio/dist/contract.json', '{}');
  write('plugins/hermes-model-studio/desktop/plugin.js', 'export default {id:"model-studio",register(){}}');
  write('plugins/hermes-model-studio/generate_worker.py', 'print("worker fixture")');
  write('plugins/hermes-model-studio/skills/opencode-local/SKILL.md', 'Native skill');
  write('integrations/hermes/sync-opencode-providers-to-hermes.py', 'print("fixture")');
  write('integrations/hermes/import-studio.py', 'print("fixture")');
  write('integrations/hermes/sync-providers-auto.ps1', 'Write-Output fixture');
  write('integrations/hermes/sync-providers-hidden.vbs', 'fixture');
  write('integrations/hermes/README.md', 'public integration guide');
  write('integrations/hermes/skills/opencode-local/SKILL.md', 'Source skill');
  write('integrations/hermes/private.report.json', 'PRIVATE');
  write('plugins/hermes-tab/package.json', '{"name":"hermes-tab","version":"0.2.0"}');
  write('plugins/hermes-tab/gui-experimental.cjs', 'module.exports={default:{}}');
  write('plugins/hermes-tab/README.md', 'public embed guide');
  write('plugins/hermes-model-studio/.env', 'PRIVATE');
  write('plugins/hermes-model-studio/state.json', 'PRIVATE');
  write('plugins/hermes-model-studio/studio/__pycache__/secret.py', 'PRIVATE');
  for (const name of ['THIRD_PARTY_NOTICES.md', 'docs/INSTALL_HERMES.md', 'docs/HERMES_PORT.md', 'docs/HERMES_VERIFICATION.md', 'LICENSES/fixture.txt']) write(name, 'Public documentation');
  return { root, write, output: path.join(root, 'release') };
}

test('native release includes executable host and UI artifacts, hashes, notices and no private state', t => {
  assert.equal(typeof release.packageHermesRelease, 'function', 'native release packager is missing');
  const f = fixture(t);
  const archive = release.packageHermesRelease(f.root, f.output, 'b'.repeat(40));
  assert.equal(path.basename(archive), 'hermes-model-studio-v1.1.0.tar.gz');
  const entries = execFileSync('tar', ['-tzf', path.basename(archive)], { cwd: f.output, encoding: 'utf8' });
  assert.match(entries, /model-studio\/desktop\/plugin\.js/);
  assert.match(entries, /model-studio\/studio\/service\.py/);
  assert.match(entries, /model-studio\/dashboard\/manifest\.json/);
  assert.match(entries, /model-studio\/generate_worker\.py/);
  assert.match(entries, /model-studio\/skills\/opencode-local\/SKILL\.md/);
  assert.match(entries, /model-studio\/integrations\/hermes\/sync-opencode-providers-to-hermes\.py/);
  assert.match(entries, /model-studio\/integrations\/hermes\/hermes-tab\/gui-experimental\.cjs/);
  assert.doesNotMatch(entries, /\.env|state\.json|__pycache__|node_modules|private\.report/);
  const unpacked = path.join(f.root, 'unpacked');
  fs.mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', path.basename(archive), '-C', '../unpacked'], { cwd: f.output });
  const extracted = path.join(unpacked, 'model-studio');
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'release.json')));
  assert.equal(manifest.version, '1.1.0');
  for (const [name, expected] of Object.entries(manifest.files)) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(extracted, name))).digest('hex'), expected);
  assert.equal(JSON.parse(execFileSync(process.execPath, ['dist/core.mjs'], { cwd: extracted, encoding: 'utf8' })).ok, true);
  assert.throws(() => release.packageHermesRelease(f.root, f.output, 'b'.repeat(40)), /already exists/);
});

test('native packaging refuses missing artifacts and mismatched versions before writing output', t => {
  assert.equal(typeof release.packageHermesRelease, 'function');
  const f = fixture(t);
  f.write('plugins/hermes-model-studio/plugin.yaml', 'name: model-studio\nversion: 1.0.0\n');
  assert.throws(() => release.packageHermesRelease(f.root, f.output, 'b'.repeat(40)), /version/i);
  assert.equal(fs.existsSync(f.output), false);
  f.write('plugins/hermes-model-studio/plugin.yaml', 'name: model-studio\nversion: 1.1.0\n');
  fs.unlinkSync(path.join(f.root, 'plugins/hermes-model-studio/dist/core.mjs'));
  assert.throws(() => release.packageHermesRelease(f.root, f.output, 'b'.repeat(40)), /core\.mjs/);
  assert.equal(fs.existsSync(f.output), false);
});

test('real extracted native package runs its standalone core and worker without installing dependencies', t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-built-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const archive = release.packageHermesRelease(root, temporary, '0'.repeat(40));
  execFileSync('tar', ['-xzf', path.basename(archive)], { cwd: temporary });
  const extracted = path.join(temporary, 'model-studio');
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'release.json')));
  for (const [file, expected] of Object.entries(manifest.files)) {
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(extracted, file))).digest('hex'), expected, file);
  }
  const result = JSON.parse(execFileSync(process.execPath, ['dist/core.mjs'], { cwd: extracted,
    input: JSON.stringify({ method: 'settingsGet', input: {}, state: { 'studio:settings:v1': { autoVerifyFree: true } } }), encoding: 'utf8' }));
  assert.equal('autoVerifyFree' in result.result, false);
  assert.equal(result.result.universalReasoningEfforts, true);
  const worker = JSON.parse(execFileSync('python', ['-B', 'generate_worker.py'], { cwd: extracted, input: '{}', encoding: 'utf8' }));
  assert.equal(worker.ok, false, 'Malformed jobs must fail before touching a provider');
  const imported = execFileSync('python', ['-B', '-c', 'from studio.service import StudioService; print("native import ready")'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(imported.trim(), 'native import ready');
  assert.ok(fs.statSync(path.join(extracted, 'desktop/plugin.js')).size > 1000);
});
