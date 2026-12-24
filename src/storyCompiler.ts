/**
 * Compiles a story and everything it INCLUDEs.
 *
 * Shared by the language server and the preview, so it must not import "vscode".
 * Like inklecate, all INCLUDE paths (nested ones too) are resolved from the
 * folder of the main file.
 */

import * as fs from "fs";
import * as path from "path";

export interface StorySource {
  text: string;
  /** Undefined for a document that is not a file on disk, such as an untitled one. */
  filePath?: string;
}

export interface StoryMessage {
  /** Undefined when the compiler did not say, or the document is not on disk. */
  filePath?: string;
  /** Zero-based. */
  line: number;
  message: string;
  severity: "error" | "warning";
}

export interface CompiledStory {
  /** Null when compilation failed. */
  story: any;
  messages: StoryMessage[];
  /** The main file and every INCLUDEd file. Empty for a document not on disk. */
  files: string[];
  /** For an INCLUDEd file, the line of the main file that brings it in. */
  includeLine(filePath: string): number;
}

/** Text of a file as the editor sees it, or undefined when it is not open. */
export type OpenText = (filePath: string) => string | undefined;

/** The same file can reach us spelled differently: `d:\` or `D:\`, NFC or NFD. */
export function fileKey(filePath: string): string {
  const key = path.normalize(filePath).normalize("NFC");
  return process.platform === "win32" || process.platform === "darwin"
    ? key.toLowerCase()
    : key;
}

/** Full path of `ink.mainFile`, or undefined when it is not set. */
export function resolveMainFile(
  setting: string | undefined,
  documentPath: string,
  workspaceFolders: string[]
): string | undefined {
  const mainFile = setting?.trim();
  if (!mainFile) return undefined;
  return path.resolve(folderOf(documentPath, workspaceFolders), mainFile);
}

/** Where "Compile to JSON" writes: next to the source, or in `ink.outputDirectory`. */
export function outputPath(
  sourcePath: string,
  outputDirectory: string,
  workspaceFolders: string[]
): string {
  const jsonName = path.basename(sourcePath, ".ink") + ".json";
  return outputDirectory
    ? path.join(folderOf(sourcePath, workspaceFolders), outputDirectory, jsonName)
    : path.join(path.dirname(sourcePath), jsonName);
}

/** The workspace folder of a file (the innermost one), or else the first one. */
function folderOf(filePath: string, workspaceFolders: string[]): string {
  const [innermost] = workspaceFolders
    .filter((folder) => isInside(folder, filePath))
    .sort((a, b) => b.length - a.length);
  return innermost ?? workspaceFolders[0] ?? path.dirname(filePath);
}

function isInside(folder: string, filePath: string): boolean {
  const relative = path.relative(fileKey(folder), fileKey(filePath));
  return relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
}

/** Reads `ink.mainFile`, preferring the open document. Throws an error made for the user. */
export function readMainFile(filePath: string, openText: OpenText): StorySource {
  try {
    return { filePath, text: readInk(filePath, openText) };
  } catch (e: any) {
    throw new Error(`Cannot read the file set in ink.mainFile: ${e.message}`);
  }
}

/** Reads a file, preferring the open document. */
export function readInk(filePath: string, openText: OpenText): string {
  const text = openText(filePath);
  if (text !== undefined) return text;
  try {
    return fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  } catch (e: any) {
    if (e?.code === "ENOENT") throw new Error(`File not found: ${filePath}`);
    if (e?.code === "EISDIR") throw new Error(`This is a folder: ${filePath}`);
    throw e;
  }
}

export function compileStory(source: StorySource, openText: OpenText): CompiledStory {
  const { Compiler, CompilerOptions } = require("inkjs/compiler/Compiler");
  const { filePath } = source;
  const rootDir = filePath && path.dirname(filePath);
  const resolve = (name: string) => (rootDir ? path.resolve(rootDir, name) : name);

  const files = filePath ? [filePath] : [];
  const includedBy = new Map<string, string>();
  const fileHandler = {
    ResolveInkFilename: resolve,
    LoadInkFileContents: (fullPath: string, parent?: string | null) => {
      if (!filePath) throw new Error("Save this file first to use INCLUDE.");
      if (!files.some((f) => fileKey(f) === fileKey(fullPath))) {
        files.push(fullPath);
        includedBy.set(fileKey(fullPath), resolve(parent!));
      }
      return readInk(fullPath, openText);
    },
  };

  const compiler = new Compiler(
    source.text,
    new CompilerOptions(
      filePath ? path.basename(filePath) : null,
      [],
      false,
      null,
      fileHandler
    )
  );

  let story: any = null;
  let crash: string | undefined;
  try {
    story = compiler.Compile();
  } catch (e: any) {
    // With errors in the list, this only says "Compilation failed."
    if (compiler.errors.length === 0) crash = e?.message || String(e);
  }

  const parse = (text: string, severity: StoryMessage["severity"]) =>
    parseMessage(text, severity, filePath, resolve);
  return {
    story,
    messages: [
      ...compiler.errors.map((text: string) => parse(text, "error")),
      ...(crash ? [parse(crash, "error")] : []),
      ...compiler.warnings.map((text: string) => parse(text, "warning")),
    ],
    files,
    includeLine(included) {
      let file = included;
      for (;;) {
        const parent = includedBy.get(fileKey(file));
        if (!parent || fileKey(parent) === fileKey(filePath!)) break;
        file = parent;
      }
      const line = source.text.split("\n").findIndex((text) => {
        const include = /^\s*INCLUDE\s+(.+?)\s*(?:\/\/.*)?$/.exec(text);
        return !!include && fileKey(resolve(include[1])) === fileKey(file);
      });
      return Math.max(0, line);
    },
  };
}

/** Compiler messages look like `ERROR: 'parts/a.ink' line 5: text`; file and line are optional. */
function parseMessage(
  text: string,
  severity: StoryMessage["severity"],
  mainPath: string | undefined,
  resolve: (name: string) => string
): StoryMessage {
  const match = /^(?:(?:ERROR|WARNING): )?(?:(?:'(.+?)' )?line (\d+): )?([\s\S]*)$/.exec(text)!;
  return {
    filePath: match[1] && mainPath ? resolve(match[1]) : mainPath,
    line: match[2] ? parseInt(match[2], 10) - 1 : 0,
    message: match[3].replace(/\nError:\s*(?:Error: )?/, " "),
    severity,
  };
}

/** One readable text for all errors of a failed compilation. */
export function describeErrors(
  result: CompiledStory,
  source: StorySource,
  usesMainFile: boolean
): string {
  const errors = result.messages.filter((m) => m.severity === "error");
  const rootDir = source.filePath && path.dirname(source.filePath);
  const lines = errors.map((e) => `${describePlace(e, rootDir)}: ${e.message}`);
  if (!usesMainFile && errors.some((e) => /not found|Unresolved/i.test(e.message))) {
    lines.push(
      "If another file INCLUDEs this one, set ink.mainFile to the main .ink file."
    );
  }
  return lines.join("\n");
}

export function describePlace(message: StoryMessage, rootDir: string | undefined): string {
  const line = `line ${message.line + 1}`;
  if (!message.filePath || !rootDir) return line;
  const name = path.relative(rootDir, message.filePath).split(path.sep).join("/");
  return `${name}, ${line}`;
}
