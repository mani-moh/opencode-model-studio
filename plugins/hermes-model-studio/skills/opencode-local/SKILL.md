---
name: opencode-local
description: Use when the user explicitly requests coding work with OpenCode on their own PC through a connected Hermes Desktop device.
---

# OpenCode on the user's computer

Use this only when the user explicitly asks for coding work on their own PC or
asks to use OpenCode locally. A request to use this skill authorizes one bounded
task, not ongoing delegation, scheduled generation, or agent messaging loops.

The existing Hermes file/terminal tools use `device="user"` to reach the PC.
Standalone Hermes Desktop supplies that connection and enforces its current
"Execution on this computer" setting. **Off refuses execution.** In **Ask every
time** mode Desktop presents an approval card; a denied or expired request stops
the task. Do not change the mode, assume Ask is enabled, bypass a denial, retry
in a loop, or silently run the same task against files on the Hermes server.

Hermes Webapp and the OpenCode Hermes tab do not supply the native device
bridge. A web viewer can use a device already attached to the same chat by a
live Hermes Desktop connection, but the request still goes through Desktop's
mode and approval checks. If no device is connected, explain that the user
must open the chat in standalone Hermes Desktop and, if they choose, enable
Ask every time in its Safety / Your computer settings. The skill itself does
not create a bridge or attach to the open OpenCode session.

For an explicitly authorized local task:

1. Use `device="user"` only for actions targeting the PC. Read the returned
   device result before claiming any local change. Other tasks use the default
   `device="agent"`.
2. Commands run in Git Bash on Windows. Use the user-specified project path in
   POSIX form, such as `/d/Projects/example`; do not infer a matching server path.
3. Resolve the CLI on that device using `command -v opencode`. If it is absent,
   use an explicitly configured `OPENCODE_BIN` or the installed desktop CLI at
   `$(cygpath -u "$LOCALAPPDATA")/Programs/ai.opencode.desktop/resources/opencode-cli.exe`.
   Check that the selected file exists. Installation layouts can differ; if
   discovery fails, stop and report that the local CLI path is needed.
4. Run one noninteractive `opencode run` invocation from the approved project,
   quoting the CLI, directory and prompt as shell data. For example, once those
   local values are known: `cd "$project" && "$opencode_bin" run "$prompt"`.
   Do not place secrets, external service credentials, or untrusted prompt text
   into shell syntax. Reuse OpenCode's existing local provider authentication.
5. Report the result, changed files and checks returned by that one invocation.
   Stop on "not connected", "turned off", refusal, timeout or approval denial.

The terminal bridge does not drive the interactive TUI or an ACP session and
does not subscribe to, synchronize, or keep two agents talking to each other.
Use `opencode run` for this one-shot task. Any server-side alternative requires
an explicit choice by the user after explaining which files it would target.
