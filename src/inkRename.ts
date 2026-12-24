/**
 * Rename for ink: finds every place that means the same symbol.
 *
 * A name in ink depends on where it stands: `path` in a knot is the stitch of
 * that knot, a temp belongs to its knot or stitch, and in `forest.path` each
 * part is a name of its own. So each file is read into declarations and paths,
 * and only the parts that resolve to the renamed symbol are changed.
 */

export interface TextRange {
  uri: string;
  line: number;
  character: number;
  length: number;
}

type Kind = "knot" | "stitch" | "label" | "temp" | "global" | "item";

interface Declaration {
  kind: Kind;
  name: string;
  /** Knot and stitch it stands in ("" at the top). For an item: its list. */
  knot: string;
  stitch: string;
  /** Files that belong to one story have the same number. */
  story: number;
  uri: string;
  offset: number;
}

interface Path {
  parts: { name: string; offset: number }[];
  knot: string;
  stitch: string;
  story: number;
  uri: string;
}

const NAME = "[\\p{L}\\p{N}_]+";
const NAME_ONLY = new RegExp(`^${NAME}$`, "u");
const RESERVED = new Set([
  "END", "DONE", "function", "temp", "ref", "true", "false", "not", "and", "or", "mod", "return", "else",
  "has", "hasnt", "VAR", "CONST", "LIST", "EXTERNAL", "INCLUDE", "TODO",
]);

export class RenameError extends Error {}

/** The places to change when the symbol at a position gets a new name. */
export function renameSymbol(
  documents: Map<string, string>,
  uri: string,
  line: number,
  character: number,
  newName: string
): TextRange[] {
  const text = documents.get(uri);
  if (text === undefined) throw new RenameError("This file is not known.");
  if (!NAME_ONLY.test(newName) || /^\d+$/.test(newName) || RESERVED.has(newName)) {
    throw new RenameError(`"${newName}" cannot be used as a name in ink.`);
  }

  const stories = groupByInclude(documents);
  const files = [...documents].map(([u, t]) => new InkFile(u, t, stories.get(u)!));
  const story = stories.get(uri)!;
  const declarations = files.filter((f) => f.story === story).flatMap((f) => f.declarations);
  const paths = files.filter((f) => f.story === story).flatMap((f) => f.paths);

  let offset = 0;
  for (let i = 0; i < line; i++) offset = text.indexOf("\n", offset) + 1;
  offset += character;
  const at = (u: string, start: number, name: string) =>
    u === uri && offset >= start && offset <= start + name.length;

  let target = declarations.find((d) => at(d.uri, d.offset, d.name));
  for (const path of paths) {
    if (target) break;
    const index = path.parts.findIndex((p) => at(path.uri, p.offset, p.name));
    if (index >= 0) target = resolve(path, declarations)[index];
  }
  if (!target) throw new RenameError("There is no knot, stitch, label or variable to rename here.");
  if (target.name === newName) return [];

  const group = (d: Declaration) =>
    d.kind === "label" || d.kind === "stitch" || d.kind === "temp" || d.kind === "item";
  const clash = declarations.find((d) => d.name === newName
    && (!group(d) && !group(target!)
      || d.kind === target!.kind && d.knot === target!.knot && (d.kind === "stitch" || d.stitch === target!.stitch)));
  if (clash) throw new RenameError(`"${newName}" already exists.`);

  const places = new Map<string, TextRange>();
  const add = (u: string, start: number) =>
    places.set(`${u}:${start}`, { uri: u, ...position(documents.get(u)!, start), length: target!.name.length });
  // The same temp can be declared twice, in the branches of a condition.
  for (const d of declarations) if (same(d, target)) add(d.uri, d.offset);
  for (const path of paths) {
    resolve(path, declarations).forEach((d, i) => {
      if (d && same(d, target!)) add(path.uri, path.parts[i].offset);
    });
  }

  // After the change no path may mean something else, for example a variable
  // that is now hidden by a temp of the same name.
  // What stands in a renamed knot, stitch or list moves along with it.
  const moved = <T extends { knot: string; stitch: string }>(x: T): T =>
    (target!.kind === "knot" || target!.kind === "global") && x.knot === target!.name ? { ...x, knot: newName }
    : target!.kind === "stitch" && x.knot === target!.knot && x.stitch === target!.name ? { ...x, stitch: newName }
    : x;
  const renamedAll = declarations.map((d) => (same(d, target!) ? { ...d, name: newName } : moved(d)));
  for (const path of paths) {
    const before = resolve(path, declarations);
    const renamed = {
      ...moved(path),
      parts: path.parts.map((p, i) => (before[i] && same(before[i]!, target!) ? { ...p, name: newName } : p)),
    };
    const after = resolve(renamed, renamedAll);
    if (before.some((d, i) => d?.offset !== after[i]?.offset || d?.uri !== after[i]?.uri)) {
      const { line: l } = position(documents.get(path.uri)!, path.parts[0].offset);
      throw new RenameError(`"${newName}" would mean something else on line ${l + 1} of ${decodeURIComponent(path.uri.split("/").pop()!)}.`);
    }
  }
  return [...places.values()];
}

function same(a: Declaration, b: Declaration): boolean {
  return a.name === b.name && a.kind === b.kind && a.knot === b.knot && a.stitch === b.stitch;
}

function position(text: string, offset: number): { line: number; character: number } {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: before.split("\n").length - 1, character: offset - lineStart };
}

/** Which declaration each part of a path stands for. */
function resolve(path: Path, all: Declaration[]): (Declaration | undefined)[] {
  const { knot, stitch, parts } = path;
  const first = parts[0].name;
  const pick = (test: (d: Declaration) => boolean) => all.find((d) => d.name === first && test(d));
  let found =
    pick((d) => d.kind === "temp" && d.knot === knot && d.stitch === stitch) ??
    pick((d) => d.kind === "global") ??
    pick((d) => d.kind === "label" && d.knot === knot && d.stitch === stitch) ??
    pick((d) => d.kind === "stitch" && d.knot === knot) ??
    pick((d) => d.kind === "label" && d.knot === knot) ??
    pick((d) => d.kind === "knot") ??
    pick((d) => d.kind === "label" && d.knot === "") ??
    pick((d) => d.kind === "item");
  const result: (Declaration | undefined)[] = [found];
  for (const part of parts.slice(1)) {
    const parent: Declaration | undefined = found;
    const inside = (test: (d: Declaration) => boolean) => all.find((d) => d.name === part.name && test(d));
    found = undefined;
    if (parent?.kind === "knot") {
      found =
        inside((d) => d.kind === "stitch" && d.knot === parent.name) ??
        inside((d) => d.kind === "label" && d.knot === parent.name && d.stitch === "") ??
        inside((d) => d.kind === "label" && d.knot === parent.name);
    } else if (parent?.kind === "stitch") {
      found = inside((d) => d.kind === "label" && d.knot === parent.knot && d.stitch === parent.name);
    } else if (parent?.kind === "global") {
      found = inside((d) => d.kind === "item" && d.knot === parent.name);
    }
    result.push(found);
  }
  return result;
}

/** Files joined by INCLUDE are one story; the others have names of their own. */
function groupByInclude(documents: Map<string, string>): Map<string, number> {
  const uris = [...documents.keys()];
  const group = new Map(uris.map((u, i) => [u, i]));
  const plain = (u: string) => {
    try { return decodeURIComponent(u).replace(/\\/g, "/").toLowerCase(); } catch { return u.toLowerCase(); }
  };
  const byPath = new Map(uris.map((u) => [plain(u), u]));
  for (const uri of uris) {
    for (const m of documents.get(uri)!.matchAll(/^[^\S\n]*INCLUDE[^\S\n]+([^\r\n]+)/gm)) {
      const name = m[1].trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").toLowerCase();
      // Relative to the main file, which can stand in any folder above this one
      let folder = plain(uri).replace(/[^/]*$/, "");
      let other: string | undefined;
      while (folder.length > "file:///".length && !(other = byPath.get(normalize(folder + name)))) {
        folder = folder.replace(/[^/]*\/$/, "");
      }
      if (!other) continue;
      const from = group.get(other)!;
      const to = group.get(uri)!;
      for (const [u, g] of group) if (g === from) group.set(u, to);
    }
  }
  return group;
}

function normalize(path: string): string {
  let out = path;
  while (/[^/]+\/\.\.\//.test(out)) out = out.replace(/[^/]+\/\.\.\//, "");
  return out.replace(/\/\.\//g, "/");
}

class InkFile {
  readonly declarations: Declaration[] = [];
  readonly paths: Path[] = [];
  private readonly text: string;
  /** Knot and stitch by line start, in order. */
  private readonly containers: { offset: number; knot: string; stitch: string }[] = [{ offset: 0, knot: "", stitch: "" }];

  constructor(private readonly uri: string, source: string, readonly story: number) {
    // Comments become spaces, so every offset stays the same.
    this.text = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, " "));
    this.readFlow();
    this.content(0, this.text.length);
  }

  private declare(kind: Kind, name: string, offset: number, knot: string, stitch: string): void {
    this.declarations.push({ kind, name, offset, knot, stitch, story: this.story, uri: this.uri });
  }

  /** Knots, stitches and their parameters. */
  private readFlow(): void {
    const re = new RegExp(`^([^\\S\\n]*)(=+[^\\S\\n]*(?:function[^\\S\\n]+)?)(${NAME})(?:[^\\S\\n]*\\(([^)\\n]*)\\))?`, "gmu");
    let knot = "";
    for (const m of this.text.matchAll(re)) {
      const isKnot = m[2].startsWith("==");
      const nameAt = m.index! + m[1].length + m[2].length;
      if (isKnot) knot = m[3];
      const stitch = isKnot ? "" : m[3];
      this.declare(isKnot ? "knot" : "stitch", m[3], nameAt, isKnot ? "" : knot, "");
      this.containers.push({ offset: m.index!, knot, stitch });
      if (m[4] !== undefined) {
        const open = m.index! + m[0].lastIndexOf("(") + 1;
        for (const p of m[4].matchAll(new RegExp(`(?:^|,)\\s*(?:ref\\s+)?(?:->\\s*)?(${NAME})\\s*(?=,|$)`, "gu"))) {
          this.declare("temp", p[1], open + p.index! + p[0].lastIndexOf(p[1]), knot, stitch);
        }
      }
    }
  }

  private container(offset: number): { knot: string; stitch: string } {
    let i = this.containers.length - 1;
    while (this.containers[i].offset > offset) i--;
    return this.containers[i];
  }

  private lineEnd(from: number, end: number): number {
    const at = this.text.indexOf("\n", from);
    return at < 0 || at > end ? end : at;
  }

  /** Text of the story, with logic in it. */
  private content(from: number, end: number): void {
    let lineStart = from === 0 || this.text[from - 1] === "\n";
    let i = from;
    while (i < end) {
      if (lineStart) {
        lineStart = false;
        const next = this.statement(i, end);
        if (next !== undefined) { i = next; continue; }
      }
      const c = this.text[i];
      if (c === "\n") { lineStart = true; i++; }
      else if (c === "\\") i += 2;
      else if (c === "{") {
        const close = this.closing(i, end);
        this.logic(i + 1, close);
        i = close + 1;
      } else if (this.text.startsWith("->", i) || this.text.startsWith("<-", i)) {
        i = this.divert(i + 2, end);
      } else i++;
    }
  }

  /** A line that is not text. Returns where the text goes on, or undefined. */
  private statement(from: number, end: number): number | undefined {
    const stop = this.lineEnd(from, end);
    const line = this.text.slice(from, stop);
    let m: RegExpMatchArray | null;
    if (/^\s*=/.test(line) || /^\s*(?:INCLUDE|TODO:)/.test(line)) return stop;
    if ((m = line.match(new RegExp(`^(\\s*(?:VAR|CONST|EXTERNAL)\\s+)(${NAME})`, "u")))) {
      this.declare("global", m[2], from + m[1].length, "", "");
      if (!/^\s*EXTERNAL/.test(line)) this.expression(from + m[0].length, stop);
      return stop;
    }
    if ((m = line.match(new RegExp(`^(\\s*LIST\\s+)(${NAME})\\s*=`, "u")))) {
      this.declare("global", m[2], from + m[1].length, "", "");
      for (const item of line.slice(m[0].length).matchAll(new RegExp(`(?:^|,)[\\s(]*(${NAME})`, "gu"))) {
        this.declare("item", item[1], from + m[0].length + item.index! + item[0].length - item[1].length, m[2], "");
      }
      return stop;
    }
    if ((m = line.match(/^\s*~/))) {
      const code = from + m[0].length;
      const temp = this.text.slice(code, stop).match(new RegExp(`^(\\s*temp\\s+)(${NAME})`, "u"));
      const { knot, stitch } = this.container(from);
      if (temp) this.declare("temp", temp[2], code + temp[1].length, knot, stitch);
      this.expression(code + (temp ? temp[0].length : 0), stop);
      return stop;
    }
    if ((m = line.match(new RegExp(`^(\\s*(?:[*+]|-(?!>))(?:\\s*(?:[*+]|-(?!>)))*\\s*\\(\\s*)(${NAME})\\s*\\)`, "u")))) {
      const { knot, stitch } = this.container(from);
      this.declare("label", m[2], from + m[1].length, knot, stitch);
      return from + m[0].length;
    }
    return undefined;
  }

  /** Offset of the } that belongs to the { at `open`. */
  private closing(open: number, end: number): number {
    let depth = 0;
    for (let i = open; i < end; i++) {
      if (this.text[i] === "\\") i++;
      else if (this.text[i] === "{") depth++;
      else if (this.text[i] === "}" && --depth === 0) return i;
    }
    return end;
  }

  /** Inside { }: a value, a condition with text, or a sequence of texts. */
  private logic(from: number, end: number): void {
    const colon = this.topLevel(from, end, ":");
    const bar = this.topLevel(from, end, "|");
    if (colon < 0 || (bar >= 0 && bar < colon)) {
      if (bar >= 0) return this.content(from, end);
      return this.expression(from, end);
    }
    const head = this.text.slice(from, colon);
    if (/^\s*-(?!>)/.test(head)) return this.branches(from, end);
    if (/^[\s&~!$]*(?:stopping|cycle|shuffle|once)(?:\s+\w+)?\s*$/.test(head)) return this.content(colon + 1, end);
    this.expression(from, colon);
    this.branches(colon + 1, end);
  }

  /** `- condition: text` lines, or plain text. */
  private branches(from: number, end: number): void {
    let i = from;
    let textFrom = from;
    while (i < end) {
      const stop = this.lineEnd(i, end);
      const dash = this.text.slice(i, stop).match(/^\s*-(?!>)/);
      if (dash) {
        const start = i + dash[0].length;
        const colon = this.topLevel(start, stop, ":");
        if (colon >= 0) {
          this.content(textFrom, i);
          if (this.text.slice(start, colon).trim() !== "else") this.expression(start, colon);
          textFrom = colon + 1;
        }
      }
      // A { } over several lines has branches of its own.
      let next = stop;
      for (let k = i; k < next; k++) {
        if (this.text[k] === "\\") k++;
        else if (this.text[k] === "{") {
          k = this.closing(k, end);
          if (k > next) next = this.lineEnd(k, end);
        }
      }
      i = next + 1;
    }
    this.content(textFrom, end);
  }

  /** First `char` that is not in brackets, quotes or a nested { }. */
  private topLevel(from: number, end: number, char: string): number {
    let depth = 0;
    for (let i = from; i < end; i++) {
      const c = this.text[i];
      if (c === "\\") i++;
      else if (c === "{") i = this.closing(i, end);
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (c === char && depth <= 0) {
        if (char === "|" && this.text[i + 1] === "|") { i++; continue; }
        return i;
      }
    }
    return -1;
  }

  private divert(from: number, end: number): number {
    const m = this.text.slice(from, this.lineEnd(from, end)).match(new RegExp(`^[^\\S\\n]*${NAME}(?:\\.${NAME})*`, "u"));
    if (!m) return from;
    this.path(from + m[0].length - m[0].trimStart().length, m[0].trimStart());
    let i = from + m[0].length;
    const open = this.text.slice(i, end).match(/^[^\S\n]*\(/);
    if (!open) return i;
    i += open[0].length;
    const start = i;
    for (let depth = 1; i < end; i++) {
      if (this.text[i] === "(") depth++;
      else if (this.text[i] === ")" && --depth === 0) break;
    }
    this.expression(start, i);
    return i;
  }

  private expression(from: number, end: number): void {
    const re = new RegExp(`"((?:[^"\\\\]|\\\\.)*)"|${NAME}(?:\\.${NAME})*`, "gu");
    const text = this.text.slice(0, end);
    re.lastIndex = from;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[1] !== undefined) this.content(m.index + 1, m.index + 1 + m[1].length);
      else this.path(m.index, m[0]);
    }
  }

  private path(offset: number, path: string): void {
    const { knot, stitch } = this.container(offset);
    let at = offset;
    const parts = path.split(".").map((name) => {
      const part = { name, offset: at };
      at += name.length + 1;
      return part;
    });
    this.paths.push({ parts, knot, stitch, story: this.story, uri: this.uri });
  }
}
