// Bundles the tests with esbuild (already used for the extension) and runs them
// with Node's built-in test runner. No extra dependencies.
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "ink-vscode-test-"));
const common = {
  bundle: true,
  platform: "node",
  target: "node18",
  format: "cjs",
  logLevel: "warning",
  logOverride: { "import-is-undefined": "silent" },
  absWorkingDir: root,
};

try {
  const tests = fs
    .readdirSync(__dirname)
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join(__dirname, name));

  esbuild.buildSync({
    ...common,
    entryPoints: tests,
    outdir,
    alias: { vscode: path.join(__dirname, "support", "vscodeStub.ts") },
  });
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(root, "src", "server.ts")],
    outfile: path.join(outdir, "server.js"),
  });

  const bundles = tests.map((file) =>
    path.join(outdir, path.basename(file, ".ts") + ".js")
  );
  const result = spawnSync(process.execPath, ["--test", ...bundles], {
    stdio: "inherit",
    env: { ...process.env, INK_SERVER: path.join(outdir, "server.js") },
  });
  process.exitCode = result.status === null ? 1 : result.status;
} finally {
  fs.rmSync(outdir, { recursive: true, force: true });
}
