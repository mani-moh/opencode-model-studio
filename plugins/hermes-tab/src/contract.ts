import { Schema } from "effect";
import { Ipc } from "@opencode/plugin/gui";

/** Per-window native view; the remote page receives no OpenCode bridge. */
export const HermesEmbed = Ipc.define({
  id: "hermes-tab.embed",
  state: Schema.Struct({ embedId: Schema.NullOr(Schema.String) }),
  methods: { show: {}, reload: {} },
});
