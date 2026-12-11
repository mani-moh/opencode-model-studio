import * as fs from "node:fs/promises";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { applyEdits, modify, parse, printParseErrorCode } from "./jsonc.js";
import type { ConfigScope } from "../shared/types.js";
import { SafeError } from "./secure.js";

export const CONFIG_NAMES = ["opencode.jsonc", "opencode.json"] as const;
const DEFAULT_CONFIG_NAME = "opencode.jsonc";
const FORMAT = { formattingOptions: { tabSize: 2, insertSpaces: true, eol: "\n" } };
const MAX_ATTEMPTS = 5;
const LOCK_TIMEOUT = 10_000;

export class ConfigError extends SafeError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = "ConfigError";
  }
}

export type ConfigTarget =
  | { readonly scope: "global" }
  | { readonly scope: "project"; readonly directory: string };

export function globalConfigDir(): string {
  return process.env.XDG_CONFIG_HOME
    ? path.join(process.env.XDG_CONFIG_HOME, "opencode")
    : path.join(os.homedir(), ".config", "opencode");
}

function directoryForTarget(target: ConfigTarget): string {
  if (target.scope === "global") return globalConfigDir();
  if (!path.isAbsolute(target.directory)) {
    throw new ConfigError("Location directory must be absolute", "invalid");
  }
  return target.directory;
}

const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, settled);
  try {
    return await next;
  } finally {
    if (locks.get(key) === settled) locks.delete(key);
  }
}

function lockPath(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.lock`);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ConfigError("Cancelled before the config was written", "cancelled");
}

function readOptional(read: () => string): string | undefined {
  try {
    return read().trim() || undefined;
  } catch {
    return undefined;
  }
}

const BOOT_ID = readOptional(() => readFileSync("/proc/sys/kernel/random/boot_id", "utf8"));
const PID_NS = readOptional(() => readlinkSync("/proc/self/ns/pid"));

function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

function ownerIsDead(owner: { pid?: unknown; token?: unknown; host?: unknown; boot?: unknown; pidns?: unknown; start?: unknown }): boolean {
  if (typeof owner.pid !== "number" || typeof owner.token !== "string") return false;
  if (owner.host !== os.hostname()) return false;
  if (typeof owner.boot === "string" && BOOT_ID !== undefined && owner.boot !== BOOT_ID) return true;
  if (owner.pidns !== PID_NS) return false;
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    return (error as { code?: string }).code === "ESRCH";
  }
  const start = processStart(owner.pid);
  return typeof owner.start === "string" && start !== undefined && start !== owner.start;
}

async function createLock(lock: string, content: string): Promise<boolean> {
  const staged = `${lock}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.mkdir(path.dirname(lock), { recursive: true });
  await fs.writeFile(staged, content, { mode: 0o600, flag: "wx" });
  try {
    await fs.link(staged, lock);
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "EEXIST") return false;
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS" && code !== "EOPNOTSUPP") throw error;
    try {
      await fs.writeFile(lock, content, { mode: 0o600, flag: "wx" });
      return true;
    } catch (inner) {
      if ((inner as { code?: string }).code === "EEXIST") return false;
      throw inner;
    }
  } finally {
    await fs.unlink(staged).catch(() => undefined);
  }
}

async function breakDeadLock(lock: string, observed: string): Promise<boolean> {
  const marker = `${lock}.break`;
  try {
    await (await fs.open(marker, "wx", 0o600)).close();
  } catch (error) {
    if ((error as { code?: string }).code === "EEXIST") return false;
    throw error;
  }
  try {
    if ((await fs.readFile(lock, "utf8").catch(() => undefined)) === observed) {
      await fs.unlink(lock).catch(() => undefined);
    }
  } finally {
    await fs.unlink(marker).catch(() => undefined);
  }
  return true;
}

async function withFileLock<T>(
  file: string,
  signal: AbortSignal | undefined,
  timeout: number,
  run: (held: { verify: () => Promise<void> }) => Promise<T>,
): Promise<T> {
  const lock = lockPath(file);
  const token = `${process.pid}:${randomBytes(8).toString("hex")}`;
  const start = processStart(process.pid);
  const content = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    ...(BOOT_ID ? { boot: BOOT_ID } : {}),
    ...(PID_NS ? { pidns: PID_NS } : {}),
    ...(start ? { start } : {}),
    token,
    time: Date.now(),
  });
  const deadline = Date.now() + timeout;
  for (;;) {
    throwIfAborted(signal);
    if (await createLock(lock, content)) break;
    const observed = await fs.readFile(lock, "utf8").catch(() => undefined);
    let owner: Record<string, unknown> | undefined;
    try {
      owner = observed === undefined ? undefined : (JSON.parse(observed) as Record<string, unknown>);
    } catch {
      owner = undefined;
    }
    const dead = observed !== undefined && owner !== undefined && ownerIsDead(owner);
    if (dead && (await breakDeadLock(lock, observed))) continue;
    if (Date.now() > deadline) {
      throw new ConfigError(
        dead
          ? `Config ${file} is locked by a writer that is no longer running (${lock}); try again.`
          : `Config ${file} is locked by another writer (${lock}); try again.`,
        "busy",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 30)));
  }
  const ours = (current: string | undefined) => {
    try {
      return current !== undefined && (JSON.parse(current) as { token?: string }).token === token;
    } catch {
      return false;
    }
  };
  const verify = async () => {
    if (!ours(await fs.readFile(lock, "utf8").catch(() => undefined))) {
      throw new ConfigError(`Lost the lock on ${file} to another writer; nothing was written.`, "busy");
    }
  };
  try {
    return await run({ verify });
  } finally {
    if (ours(await fs.readFile(lock, "utf8").catch(() => undefined))) {
      await fs.unlink(lock).catch(() => undefined);
    }
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

export async function resolveConfigPath(target: ConfigTarget): Promise<{ readonly path: string; readonly exists: boolean }> {
  const dir = directoryForTarget(target);
  for (const name of CONFIG_NAMES) {
    const candidate = path.join(dir, name);
    if (await fileExists(candidate)) return { path: candidate, exists: true };
  }
  return { path: path.join(dir, DEFAULT_CONFIG_NAME), exists: false };
}

async function canonicalTarget(target: ConfigTarget) {
  const resolved = await resolveConfigPath(target);
  const dir = directoryForTarget(target);
  try {
    if (resolved.exists) return { ...resolved, canonical: await fs.realpath(resolved.path) };
    await fs.mkdir(dir, { recursive: true });
    return { ...resolved, canonical: path.join(await fs.realpath(dir), path.basename(resolved.path)) };
  } catch {
    throw new ConfigError(`Config directory ${dir} is not accessible`, "invalid");
  }
}

export function parseConfig(text: string, file: string): Record<string, unknown> {
  const errors: Array<{ error: number; offset: number }> = [];
  const value = parse(text, errors as never, { allowTrailingComma: true, disallowComments: false }) as unknown;
  if (errors.length > 0) {
    const first = errors[0];
    throw new ConfigError(
      `Refusing to modify malformed config ${file}: ${printParseErrorCode(first.error)} at offset ${first.offset}`,
      "malformed",
    );
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`Refusing to modify ${file}: root must be a JSON object`, "malformed");
  }
  return value as Record<string, unknown>;
}

export async function readConfigInfo(target: ConfigTarget): Promise<{
  readonly path: string | null;
  readonly providers: Record<string, Record<string, unknown>>;
  readonly defaultModel: string | null;
}> {
  const resolved = await resolveConfigPath(target);
  if (!resolved.exists) return { path: null, providers: {}, defaultModel: null };
  const config = parseConfig(await fs.readFile(resolved.path, "utf8"), resolved.path);
  const providers =
    typeof config.providers === "object" && config.providers !== null && !Array.isArray(config.providers)
      ? (config.providers as Record<string, Record<string, unknown>>)
      : {};
  const defaultModel = typeof config.model === "string" ? config.model : null;
  return { path: resolved.path, providers, defaultModel };
}

export async function readProviders(target: ConfigTarget): Promise<Record<string, Record<string, unknown>>> {
  return (await readConfigInfo(target)).providers;
}

class Conflict extends Error {}

async function renameWithRetry(src: string, dst: string): Promise<void> {
  for (let i = 0; i < 4; i++) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if ((code === "EPERM" || code === "EBUSY") && i < 3) {
        await new Promise((resolve) => setTimeout(resolve, 25 * (i + 1)));
        continue;
      }
      throw error;
    }
  }
}

async function atomicWrite(
  file: string,
  text: string,
  expected: string | undefined,
  signal: AbortSignal | undefined,
  beforeReplace: (() => Promise<void>) | undefined,
  precommit: () => Promise<void>,
): Promise<void> {
  const stat = await fs.stat(file).catch(() => undefined);
  const mode = stat ? stat.mode & 0o777 : 0o644;
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let created = false;
  try {
    const handle = await fs.open(temp, "wx", mode);
    created = true;
    try {
      await handle.writeFile(text, "utf8");
      if (stat) await handle.chown(stat.uid, stat.gid).catch(() => undefined);
      await handle.chmod(mode).catch(() => undefined);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await beforeReplace?.();
    throwIfAborted(signal);
    await precommit();
    if (expected === undefined) {
      try {
        await fs.link(temp, file);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "EEXIST") throw new Conflict();
        if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS" && code !== "EOPNOTSUPP") throw error;
        if (await fs.lstat(file).then(() => true, () => false)) throw new Conflict();
        await renameWithRetry(temp, file);
        created = false;
      }
      return;
    }
    const current = await fs.readFile(file, "utf8").catch(() => undefined);
    if (current !== expected) throw new Conflict();
    throwIfAborted(signal);
    // Keep one rolling backup instead of accumulating .bak-pre-* clutter.
    if (existsSync(file)) {
      await fs.copyFile(file, `${file}.bak-studio`).catch(() => undefined);
    }
    await renameWithRetry(temp, file);
    created = false;
  } finally {
    if (created) await fs.unlink(temp).catch(() => undefined);
  }
}

function editUpsert(
  text: string,
  file: string,
  providerID: string,
  provider: { readonly name?: string; readonly package: string; readonly baseURL: string },
  overwrite: boolean,
  expect?: { readonly entry: unknown },
): { readonly text: string; readonly replaced: boolean } {
  const config = parseConfig(text, file);
  const providers = config.providers;
  if (providers !== undefined && (typeof providers !== "object" || providers === null || Array.isArray(providers))) {
    throw new ConfigError(`Refusing to modify ${file}: "providers" must be an object`, "malformed");
  }
  const existing = (providers as Record<string, unknown> | undefined)?.[providerID];
  if (existing !== undefined && !overwrite) {
    throw new ConfigError(`Provider '${providerID}' already exists in ${file}`, "duplicate");
  }
  if (expect && JSON.stringify(existing) !== JSON.stringify(expect.entry)) {
    throw new ConfigError(
      `Provider '${providerID}' was ${existing === undefined ? "removed from" : expect.entry === undefined ? "created in" : "changed in"} ${file} while it was being checked; nothing was written`,
      "changed",
    );
  }
  let next = text;
  const apply = (jsonPath: (string | number)[], value: unknown) => {
    next = applyEdits(next, modify(next, jsonPath, value, FORMAT));
  };
  if (existing === undefined) {
    apply(["providers", providerID], {
      ...(provider.name ? { name: provider.name } : {}),
      package: provider.package,
      settings: { baseURL: provider.baseURL },
    });
  } else {
    if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
      throw new ConfigError(`Refusing to modify ${file}: providers.${providerID} must be an object`, "malformed");
    }
    const current = existing as Record<string, unknown>;
    if (provider.name) apply(["providers", providerID, "name"], provider.name);
    if (typeof current.package !== "string") apply(["providers", providerID, "package"], provider.package);
    const settings = current.settings;
    if (settings !== undefined && (typeof settings !== "object" || settings === null || Array.isArray(settings))) {
      throw new ConfigError(`Refusing to modify ${file}: providers.${providerID}.settings must be an object`, "malformed");
    }
    apply(["providers", providerID, "settings", "baseURL"], provider.baseURL);
  }
  parseConfig(next, file);
  return { text: next.endsWith("\n") ? next : `${next}\n`, replaced: existing !== undefined };
}

function editRemove(
  text: string,
  file: string,
  providerID: string,
): { readonly text: string; readonly cleanedDiscover: boolean } {
  const root = parseConfig(text, file);
  const providers = root.providers as Record<string, unknown> | undefined;
  if (!providers || typeof providers !== "object" || Array.isArray(providers) || !(providerID in providers)) {
    throw new ConfigError(`Provider '${providerID}' is not in ${file}.`, "not_found");
  }
  if (typeof root.model === "string" && root.model.startsWith(`${providerID}/`)) {
    throw new ConfigError(
      `'${providerID}' is the default model provider (${root.model}). Change the default model first, then remove it.`,
      "default_model",
    );
  }
  let next = applyEdits(text, modify(text, ["providers", providerID], undefined, FORMAT));
  let parsed = parseConfig(next, file);
  if (parsed.providers && typeof parsed.providers === "object" && Object.keys(parsed.providers).length === 0) {
    next = applyEdits(next, modify(next, ["providers"], undefined, FORMAT));
    parsed = parseConfig(next, file);
  }

  let cleanedDiscover = false;
  if (Array.isArray(parsed.plugins)) {
    for (let idx = 0; idx < parsed.plugins.length; idx++) {
      const item = parsed.plugins[idx] as { package?: unknown; options?: { providers?: Record<string, unknown> } } | undefined;
      if (
        typeof item?.package === "string" &&
        (item.package.includes("local-model-info") || item.package.startsWith("opencode-dynamic-custom-providers-v2")) &&
        item.options?.providers &&
        typeof item.options.providers === "object" &&
        providerID in item.options.providers
      ) {
        next = applyEdits(next, modify(next, ["plugins", idx, "options", "providers", providerID], undefined, FORMAT));
        cleanedDiscover = true;
      }
    }
  }
  parseConfig(next, file);
  return { text: next.endsWith("\n") ? next : `${next}\n`, cleanedDiscover };
}

export async function persistProvider(
  targetSpec: ConfigTarget,
  providerID: string,
  provider: { readonly name?: string; readonly package: string; readonly baseURL: string },
  options: {
    readonly overwrite?: boolean;
    readonly signal?: AbortSignal;
    readonly expect?: { readonly entry: unknown };
    readonly beforeReplace?: () => Promise<void>;
    readonly lockTimeout?: number;
  } = {},
): Promise<{ readonly path: string; readonly created: boolean; readonly replaced: boolean }> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    throwIfAborted(options.signal);
    const target = await canonicalTarget(targetSpec);
    const sameTarget = async () => {
      const again = await canonicalTarget(targetSpec);
      return again.path === target.path && again.canonical === target.canonical && again.exists === target.exists;
    };
    const outcome = await withLock(target.canonical, () =>
      withFileLock(target.canonical, options.signal, options.lockTimeout ?? LOCK_TIMEOUT, async (held) => {
        if (!(await sameTarget())) return undefined;
        const original = target.exists ? await fs.readFile(target.canonical, "utf8") : undefined;
        const next = editUpsert(
          original ?? "{}\n",
          target.path,
          providerID,
          provider,
          options.overwrite === true,
          options.expect,
        );
        const precommit = async () => {
          await held.verify();
          if (!(await sameTarget())) throw new Conflict();
        };
        try {
          await atomicWrite(target.canonical, next.text, original, options.signal, options.beforeReplace, precommit);
        } catch (error) {
          if (error instanceof Conflict) return undefined;
          throw error;
        }
        return { path: target.path, created: !target.exists, replaced: next.replaced };
      }),
    );
    if (outcome) return outcome;
  }
  throw new ConfigError("Config kept changing while saving; nothing was overwritten. Try again.", "conflict");
}

export async function removeProviderFromConfig(
  targetSpec: ConfigTarget,
  providerID: string,
  options: { readonly signal?: AbortSignal; readonly lockTimeout?: number } = {},
): Promise<{ readonly path: string; readonly cleanedDiscover: boolean }> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    throwIfAborted(options.signal);
    const target = await canonicalTarget(targetSpec);
    if (!target.exists) {
      throw new ConfigError(`No config file found at ${target.path}.`, "not_found");
    }
    const sameTarget = async () => {
      const again = await canonicalTarget(targetSpec);
      return again.path === target.path && again.canonical === target.canonical && again.exists === target.exists;
    };
    const outcome = await withLock(target.canonical, () =>
      withFileLock(target.canonical, options.signal, options.lockTimeout ?? LOCK_TIMEOUT, async (held) => {
        if (!(await sameTarget())) return undefined;
        const original = await fs.readFile(target.canonical, "utf8");
        const next = editRemove(original, target.path, providerID);
        const precommit = async () => {
          await held.verify();
          if (!(await sameTarget())) throw new Conflict();
        };
        try {
          await atomicWrite(target.canonical, next.text, original, options.signal, undefined, precommit);
        } catch (error) {
          if (error instanceof Conflict) return undefined;
          throw error;
        }
        return { path: target.path, cleanedDiscover: next.cleanedDiscover };
      }),
    );
    if (outcome) return outcome;
  }
  throw new ConfigError("Config kept changing while removing provider; try again.", "conflict");
}

export function scopeTarget(scope: ConfigScope, directory?: string): ConfigTarget {
  if (scope === "project" && directory) return { scope: "project", directory };
  return { scope: "global" };
}
