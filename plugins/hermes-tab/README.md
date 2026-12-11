# Hermes tab

This is the existing OpenCode Desktop `hermes-tab` integration, ported from the
original workspace. It opens the Hermes Webapp, whose native Model Studio loads
through Hermes' own plugin system. It does not embed the OpenCode Studio UI.

Preserved behavior: the session panel launcher, Open Hermes command, draggable
panel, Refresh Hermes button, per-window native view, `persist:hermes-tab`
partition, OAuth popup navigation in the same view, and local DNS CONNECT relay.
Refreshing returns to the Hermes Webapp entry URL without clearing its login.
If its native view was destroyed, Refresh recreates it in the same persistent
partition; a closed or unavailable window reports an error instead of succeeding
without loading a page.
The controls use a fresh IPC token because OpenCode 2.5.1 caches a token's method
set across GUI reloads; an earlier state-only `hermes-tab.embed` client could
otherwise keep hiding Show and Refresh even after their implementation loaded.

The relay listens on an ephemeral `127.0.0.1` port and accepts HTTPS CONNECT on
port 443. It uses system/TUN DNS first, then the original public DNS fallback.
Synthetic TUN addresses remain supported. Direct loopback/private-network targets,
non-CONNECT requests and invalid authorities are refused. Chromium retains TLS
verification; the relay forwards opaque TCP bytes. It does not decrypt traffic,
disable certificate checks, send provider credentials, or expose a local tool
execution bridge. Socket counts, DNS work, connection setup and idle time are
bounded. The relay/proxy is shared by the persistent partition and disposed on
plugin unload; each window releases its view and listeners when it closes.

Recurring bounds logging and screenshot probes were removed. Failures log fixed
messages and numeric error codes without URLs, page titles or OAuth query data.

The build needs the existing `@opencode/plugin` 2.5.1, Solid, Vite and TypeScript
from `../local-model-info/node_modules`; no second dependency installation is
needed. The parent build can import Vite and the GUI build helper from that
directory, use `root: plugins/hermes-tab`, `configFile: false`, and
`gui({entry: <absolute src/gui.tsx>, outFile: "gui-experimental.cjs"})`.
The GUI helper supplies Electron and Node as runtime externals. The manifest's
Electron dev dependency supplies types only when doing a full TypeScript check;
verification can point to the already installed original Electron type file.
Ship `package.json` and the generated single-file `gui-experimental.cjs`.

The view is a Hermes web surface. Its native Studio actions target the selected
Hermes connection and chat. Local execution still requires a live standalone
Hermes Desktop device connection and its Off/Ask policy; merely opening this
panel does not add that capability.
