import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { createProject } from "./support/project";
import { startServer } from "./support/languageServer";

const files = {
  "main.ink": "INCLUDE parts/第1章 intro.ink\nVAR gold = 1\n-> intro\n",
  "parts/第1章 intro.ink":
    "INCLUDE parts/end.ink\n=== intro ===\nHello from intro.\n-> finale\n",
  "parts/end.ink": "=== finale ===\nThe end.\n-> END\n",
};
const intro = "parts/第1章 intro.ink";

async function withServer(
  projectFiles: Record<string, string>,
  settings: Record<string, unknown>,
  body: (
    server: Awaited<ReturnType<typeof startServer>>,
    project: ReturnType<typeof createProject>
  ) => Promise<void>
) {
  const project = createProject(projectFiles);
  const server = await startServer(project.root, settings);
  try {
    await body(server, project);
  } finally {
    await server.stop();
    project.remove();
  }
}

test("a story with nested INCLUDEs compiles and has no errors", () =>
  withServer(files, {}, async (server, project) => {
    const main = project.file("main.ink");
    await server.open(main, files["main.ink"]);
    const result = await server.request("ink/getCompiled", { uri: server.uri(main) });
    assert.equal(result.error, undefined);
    assert.match(result.json, /Hello from intro/);
    assert.match(result.json, /The end/);
    assert.deepEqual(await server.diagnostics(main), []);
  }));

for (const setting of ["main.ink", "./main.ink", "ABSOLUTE"]) {
  test(`ink.mainFile = ${setting}: compiling an included file builds the main file`, () =>
    withServer(files, {}, async (server, project) => {
      const main = project.file("main.ink");
      server.settings.mainFile = setting === "ABSOLUTE" ? main : setting;
      await server.open(project.file(intro), files[intro]);
      const result = await server.request("ink/getCompiled", {
        uri: server.uri(project.file(intro)),
      });
      assert.equal(result.error, undefined);
      assert.match(result.json, /Hello from intro/);
      // The JSON must be written as main.json, not over the included file's name.
      assert.equal(result.sourcePath, main);
      assert.deepEqual(await server.diagnostics(project.file(intro)), []);
    }));
}

test("a missing ink.mainFile is named in the error", () =>
  withServer(files, { mainFile: "nope.ink" }, async (server, project) => {
    const main = project.file("main.ink");
    await server.open(main, files["main.ink"]);
    const result = await server.request("ink/getCompiled", { uri: server.uri(main) });
    assert.equal(result.success, false);
    assert.match(result.error, /ink\.mainFile/);
    assert.ok(result.error.includes(project.file("nope.ink")), result.error);
    const list = await server.diagnostics(main);
    assert.match(list![0].message, /ink\.mainFile/);
  }));

test("a missing INCLUDE is reported on its own line", () =>
  withServer(
    { "main.ink": "Hello\nINCLUDE gone.ink\n-> END\n" },
    {},
    async (server, project) => {
      const main = project.file("main.ink");
      await server.open(main, fs.readFileSync(main, "utf8"));
      const list = await server.diagnostics(main);
      assert.equal(list!.length, 1);
      assert.equal(list![0].range.start.line, 1);
      assert.ok(list![0].message.includes(project.file("gone.ink")), list![0].message);
    }
  ));

test("an error in an included file is shown in that file, on its line", () =>
  withServer(files, { mainFile: "main.ink" }, async (server, project) => {
    const main = project.file("main.ink");
    await server.open(main, files["main.ink"]);
    await server.open(project.file(intro), files[intro]);
    // Not saved: the editor's text must win over the file on disk.
    await server.change(
      project.file(intro),
      "INCLUDE parts/end.ink\n=== intro ===\nHello.\n-> nowhere\n"
    );
    const list = await server.diagnostics(project.file(intro), (l) => l.length > 0);
    assert.equal(list!.length, 1);
    assert.match(list![0].message, /nowhere/);
    assert.equal(list![0].range.start.line, 3);
    assert.deepEqual(await server.diagnostics(main), []);

    await server.change(project.file(intro), files[intro], 3);
    assert.deepEqual(
      await server.diagnostics(project.file(intro), (l) => l.length === 0),
      []
    );
  }));

test("without ink.mainFile, the INCLUDE line points at the broken file", () =>
  withServer(
    { ...files, "parts/end.ink": "=== finale ===\nThe end.\n-> nowhere\n" },
    {},
    async (server, project) => {
      const main = project.file("main.ink");
      await server.open(main, files["main.ink"]);
      const list = await server.diagnostics(main, (l) => l.length > 0);
      assert.equal(list!.length, 1);
      assert.equal(list![0].range.start.line, 0);
      assert.match(list![0].message, /parts\/end\.ink, line 3: .*nowhere/);
    }
  ));

test("a file outside the main story is still checked", () =>
  withServer(
    { ...files, "notes.ink": "-> nowhere\n" },
    { mainFile: "main.ink" },
    async (server, project) => {
      const notes = project.file("notes.ink");
      await server.open(notes, "-> nowhere\n");
      const list = await server.diagnostics(notes, (l) => l.length > 0);
      assert.match(list![0].message, /nowhere/);
    }
  ));

test("a syntax error shows its real message and line", () =>
  withServer({ "main.ink": "" }, {}, async (server, project) => {
    const main = project.file("main.ink");
    await server.open(main, "Hello\n{ oops\n");
    const list = await server.diagnostics(main, (l) => l.length > 0);
    assert.doesNotMatch(list![0].message, /Compilation failed/);
    assert.equal(list![0].range.start.line, 1);
  }));

test("knots reached through INCLUDE are not called unreachable", () =>
  withServer(files, { mainFile: "main.ink" }, async (server, project) => {
    // The included files come first, as they do in an alphabetical file list.
    await server.open(project.file("parts/end.ink"), files["parts/end.ink"]);
    await server.open(project.file(intro), files[intro]);
    await server.open(project.file("main.ink"), files["main.ink"]);
    for (const name of Object.keys(files)) {
      assert.deepEqual(await server.diagnostics(project.file(name)), [], name);
    }
    const graph = await server.request("ink/getGraph");
    assert.deepEqual(graph.nodes.map((n: any) => [n.id, n.isDeadCode]), [
      ["finale", false],
      ["intro", false],
    ]);
  }));

test("closed files stay in the graph until they are deleted", () =>
  withServer(files, {}, async (server, project) => {
    const end = project.file("parts/end.ink");
    const knots = async () =>
      (await server.request("ink/getGraph")).nodes.map((n: any) => n.id).sort();
    await server.open(project.file(intro), files[intro]);
    await server.open(end, files["parts/end.ink"]);
    // VS Code does this by itself for documents that no editor shows
    await server.close(end);
    assert.deepEqual(await knots(), ["finale", "intro"]);

    fs.writeFileSync(end, "=== renamed ===\n-> END\n");
    const change = (type: number) =>
      server.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: server.uri(end), type }],
      });
    await change(2);
    assert.deepEqual(await knots(), ["intro", "renamed"]);

    fs.rmSync(end);
    await change(3);
    assert.deepEqual(await knots(), ["intro"]);
  }));
