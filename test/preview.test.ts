import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { createProject } from "./support/project";
import { openDocument, resetState, state, Uri, window } from "./support/vscodeStub";
import { PreviewPanel } from "../src/previewPanel";

const files = {
  "main.ink": "INCLUDE parts/a.ink\n-> a\n",
  "parts/a.ink": "INCLUDE parts/b.ink\n=== a ===\nText A\n-> b\n",
  "parts/b.ink": "=== b ===\nText B\n-> END\n",
  "other.ink": "Another story\n-> END\n",
};
let project: ReturnType<typeof createProject>;

beforeEach(() => {
  resetState();
  project = createProject(files);
  state.folders = [project.root];
});
afterEach(() => {
  state.panels.forEach((panel) => panel.close?.());
  project.remove();
});

function preview(document: any) {
  PreviewPanel.createOrShow({} as any, document, {} as any);
  return state.panels[0];
}

function lastStory(panel: any): string[] {
  const last = panel.messages.filter((m: any) => m.type !== "clear").at(-1);
  assert.equal(last.type, "story", last.message);
  return last.output.map((line: any) => line.text).filter(Boolean);
}

function lastError(panel: any): string {
  const last = panel.messages.at(-1);
  assert.equal(last.type, "error");
  return last.message;
}

test("previews a story with nested INCLUDEs", async () => {
  const panel = preview(openDocument(project.file("main.ink"), files["main.ink"]));
  await settle();
  assert.deepEqual(lastStory(panel), ["Text A", "Text B"]);
});

test("previews the main file when ink.mainFile is set", async () => {
  state.settings.mainFile = "main.ink";
  const panel = preview(openDocument(project.file("parts/a.ink"), files["parts/a.ink"]));
  await settle();
  assert.deepEqual(lastStory(panel), ["Text A", "Text B"]);
});

test("uses unsaved text of an open included file", async () => {
  openDocument(project.file("parts/b.ink"), "=== b ===\nEdited B\n-> END\n");
  const panel = preview(openDocument(project.file("main.ink"), files["main.ink"]));
  await settle();
  assert.deepEqual(lastStory(panel), ["Text A", "Edited B"]);
});

test("saving an included file reloads the story that includes it", async () => {
  const panel = preview(openDocument(project.file("main.ink"), files["main.ink"]));
  await settle();
  const b = openDocument(project.file("parts/b.ink"), "=== b ===\nNew B\n-> END\n");
  PreviewPanel.onDocumentSaved(b as any, {} as any);
  await settle();
  assert.deepEqual(lastStory(panel), ["Text A", "New B"]);

  // Also after the tab of the previewed file was closed.
  state.documents = [b];
  b.text = "=== b ===\nNewer B\n-> END\n";
  PreviewPanel.onDocumentSaved(b as any, {} as any);
  await settle();
  assert.deepEqual(lastStory(panel), ["Text A", "Newer B"]);

  // A file that is not part of the story is previewed itself, as before.
  const other = openDocument(project.file("other.ink"), files["other.ink"]);
  PreviewPanel.onDocumentSaved(other as any, {} as any);
  await settle();
  assert.deepEqual(lastStory(panel), ["Another story"]);
});

test("an error names the file and line, and mentions ink.mainFile", async () => {
  const panel = preview(openDocument(project.file("parts/a.ink"), "=== a ===\n-> b\n"));
  await settle();
  assert.match(lastError(panel), /a\.ink, line 2: .*'-> b'/);
  assert.match(lastError(panel), /ink\.mainFile/);
});

test("INCLUDE in an unsaved document asks to save it first", async () => {
  const uri = new Uri("untitled", "Untitled-1", "untitled:Untitled-1");
  const panel = preview(openDocument(uri, "INCLUDE a.ink\nHi\n"));
  await settle();
  assert.match(lastError(panel), /save/i);
});

test("a document without INCLUDE needs no file", async () => {
  const uri = new Uri("untitled", "Untitled-1", "untitled:Untitled-1");
  const panel = preview(openDocument(uri, "Hi\n"));
  await settle();
  assert.deepEqual(lastStory(panel), ["Hi"]);
});

function settle() {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

test("changing ink.mainFile to a broken story drops the previous one", async () => {
  fs.writeFileSync(project.file("broken.ink"), "INCLUDE other.ink\n-> missing\n");
  state.settings.mainFile = "main.ink";
  const document = openDocument(project.file("other.ink"), files["other.ink"]);
  const panel = preview(document);
  assert.deepEqual(lastStory(panel), ["Text A", "Text B"]);

  state.settings.mainFile = "broken.ink";
  PreviewPanel.onDocumentSaved(document as any, {} as any);
  assert.match(lastError(panel), /missing/);
  panel.receive({ type: "restart" });
  assert.match(lastError(panel), /missing/);
  const { inkSnapshot } = panel.messages.at(-1);
  assert.equal(inkSnapshot.compiled, undefined);
});

test("an error in the same main file keeps the story, also after a restart", async () => {
  state.settings.mainFile = "main.ink";
  const main = openDocument(project.file("main.ink"), files["main.ink"]);
  const saved = preview(main).messages.at(-1).inkSnapshot;
  PreviewPanel.registerSerializer({ subscriptions: [] } as any, {} as any);
  const panel = window.createWebviewPanel("inkPreview");
  await state.serializers.inkPreview.deserializeWebviewPanel(panel, {
    inkSnapshot: JSON.parse(JSON.stringify(saved)),
  });
  panel.receive!({ type: "inkReady" });

  main.text = "-> missing\n";
  PreviewPanel.onDocumentSaved(main as any, {} as any);
  assert.match(lastError(panel), /missing/);
  panel.receive!({ type: "restart" });
  assert.deepEqual(lastStory(panel), ["Text A", "Text B"]);
});
