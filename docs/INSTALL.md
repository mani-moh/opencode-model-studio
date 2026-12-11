# Install and update Model Studio

The first numbered release is **v1.0.0**. Later compatible fixes use 1.0.1, 1.0.2 and so on; features use the next minor version. A release tag identifies its source, and the downloadable archive contains `release.json` with that revision and file hashes.

## Downloaded release

Download the release archive and `SHA256SUMS` from [GitHub Releases](https://github.com/mani-moh/opencode-model-studio/releases). Check the archive's SHA-256 against `SHA256SUMS`, then extract it into a permanent folder. Windows includes the `tar` command:

```powershell
tar -xzf opencode-model-studio-v1.0.0.tar.gz
Get-FileHash opencode-model-studio-v1.0.0.tar.gz -Algorithm SHA256
```

The extracted `opencode-model-studio` folder is the plugin directory. Add its absolute path to the existing `plugins` array in global `~/.config/opencode/opencode.json(c)`. Preserve all other entries and settings. The package includes the built server and GUI; no local build is required.

```jsonc
{
  "plugins": ["C:/Plugins/opencode-model-studio"]
}
```

The tested host contract is OpenCode 2.5.1. The host supplies the GUI dependencies. Do not install this package as a separate web application.

## Existing installation

Keep the same plugin directory and plugin ID (`local-model-info`) to retain provider setup, settings, endpoint preferences and verification history. Back up the current plugin files before replacing the build. Provider configuration and credentials do not belong in the release directory or archive.

For a source checkout already loaded by OpenCode, compile in an unwatched checkout, then use the existing `plugins/local-model-info/scripts/install-build.ps1` to copy the build. It writes the server bundle last. The overall replacement is not atomic and can interrupt active plugin work. Copy the matching package manifest and `release.json` as well; compare installed file hashes and check for load failures. Restore the backup if installation fails.

## Build and verify a release from source

```powershell
npm ci --prefix plugins/local-model-info
npm run build --prefix plugins/local-model-info
npm run typecheck --prefix plugins/local-model-info
node --test tests/*.test.mjs tests/*.test.cjs
node scripts/package-release.mjs
```

Run packaging only from the clean, reviewed release commit after building that source. It creates `dist/releases/opencode-model-studio-v<version>.tar.gz` and `SHA256SUMS`. The archive uses an explicit file list and excludes configuration, credentials, dependencies, backups and captured model responses. Third-party notices are included; public source availability does not grant a blanket license over the project's original code.
