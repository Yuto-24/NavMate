import { defineConfig } from "vite";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
export default defineConfig({
  define: { __LOCAL_MANIFEST_SHA256__: '""', __PYODIDE_VERSION__: '"0.27.7"' },
  plugins: [{ name: "historical-repository-dependencies", enforce: "pre", resolveId(source, importer) {
    if ((importer?.includes("/e2e/fixtures/v1.20.1/") || importer?.includes("/e2e/fixtures/v2.2.2/") || importer?.includes("/e2e/fixtures/pre-aip/")) && source.startsWith("./") && source !== "./localProjectRepository") {
      return resolve("src", source + ".ts");
    }
  } }, { name: "schema5-domain-validation", configureServer(server) {
    // Test-only bridge to the candidate's real Python validation/conflict cleanup.
    const validator = spawn(process.env.AUTONAVLOG_REFERENCE_PYTHON ?? "python3",
      ["tests/integration/storage_upgrade_domain.py"], {
        cwd: resolve(".."),
        env: { ...process.env, PYTHONPATH: resolve("../src"), PYTHONDONTWRITEBYTECODE: "1" },
        stdio: ["pipe", "pipe", "ignore"],
      });
    const lines = createInterface({ input: validator.stdout });
    const replies = lines[Symbol.asyncIterator]();
    let failed = false;
    const failValidator = () => {
      if (failed) return;
      failed = true;
      lines.close();
      validator.kill();
    };
    validator.on("error", failValidator);
    validator.stdin.on("error", failValidator);
    server.httpServer?.once("close", () => validator.stdin.end());
    server.middlewares.use("/__schema5_record", async (req, res) => {
      const unavailable = () => { res.statusCode = 503; res.end(); };
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        if (failed) return unavailable();
        // Queue the read with the write so concurrent tabs receive replies in request order.
        validator.stdin.write(Buffer.concat(chunks).toString("base64") + "\n");
        const reply = await replies.next();
        if (failed || reply.done) return unavailable();
        const result = JSON.parse(reply.value);
        if (result === null || Buffer.byteLength(result) + 1 > 4 * 1024 * 1024) {
          res.statusCode = 422; res.end("domain validation failed"); return;
        }
        res.setHeader("Content-Type", "application/json"); res.end(result + "\n");
      } catch { res.destroy(); }
    });
  } }],
  // A dev-server reconnect must not reload a fixture during an in-flight SDK write.
  server: { ws: false, host: "127.0.0.1", port: 5189, strictPort: true },
});
