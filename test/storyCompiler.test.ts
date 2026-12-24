import test from "node:test";
import assert from "node:assert/strict";
import * as path from "path";
import { createProject } from "./support/project";
import {
  compileStory,
  describeErrors,
  outputPath,
  readMainFile,
  resolveMainFile,
} from "../src/storyCompiler";

const nothingOpen = () => undefined;

function compile(files: Record<string, string>) {
  const project = createProject(files);
  try {
    const source = readMainFile(project.file("main.ink"), nothingOpen);
    const result = compileStory(source, nothingOpen);
    return { project, source, result, error: describeErrors(result, source, true) };
  } finally {
    project.remove();
  }
}

test("nested INCLUDE paths start at the main file's folder, as in inklecate", () => {
  const good = compile({
    "main.ink": "INCLUDE sub/a.ink\n-> b\n",
    "sub/a.ink": "INCLUDE sub/b.ink\n",
    "sub/b.ink": "=== b ===\nB\n-> END\n",
  });
  assert.equal(good.error, "");
  assert.equal(good.result.story.Continue(), "B\n");

  const bad = compile({
    "main.ink": "INCLUDE sub/a.ink\n",
    "sub/a.ink": "Text\nINCLUDE b.ink\n",
    "sub/b.ink": "B\n",
  });
  assert.match(bad.error, /^sub\/a\.ink, line 2: Failed to load: 'b\.ink'\. File not found: /);
});

test("INCLUDE works with Windows line ends, a BOM and a trailing comment", () => {
  const { result, error } = compile({
    "main.ink": "\uFEFFINCLUDE a.ink // first\r\n-> a\r\n",
    "a.ink": "\uFEFF=== a ===\r\nA\r\n-> END\r\n",
  });
  assert.equal(error, "");
  assert.equal(result.story.Continue(), "A\n");
});

test("files that INCLUDE each other are reported, not followed forever", () => {
  const { result, project, error } = compile({
    "main.ink": "INCLUDE a.ink\nHi\n",
    "a.ink": "Text\nINCLUDE main.ink\n",
  });
  assert.equal(result.story, null);
  assert.ok(
    error.startsWith(
      `a.ink, line 2: Recursive INCLUDE detected: '${project.file("main.ink")}'`
    ),
    error
  );
});

test("INCLUDE without a file name is an error, not a crash", () => {
  const { result } = compile({ "main.ink": "INCLUDE\nHi\n" });
  assert.equal(result.story, null);
  assert.ok(result.messages.length > 0);
});

test("ink.mainFile is resolved against the workspace folder of the document", () => {
  const a = path.resolve("/work/a");
  const b = path.resolve("/work/b");
  const document = path.join(b, "chapters", "one.ink");
  assert.equal(resolveMainFile("", document, [a, b]), undefined);
  assert.equal(resolveMainFile("  ", document, [a, b]), undefined);
  assert.equal(resolveMainFile("main.ink", document, [a, b]), path.join(b, "main.ink"));
  assert.equal(
    resolveMainFile(path.join(a, "main.ink"), document, [b]),
    path.join(a, "main.ink")
  );
  assert.equal(
    resolveMainFile("main.ink", document, []),
    path.join(b, "chapters", "main.ink")
  );
});

test("compiled JSON stays in the workspace folder of its story", () => {
  const a = path.resolve("/work/a");
  const b = path.resolve("/work/b");
  const folders = [a, b, path.join(b, "inner")];
  const out = (file: string, directory: string) => outputPath(file, directory, folders);
  assert.equal(out(path.join(a, "main.ink"), "build"), path.join(a, "build", "main.json"));
  assert.equal(out(path.join(b, "main.ink"), "build"), path.join(b, "build", "main.json"));
  assert.equal(
    out(path.join(b, "inner", "main.ink"), "build"),
    path.join(b, "inner", "build", "main.json")
  );
  assert.equal(out(path.join(b, "main.ink"), ""), path.join(b, "main.json"));
  // Not in any workspace folder: the first one, as before
  assert.equal(
    out(path.resolve("/else/main.ink"), "build"),
    path.join(a, "build", "main.json")
  );
});

test("ink.mainFile pointing at a folder says so", () => {
  const project = createProject({ "main.ink": "Hi\n" });
  try {
    assert.throws(
      () => readMainFile(project.root, nothingOpen),
      /ink\.mainFile: This is a folder/
    );
  } finally {
    project.remove();
  }
});
