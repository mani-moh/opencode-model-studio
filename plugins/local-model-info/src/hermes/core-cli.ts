import { runStudioCore } from "./core.js";

try {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 64 * 1024 * 1024) throw new Error("Request too large");
    chunks.push(chunk);
  }
  const output = await runStudioCore(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  process.stdout.write(JSON.stringify(output));
} catch (error) {
  const code = (error as { code?: string }).code;
  process.stdout.write(JSON.stringify({ error: { code: code === "invalid_input" ? code : "operation_failed", message: "Model Studio could not complete the request." } }));
  process.exitCode = 1;
}
