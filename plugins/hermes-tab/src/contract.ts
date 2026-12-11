import { Schema } from "effect";
import { Ipc } from "@opencode/plugin/gui";

/** Per-window native view; the remote page receives no OpenCode bridge. */
export const HermesEmbed = Ipc.define({
  // OpenCode caches method sets across GUI reloads; the legacy embed token had only state.
  id: "hermes-tab.controls",
  state: Schema.Struct({ embedId: Schema.NullOr(Schema.String) }),
  methods: { show: {}, reload: {} },
});
