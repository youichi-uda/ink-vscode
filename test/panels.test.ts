import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as vm from "vm";
import { openDocument, resetState, state, Uri, window } from "./support/vscodeStub";
import { PreviewPanel } from "../src/previewPanel";
import { StatisticsPanel } from "../src/statisticsPanel";
import { VisualizerPanel } from "../src/visualizerPanel";

const context = { extensionUri: {}, subscriptions: [] } as any;
const client = { sendRequest: async (_method: string): Promise<any> => ({}) };

const story = `VAR gold = 1
LIST mood = (calm), angry
-> camp
=== camp ===
Camp {camp}. # tag{gold}
Dice {RANDOM(1, 1000)} {RANDOM(1, 1000)}.
+ Take gold [quietly] and "run" # c
  ~ gold = gold + 1
  ~ mood = angry
  -> camp
+ [Hidden words]
  Second path.
  -> camp
+ Leave -> END
`;

beforeEach(() => {
  resetState();
  client.sendRequest = async () => ({ nodes: [], edges: [] });
  PreviewPanel.registerSerializer(context, client as any);
  VisualizerPanel.registerSerializer(context, client as any);
  StatisticsPanel.registerSerializer(context, client as any);
});
afterEach(() => state.panels.forEach((panel) => panel.close?.()));

function preview(text: string, name = "Untitled-1") {
  const uri = new Uri("untitled", name, "untitled:" + name);
  PreviewPanel.createOrShow({} as any, openDocument(uri, text) as any, client as any);
  return state.panels.at(-1);
}

const last = (panel: any) => panel.messages.at(-1);
const texts = (message: any) => message.output.map((line: any) => line.text);

/** What the webview hands back to VS Code: plain JSON of the last snapshot it saw. */
const savedState = (panel: any) =>
  JSON.parse(
    JSON.stringify({ inkSnapshot: panel.messages.findLast((m: any) => m.inkSnapshot).inkSnapshot })
  );

async function restore(viewType: string, saved: any) {
  const panel = window.createWebviewPanel(viewType);
  await state.serializers[viewType].deserializeWebviewPanel(panel, saved);
  panel.receive!({ type: "inkReady" });
  await new Promise((resolve) => setImmediate(resolve));
  return panel;
}

test("the script of every panel is valid JavaScript", async () => {
  preview("Hi");
  await restore("inkVisualizer", undefined);
  await restore("inkStatistics", undefined);
  assert.equal(state.panels.length, 3);
  for (const panel of state.panels) {
    const script = /<script>([\s\S]*)<\/script>/.exec(panel.webview.html)![1];
    assert.doesNotThrow(() => new vm.Script(script), panel.viewType);
  }
});

test("rewind restores text, variables, visits and random numbers", () => {
  const panel = preview(story);
  const first = last(panel);
  assert.equal(first.canRewind, false);
  assert.deepEqual(first.variables, [
    { name: "gold", value: "1" },
    { name: "mood", value: "calm" },
  ]);

  panel.receive({ type: "choice", index: 0 });
  const second = last(panel);
  assert.equal(second.canRewind, true);
  assert.equal(second.variables[0].value, "2");
  assert.equal(second.output[0].kind, "selected-choice");
  assert.equal(second.output[0].text, 'Take gold and "run"');
  assert.deepEqual(second.output[1].tags, ["tag2"]);

  panel.receive({ type: "rewind" });
  const back = last(panel);
  assert.equal(back.canRewind, false);
  assert.equal(back.truncateOutput, texts(first).length);
  assert.deepEqual(back.variables, first.variables);
  assert.deepEqual(back.choices, first.choices);

  panel.receive({ type: "choice", index: 0 });
  assert.deepEqual(texts(last(panel)), texts(second));
});

test("text that ink hides is not highlighted", () => {
  const panel = preview(story);
  panel.receive({ type: "choice", index: 1 });
  assert.equal(last(panel).output.some((line: any) => line.kind), false);
});

test("a restored preview continues where it was and can still rewind", async () => {
  const panel = preview(story);
  panel.receive({ type: "choice", index: 0 });
  const saved = savedState(panel);
  panel.receive({ type: "choice", index: 1 });
  const expected = texts(last(panel));
  panel.close();

  const restored = await restore("inkPreview", saved);
  assert.equal(last(restored).type, "story");
  assert.equal(last(restored).canRewind, true);
  assert.equal(last(restored).variables[0].value, "2");
  restored.receive!({ type: "choice", index: 1 });
  assert.deepEqual(texts(last(restored)), expected);
  restored.receive!({ type: "rewind" });
  restored.receive!({ type: "rewind" });
  assert.equal(last(restored).variables[0].value, "1");
});

for (const [name, change] of Object.entries({
  "from another version": (s: any) => (s.inkSnapshot.version = 99),
  "with a broken story": (s: any) => (s.inkSnapshot.compiled = "{"),
  "with a broken position": (s: any) => (s.inkSnapshot.state = "{}"),
  "without its view": (s: any) => delete s.inkSnapshot.view,
})) {
  test(`a saved state ${name} shows an error`, async () => {
    const panel = preview(story);
    const saved = savedState(panel);
    panel.close();
    change(saved);
    const restored = await restore("inkPreview", saved);
    assert.equal(last(restored)?.type, "error");
    assert.match(last(restored).message, /Cannot restore/);
  });
}

test("a runtime error after a choice is shown and can be rewound", () => {
  const panel = preview("* Go\n  -> t\n=== t\nNo end here\n");
  panel.receive({ type: "choice", index: 0 });
  assert.equal(last(panel).type, "error");
  assert.match(last(panel).message, /ran out of content/);
  assert.equal(last(panel).canRewind, true);
  panel.receive({ type: "rewind" });
  assert.deepEqual(last(panel).choices, [{ index: 0, text: "Go" }]);
});

test("closing an old panel does not forget the current one", async () => {
  const old = preview("Old");
  const saved = savedState(old);
  await restore("inkPreview", saved);
  old.close();
  assert.ok(PreviewPanel.currentPanel);
});

test("the saved state does not grow with every choice", () => {
  const panel = preview(story);
  const size = (choices: number) => {
    for (let i = 0; i < choices; i++) panel.receive({ type: "choice", index: i % 2 });
    return JSON.stringify(savedState(panel)).length;
  };
  const early = size(60);
  const late = size(240);
  assert.ok(late < early * 2, `${early} -> ${late}`);

  // The open panel can still go back all the way
  for (let i = 0; i < 300; i++) panel.receive({ type: "rewind" });
  assert.equal(last(panel).canRewind, false);
  assert.equal(last(panel).truncateOutput, 2);
});

test("a choice works after rewinding out of a runtime error", () => {
  const panel = preview(
    "Test\n* [Bad]\n  {RANDOM(8,2)}\n  -> END\n* [Good]\n  OK\n  -> END\n"
  );
  panel.receive({ type: "choice", index: 0 });
  assert.equal(last(panel).type, "error");
  panel.receive({ type: "rewind" });
  panel.receive({ type: "choice", index: 1 });
  assert.equal(last(panel).type, "story", last(panel).message);
  assert.ok(texts(last(panel)).includes("OK"));
});

/** The story text and the error that the page shows. */
function shown(panel: any) {
  let lines: string[] = [];
  let error: string | undefined;
  for (const m of panel.messages) {
    if (m.type === "clear" || m.replaceOutput) [lines, error] = [[], undefined];
    if (m.type === "story") lines = lines.concat(texts(m).filter(Boolean));
    if (m.type === "error") error = m.message;
  }
  return { lines, error };
}

test("a story that failed to load does not come back as the previous one", async () => {
  const panel = preview("Story A\n-> END\n", "A");
  preview("-> missing\n", "B");
  assert.deepEqual(shown(panel).lines, []);
  assert.match(shown(panel).error!, /missing|Compilation failed/);
  const error = shown(panel).error;
  panel.receive({ type: "restart" });
  assert.deepEqual(shown(panel), { lines: [], error });

  const saved = savedState(panel);
  panel.close();
  const restored = await restore("inkPreview", saved);
  assert.deepEqual(shown(restored), { lines: [], error });

  // Fixing B shows it in the restored panel
  const fixed = openDocument(new Uri("untitled", "B", "untitled:B"), "Story B\n-> END\n");
  PreviewPanel.onDocumentSaved(fixed as any, client as any);
  assert.deepEqual(shown(restored), { lines: ["Story B"], error: undefined });
});

test("an error on saving keeps the story, also after a restart", async () => {
  const panel = preview("Story A\n* Go\n-> END\n", "A");
  const broken = openDocument(new Uri("untitled", "A", "untitled:A"), "-> missing\n");
  PreviewPanel.onDocumentSaved(broken as any, client as any);
  const before = shown(panel);
  assert.deepEqual(before.lines, ["Story A"]);
  assert.ok(before.error);

  const saved = savedState(panel);
  panel.close();
  const restored = await restore("inkPreview", saved);
  assert.deepEqual(shown(restored), before);
  restored.receive!({ type: "choice", index: 0 });
  assert.equal(last(restored).type, "story");
});

for (const viewType of ["inkVisualizer", "inkStatistics"]) {
  test(`a restored ${viewType} panel shows the current project`, async () => {
    client.sendRequest = async () => ({ version: "old" });
    const saved = savedState(await restore(viewType, undefined));

    client.sendRequest = async () => ({ version: "new" });
    const restored = await restore(viewType, saved);
    // The saved content first, so that the page is not empty while waiting
    assert.deepEqual(
      restored.messages.map((m: any) => m.data.version),
      ["old", "new"]
    );
    assert.equal(last(restored).inkRestoreUi, true);
    assert.equal(savedState(restored).inkSnapshot.message.data.version, "new");

    // Without an answer the saved content stays
    client.sendRequest = async () => {
      throw new Error("server is gone");
    };
    const offline = await restore(viewType, saved);
    assert.deepEqual(offline.messages.map((m: any) => m.data?.version), ["old"]);
  });
}

test("a restored story that failed before its first line can be started again", async () => {
  const panel = preview("{RANDOM(8,2)}\n-> END\n=== good ===\nOK\n-> END\n");
  assert.equal(last(panel).type, "error");
  const saved = savedState(panel);
  panel.close();

  const restored = await restore("inkPreview", saved);
  assert.deepEqual(shown(restored), shown(panel));
  const count = restored.messages.length;
  restored.receive!({ type: "restart" });
  // It runs again instead of only repeating the message
  assert.deepEqual(
    restored.messages.slice(count).map((m: any) => m.type),
    ["clear", "error"]
  );

  const again = await restore("inkPreview", saved);
  again.receive!({ type: "jumpToKnot", knot: "good" });
  assert.deepEqual(shown(again), { lines: ["OK"], error: undefined });
});
