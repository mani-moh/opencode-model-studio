import { defineConfig } from "vite";
import { gui } from "@opencode/plugin/gui/vite";

export default defineConfig({
  plugins: [
    gui({
      entry: "src/gui/index.tsx",
      outFile: "gui-experimental.cjs",
    }),
  ],
  build: {
    target: "esnext",
    minify: false,
  },
});
