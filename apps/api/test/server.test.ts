import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";

async function reservePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, port: address.port };
}

function runServer(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      DATABASE_URL: "postgresql://unused:credential-secret@127.0.0.1/unused",
      HOST: "127.0.0.1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const exited = once(child, "exit");
  return {
    child,
    exited,
    records: () =>
      stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    stderr: () => stderr,
  };
}

test("server startup and SIGTERM shutdown produce structured lifecycle logs", {
  timeout: 10000,
}, async (t) => {
  const { server, port } = await reservePort();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const run = runServer({ PORT: String(port) });
  t.after(async () => {
    run.child.kill("SIGKILL");
    await run.exited;
  });
  await new Promise<void>((resolve, reject) => {
    run.child.stdout.on("data", () => {
      if (run.records().some((entry) => entry.event === "server.started"))
        resolve();
    });
    run.exited.then(() =>
      reject(new Error(`Server exited before startup: ${run.stderr()}`)),
    );
  });
  run.child.kill("SIGTERM");
  const [code] = await run.exited;
  assert.equal(code, 0, run.stderr());
  const logs = run.records().filter((entry) => entry.event);
  assert.deepEqual(
    logs.map((entry) => entry.event),
    ["server.started", "server.stopping", "server.stopped"],
  );
  assert.equal(logs[0].port, port);
  assert.equal(logs[1].signal, "SIGTERM");
  assert.ok(logs.every((entry) => entry.level === 30));
  assert.ok(!JSON.stringify(logs).includes("credential-secret"));
});

test("configuration failures are logged and exit unsuccessfully without exposing credentials", {
  timeout: 10000,
}, async () => {
  const run = runServer({ DATABASE_URL: "bad-secret", PORT: "invalid" });
  const [code] = await run.exited;
  assert.equal(code, 1);
  const errors = run.records().filter((entry) => entry.err);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].event, "server.startup_failed");
  assert.equal(errors[0].level, 50);
  assert.match(errors[0].err.stack, /config.ts/);
  assert.ok(!JSON.stringify(run.records()).includes("bad-secret"));
});

test("listen failures are logged and close application resources", {
  timeout: 10000,
}, async (t) => {
  const { server, port } = await reservePort();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const run = runServer({ PORT: String(port) });
  const [code] = await run.exited;
  assert.equal(code, 1, run.stderr());
  const logs = run.records();
  assert.equal(
    logs.filter((entry) => entry.event === "server.startup_failed").length,
    1,
  );
  assert.ok(logs.some((entry) => entry.event === "server.stopped"));
  assert.ok(!JSON.stringify(logs).includes("credential-secret"));
});
