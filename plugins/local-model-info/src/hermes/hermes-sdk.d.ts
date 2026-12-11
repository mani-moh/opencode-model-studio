// The installed Hermes renderer supplies these modules; they are external in the native bundle.
declare module "react" {
  export function createElement(type: string | ((props: any) => any), props?: any, ...children: any[]): any;
  export function useRef<T>(initial: T): { current: T };
  export function useEffect(effect: () => void | (() => void), dependencies: readonly unknown[]): void;
}

declare module "@hermes/plugin-sdk" {
  export interface ReadableAtom<T> {
    get(): T;
    listen(listener: (value: T) => void): () => void;
  }
  export interface PluginProfileRoute {
    connectionId: string;
    mode: "local" | "remote";
    primary?: true;
    profile: string;
    targetProfile: string;
  }
  export interface GatewayEvent {
    type: string;
    session_id?: string;
    connectionId?: string;
    connection_id?: string;
    profile?: string;
    data?: Record<string, any>;
    payload?: Record<string, any>;
    [key: string]: unknown;
  }
  export interface PluginContribution {
    id: string;
    area: string;
    title?: string;
    order?: number;
    render?: () => any;
    data?: any;
  }
  export interface PluginContext {
    readonly source: string;
    register(contribution: PluginContribution): () => void;
    registerSettingsPage(page: { id: string; title: string; icon?: string; render: () => any }): () => void;
    onDispose(cleanup: () => void): void;
    onEvent(type: string, listener: (event: GatewayEvent) => void): () => void;
    rest<T>(path: string, options?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T>;
    setInterval(fn: () => void, ms: number): () => void;
    storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void; remove(key: string): void };
    os: { writeClipboard(text: string): Promise<boolean> };
  }
  export interface HermesPlugin {
    id: string;
    name?: string;
    description?: string;
    register(ctx: PluginContext): void;
  }
  export interface GuardedModelSwitchResult {
    ok?: boolean;
    message?: string;
    confirm_required?: boolean;
    confirm_message?: string;
    deferred?: boolean;
    model?: string;
    provider?: string;
    value?: string;
  }
  export interface HermesHost {
    state: {
      activeSessionId: ReadableAtom<string | null>;
      focusedSessionId: ReadableAtom<string | null>;
      focusedStoredSessionId: ReadableAtom<string | null>;
      focusedSessionOwner: ReadableAtom<{ connectionId: string; profile: string } | null>;
      connectionId: ReadableAtom<string | null>;
      profile: ReadableAtom<string>;
      cwd: ReadableAtom<string>;
      gateway: ReadableAtom<string>;
      model: ReadableAtom<string>;
    };
    profileRoutes(): Promise<PluginProfileRoute[]>;
    requestProfile<T>(route: PluginProfileRoute, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
    request<T>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
    notify(input: { kind: "info" | "success" | "error" | "warning"; message: string }): void;
    navigate(path: string): void;
    openWorkspace(id: string, options: { title: string; render: () => any; surface?: "tool-panel" | "workspace"; width?: string; onClose?: () => void }): () => void;
  }
  export const host: HermesHost;
  export const TITLEBAR_AREAS: { right: string };
  export const COMPOSER_AREAS: { top: string; middleware: string };
  export const PALETTE_AREA: string;
  export const KEYBINDS_AREA: string;
  export const MODEL_MENU_ROW_AREA: string;
  export function useComposerSession(): { sessionId: string | null; storedSessionId: string | null };
  export function pluginSettingsHref(plugin: string, page?: string): string;
  export function writeClipboardText(text: string): Promise<void>;
  export function surfaceModelSwitchConfirm<T extends GuardedModelSwitchResult>(options: {
    confirmMessage?: string;
    failureMessage: string;
    model?: string;
    isStale?: () => boolean;
    requestConfirmed: () => Promise<T>;
    finish?: (result: T | undefined) => void;
  }): Promise<boolean>;
}
