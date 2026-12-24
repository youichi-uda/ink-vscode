import test from "node:test";
import assert from "node:assert/strict";
import { Compiler } from "inkjs/full";
import { renameSymbol, RenameError } from "../src/inkRename";

const STORY = `VAR gold = 5
CONST TOP = 10
VAR place = -> forest.path
LIST mood = (calm), angry = 4, (sad)
VAR now = calm
EXTERNAL beep(times)
/* gold in a comment { gold } */
You have {gold} gold coins. // gold
-> forest

=== forest ===
The forest has a path. ~ gold
= path
~ temp x = gold + 1
* (look) [Look] You look {x} times.
  ** (deep) Deeper {look} {forest.path.look: again}
  -> path2
* {gold > 3 && not look} Pay
  ~ gold = gold - x
  ~ now = mood.angry
  -> river(x, -> path2)
+ \\{gold\\} -> forest.path2 // -> forest.path
- (join) {!first gold|second|} {&gold|x}
  {gold:
    - 0: no gold
    - TOP: all the gold {x}
    - else: some {now == angry: gold|{now ? calm: sad}}
  }
  {
    - gold > 2 and x < 3:
      ~ temp y = "gold is {gold}"
      gold {y} -> path2
    - look: look
  }
  {stopping:
    - gold: one {gold}
    - path
  }
-> path2
= path2
~ temp x = 2
{x} {path} {path.look} {join}
-> river(double(x), -> path2) ->
<- thread(x)
-> forest.path.join

=== river(x, -> back)
{x} river
{ back == -> forest.path: home }
~ bump(gold, x)
~ beep(x)
-> back

=== thread(x)
* [{x}] -> river(x, -> forest)

=== function double(x)
~ return x * 2

=== function bump(ref v, by)
~ v = v + by
`;

const compile = (text: string): string => {
  const compiler = new Compiler(text, { errorHandler: () => undefined } as any);
  return compiler.Compile()!.ToJson() as string;
};

const apply = (text: string, places: { line: number; character: number; length: number }[], name: string) => {
  const lines = text.split("\n");
  for (const p of [...places].sort((a, b) => b.line - a.line || b.character - a.character)) {
    lines[p.line] = lines[p.line].slice(0, p.character) + name + lines[p.line].slice(p.character + p.length);
  }
  return lines.join("\n");
};

const at = (text: string, needle: string, inside = 0): [number, number] => {
  const offset = text.indexOf(needle) + inside;
  assert.ok(offset >= inside, needle);
  const before = text.slice(0, offset).split("\n");
  return [before.length - 1, before[before.length - 1].length];
};

test("the story means the same after renaming any symbol, from any place", () => {
  const original = compile(STORY);
  const starts: [string, number, string][] = [
    ["VAR gold", 4, "gold"], ["{gold} gold", 1, "gold"], ["CONST TOP", 6, "TOP"], ["VAR place", 4, "place"],
    ["LIST mood", 5, "mood"], ["(calm)", 1, "calm"], ["angry = 4", 0, "angry"], ["mood.angry", 6, "angry"], ["mood.angry", 1, "mood"],
    ["VAR now", 4, "now"], ["beep(times)", 0, "beep"], ["=== forest", 4, "forest"], ["-> forest.path", 5, "forest"],
    ["-> forest.path", 12, "path"], ["= path\n", 2, "path"], ["= path2", 2, "path2"], ["-> path2", 3, "path2"], ["forest.path2 //", 8, "path2"],
    ["temp x = gold", 5, "x"], ["temp x = 2", 5, "x"], ["temp y", 5, "y"], ["(look)", 1, "look"], ["path.look:", 5, "look"], ["(deep)", 1, "deep"], ["(join)", 1, "join"],
    ["path.join", 5, "join"], ["=== river", 4, "river"], ["river(x, -> back", 6, "x"], ["=== river(x, -> back)", 16, "back"], ["thread(x)", 0, "thread"],
    ["double(x)", 0, "double"], ["function double(x", 16, "x"], ["bump(ref v", 9, "v"], [", by)", 2, "by"],
  ];
  for (const [needle, inside, name] of starts) {
    const [line, character] = at(STORY, needle, inside);
    // As long as the old name: the compiler writes paths in the shorter of two ways
    const to = "Z".padEnd(name.length, "q");
    const places = renameSymbol(new Map([["file:///s.ink", STORY]]), "file:///s.ink", line, character, to);
    const lines = STORY.split("\n");
    for (const p of places) assert.equal(lines[p.line].slice(p.character, p.character + p.length), name);
    const json = compile(apply(STORY, places, to));
    assert.ok(json.replace(new RegExp(`\\b${to}\\b`, "g"), name) === original, `${needle}: ${name} -> ${to}`);
    assert.ok(places.length > 1 || ["deep", "place"].includes(name), needle);
  }
});

test("words in the text of the story and in comments are left alone", () => {
  const [line, character] = at(STORY, "VAR gold", 4);
  const out = apply(STORY, renameSymbol(new Map([["file:///s.ink", STORY]]), "file:///s.ink", line, character, "coins"), "coins");
  for (const text of ["/* gold in a comment { gold } */", "You have {coins} gold coins. // gold", "\\{gold\\}", "{!first gold|second|} {&gold|x}", "- 0: no gold", "\"gold is {coins}\"", "gold {y}"]) {
    assert.ok(out.includes(text), text);
  }
});

test("a rename that would change the story is refused", () => {
  const rename = (needle: string, inside: number, name: string) => {
    const [line, character] = at(STORY, needle, inside);
    return () => renameSymbol(new Map([["file:///s.ink", STORY]]), "file:///s.ink", line, character, name);
  };
  assert.throws(rename("VAR gold", 4, "TOP"), RenameError);
  assert.throws(rename("VAR gold", 4, "x"), RenameError); // hidden by the temps
  assert.throws(rename("= path2", 2, "path"), RenameError);
  assert.throws(rename("=== river", 4, "forest"), RenameError);
  assert.throws(rename("VAR gold", 4, "two words"), RenameError);
  assert.throws(rename("VAR gold", 4, "END"), RenameError);
  assert.throws(rename("The forest has", 0, "a"), RenameError);
});

test("only files of the same story change", () => {
  const files = new Map([
    ["file:///p/a/main.ink", "INCLUDE parts/one.ink\n-> start\n"],
    ["file:///p/a/parts/one.ink", "=== start\nHi\n-> END\n"],
    ["file:///p/b/other.ink", "-> start\n=== start\nOther\n-> END\n"],
  ]);
  const uris = renameSymbol(files, "file:///p/a/main.ink", 1, 4, "begin").map((p) => p.uri).sort();
  assert.deepEqual(uris, ["file:///p/a/main.ink", "file:///p/a/parts/one.ink"]);
});
