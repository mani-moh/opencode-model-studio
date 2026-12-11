import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [solid()],
  resolve: { alias: { "@opencode/plugin/rpc": fileURLToPath(new URL("./src/hermes/rpc.ts", import.meta.url)) } },
  build: {
    target: "esnext",
    minify: false,
    emptyOutDir: false,
    outDir: "../hermes-model-studio/desktop",
    lib: { entry: "src/hermes/plugin.ts", formats: ["es"], fileName: () => "plugin.js" },
    rollupOptions: { external: ["react", "react/jsx-runtime", "@hermes/plugin-sdk"] },
  },
});
