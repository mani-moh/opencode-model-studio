import { For, Show, type JSX } from "solid-js";

type Content = { children?: JSX.Element; title?: string; description?: string; footer?: JSX.Element; actions?: JSX.Element; id?: string };

export const hermesWidgets = {
  SettingsLayout: (props: Content) => <section class="ms-root" style={{ padding: "20px", overflow: "auto", height: "100%" }}>
    <header><h1>{props.title}</h1><p>{props.description}</p>{props.actions}</header>{props.children}
  </section>,
  SettingsSection: (props: Content) => <section style={{ "margin-top": "24px" }}>
    <h2 style={{ "font-size": "15px" }}>{props.title}</h2>{props.children}<Show when={props.footer}><footer>{props.footer}</footer></Show>
  </section>,
  SettingsRow: (props: Content) => <div id={props.id} style={{ display: "flex", "flex-wrap": "wrap", gap: "16px", "align-items": "center", "justify-content": "space-between", padding: "12px 0", "border-bottom": "1px solid var(--ms-border)" }}>
    <div><strong>{props.title}</strong><div style={{ color: "var(--ms-muted)", "max-width": "620px" }}>{props.description}</div></div>{props.children}
  </div>,
  Button: (props: { children?: JSX.Element; variant?: string; disabled?: boolean; busy?: boolean; onClick?: () => void }) =>
    <button type="button" class={`ms-btn${props.variant === "contrast" ? " ms-btn-primary" : props.variant === "danger" ? " ms-btn-danger" : ""}`}
      disabled={props.disabled || props.busy} aria-busy={props.busy} onClick={() => props.onClick?.()}>{props.children}</button>,
  Switch: (props: { label: string; checked?: boolean; hideLabel?: boolean; onChange: (checked: boolean) => void }) =>
    <label style={{ display: "flex", gap: "8px", "align-items": "center" }}><input type="checkbox" role="switch" aria-label={props.label}
      checked={props.checked} onChange={event => props.onChange(event.currentTarget.checked)} /><Show when={!props.hideLabel}>{props.label}</Show></label>,
  Select: <T extends string>(props: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) =>
    <select class="ms-select" aria-label={props.label} value={props.value} onChange={event => props.onChange(event.currentTarget.value as T)}>
      <For each={props.options}>{option => <option value={option.value}>{option.label.replace("Global (~/.config/opencode)", "Global (Hermes profile)").replace("Project (opencode.jsonc)", "Project (workspace overlay)")}</option>}</For>
    </select>,
  TextInput: (props: { label: string; type?: string; placeholder?: string; value?: string; onInput: (value: string) => void; onSubmit?: () => void }) =>
    <input class="ms-input" aria-label={props.label} type={props.type ?? "text"} value={props.value} placeholder={props.placeholder} autocomplete={props.type === "password" ? "off" : undefined}
      onInput={event => props.onInput(event.currentTarget.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); props.onSubmit?.(); }
      }} />,
};
