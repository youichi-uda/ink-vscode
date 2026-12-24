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
  ) => Promise<void>,
  folders?: string[]
) {
  const project = createProject(projectFiles);
  const server = await startServer(project.root, settings, folders);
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

const has = (text: string) => (list: any[]) => list.some((d) => d.message.includes(text));
const none = (list: any[]) => list.length === 0;

test("fixing an included file clears the error on the INCLUDE line", () =>
  withServer(
    { "main.ink": "INCLUDE part.ink\n", "part.ink": "-> missing\n" },
    {},
    async (server, project) => {
      const main = project.file("main.ink");
      const part = project.file("part.ink");
      await server.open(part, "-> missing\n");
      await server.open(main, "INCLUDE part.ink\n");
      assert.ok(has("missing")((await server.diagnostics(main, has("missing")))!));
      await server.change(part, "-> END\n");
      assert.deepEqual(await server.diagnostics(main, none), []);
    }
  ));

test("files created, changed or deleted outside of VS Code are checked again", () =>
  withServer(
    { "main.ink": "INCLUDE part.ink\n-> part\n" },
    { mainFile: "main.ink" },
    async (server, project) => {
      const main = project.file("main.ink");
      const part = project.file("part.ink");
      const changed = (type: number) =>
        server.notify("workspace/didChangeWatchedFiles", {
          changes: [{ uri: server.uri(part), type }],
        });
      await server.open(main, "INCLUDE part.ink\n-> part\n");
      assert.ok(has("not found")((await server.diagnostics(main, has("not found")))!));

      fs.writeFileSync(part, "=== part ===\n-> END\n");
      await changed(1);
      assert.deepEqual(await server.diagnostics(main, none), []);

      fs.writeFileSync(part, "=== part ===\n-> missing\n");
      await changed(2);
      assert.ok(has("missing")((await server.diagnostics(part, has("missing")))!));

      fs.rmSync(part);
      await changed(3);
      assert.ok(has("not found")((await server.diagnostics(main, has("not found")))!));
      assert.deepEqual(await server.diagnostics(part, none), []);
    }
  ));

test("stories of two workspace folders keep their own errors", () =>
  withServer(
    { "A/main.ink": "-> missingA\n", "B/main.ink": "Hi\n-> END\n" },
    { mainFile: "main.ink" },
    async (server, project) => {
      const a = project.file("A/main.ink");
      const b = project.file("B/main.ink");
      // Both edits fall into the same 300 ms
      await server.open(a, "-> missingA\n");
      await server.open(b, "Hi\n-> END\n");
      assert.ok(has("missingA")((await server.diagnostics(a, has("missingA"))) ?? []));
      await server.change(b, "Hello\n-> END\n");
      await quiet();
      assert.ok(has("missingA")((await server.diagnostics(a))!));
      await server.change(a, "-> END\n");
      assert.deepEqual(await server.diagnostics(a, none), []);
    },
    ["A", "B"]
  ));

test("setting ink.mainFile checks that story, removing it clears its errors", () =>
  withServer(
    { "main.ink": "INCLUDE part.ink\n", "part.ink": "-> missing\n", "notes.ink": "Hi\n" },
    {},
    async (server, project) => {
      const part = project.file("part.ink");
      await server.open(project.file("notes.ink"), "Hi\n-> END\n");
      await server.diagnostics(project.file("notes.ink"));
      const configure = (mainFile: string) => {
        server.settings.mainFile = mainFile;
        return server.notify("workspace/didChangeConfiguration", { settings: null });
      };
      await configure("main.ink");
      assert.ok(has("missing")((await server.diagnostics(part, has("missing"))) ?? []));
      await configure("");
      assert.deepEqual(await server.diagnostics(part, none), []);
    }
  ));

test("a main file that appears later replaces the ink.mainFile error", () =>
  withServer({ "a.ink": "Hi\n" }, { mainFile: "main.ink" }, async (server, project) => {
    const a = project.file("a.ink");
    const main = project.file("main.ink");
    await server.open(a, "Hi\n-> END\n");
    assert.ok(has("ink.mainFile")((await server.diagnostics(a, has("ink.mainFile")))!));
    fs.writeFileSync(main, "INCLUDE a.ink\n");
    await server.notify("workspace/didChangeWatchedFiles", {
      changes: [{ uri: server.uri(main), type: 1 }],
    });
    assert.deepEqual(await server.diagnostics(a, none), []);
  }));

test("closing a file clears errors that were only its own", () =>
  withServer({ "a.ink": "Hi\n" }, {}, async (server, project) => {
    const a = project.file("a.ink");
    await server.open(a, "-> missing\n");
    assert.ok(has("missing")((await server.diagnostics(a, has("missing")))!));
    await server.close(a);
    assert.deepEqual(await server.diagnostics(a, none), []);
  }));

test("a story with 200 chapters does not block other requests", () => {
  const project: Record<string, string> = {};
  const names = Array.from({ length: 200 }, (_, i) => `c${i}.ink`);
  names.forEach((name, i) => {
    project[name] = Array.from(
      { length: 10 },
      (_, k) => `=== k${i}_${k} ===\nText\n-> k${k < 9 ? i : (i + 1) % 200}_${(k + 1) % 10}\n`
    ).join("");
  });
  const main = names.map((name) => `INCLUDE ${name}\n`).join("") + "-> k0_0\n";
  return withServer(
    { ...project, "main.ink": main },
    { mainFile: "main.ink" },
    async (server, p) => {
      for (const name of names) await server.open(p.file(name), project[name]);
      await server.open(p.file("main.ink"), main);
      await server.request("ink/getSymbols", { uri: server.uri(p.file("c0.ink")) });
      const start = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await server.request("ink/getSymbols", { uri: server.uri(p.file("c0.ink")) });
      const waited = Date.now() - start;
      assert.ok(waited < 3000, `answered after ${waited} ms`);
      assert.deepEqual(await server.diagnostics(p.file("c199.ink")), []);
    }
  );
});

test("an empty chapter does not stop the main story from compiling", () =>
  withServer(
    { "main.ink": "INCLUDE part.ink\nHi\n-> END\n", "part.ink": "" },
    { mainFile: "main.ink" },
    async (server, project) => {
      const part = project.file("part.ink");
      await server.open(part, "");
      const compile = (file: string) =>
        server.request("ink/getCompiled", { uri: server.uri(file) });
      const result = await compile(part);
      assert.equal(result.error, undefined);
      assert.match(result.json, /Hi/);

      server.settings.mainFile = "";
      assert.equal((await compile(part)).success, true);
      const missing = await compile(project.file("gone.ink"));
      assert.equal(missing.success, false);
      assert.match(missing.error, /not found/);
    }
  ));

test("a document that was never saved can be compiled", () =>
  withServer({}, { mainFile: "main.ink" }, async (server) => {
    const uri = "untitled:Untitled-1";
    await server.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "ink", version: 1, text: "Draft\n-> END\n" },
    });
    const result = await server.request("ink/getCompiled", { uri });
    assert.equal(result.error, undefined);
    assert.match(result.json, /Draft/);
    assert.equal(result.sourcePath, undefined);
  }));

test("a main file that is deleted and created again is checked again", () =>
  withServer(
    { "main.ink": "INCLUDE part.ink\n", "part.ink": "-> missing\n" },
    { mainFile: "main.ink" },
    async (server, project) => {
      const main = project.file("main.ink");
      const part = project.file("part.ink");
      const changed = (type: number) =>
        server.notify("workspace/didChangeWatchedFiles", {
          changes: [{ uri: server.uri(main), type }],
        });
      await server.open(part, "-> missing\n");
      assert.ok(has("missing")((await server.diagnostics(part, has("missing")))!));
      await server.close(part);

      fs.rmSync(main);
      await changed(3);
      assert.deepEqual(await server.diagnostics(part, none), []);

      fs.writeFileSync(main, "INCLUDE part.ink\n");
      await changed(1);
      assert.ok(has("missing")((await server.diagnostics(part, has("missing"))) ?? []));
    }
  ));

test("a chapter shared by the stories of two folders is not checked on its own", () => {
  const main = "INCLUDE ../shared/chapter.ink\n-> chapter\n=== finish ===\n-> END\n";
  const chapter = "=== chapter ===\n-> finish\n";
  return withServer(
    { "A/main.ink": main, "B/main.ink": main, "shared/chapter.ink": chapter },
    { mainFile: "main.ink" },
    async (server, project) => {
      const shared = project.file("shared/chapter.ink");
      await server.open(project.file("A/main.ink"), main);
      await server.open(project.file("B/main.ink"), main);
      await quiet();
      await server.open(shared, chapter);
      await server.change(shared, chapter + "\n");
      await quiet();
      assert.deepEqual(await server.diagnostics(shared), []);

      // Real errors of the shared file still show up, once
      await server.change(shared, "=== chapter ===\n-> missing\n");
      const list = (await server.diagnostics(shared, has("missing")))!;
      assert.equal(list.filter((d) => d.message.includes("missing")).length, 1);
    },
    ["A", "B", "shared"]
  );
});

/** Long enough for a scheduled check to run. */
function quiet() {
  return new Promise((resolve) => setTimeout(resolve, 700));
}
