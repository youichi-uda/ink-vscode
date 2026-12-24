/**
 * Decides which stories to compile after a change, and which file gets which
 * diagnostics.
 *
 * A story is the ink.mainFile with everything it INCLUDEs, or a single document
 * that is not part of a main story. Each story remembers its files, so a change
 * in any of them checks the story again.
 */

import * as path from "path";
import { pathToFileURL } from "url";
import { Diagnostic, DiagnosticSeverity, Range } from "vscode-languageserver/node";
import {
  CompiledStory,
  OpenText,
  StoryMessage,
  StorySource,
  compileStory,
  describePlace,
  fileKey,
  readMainFile,
  resolveMainFile,
} from "./storyCompiler";

export interface InkSettings {
  mainFile?: string;
  /** Paths of the workspace folders. */
  folders: string[];
}

/** What the checker needs from the language server. */
export interface CheckerHost {
  readSettings(): Promise<InkSettings>;
  toFilePath(uri: string): string | undefined;
  /** Text of an open document. */
  openText(uri: string): string | undefined;
  /** The text of all open documents, by path. */
  openTexts(): OpenText;
  knownUris(): string[];
  /** Warnings about knots that nothing leads to, by URI. */
  unreachableKnots(): Map<string, Diagnostic[]>;
  send(uri: string, diagnostics: Diagnostic[]): void;
  log(message: string): void;
}

interface Story {
  isMain: boolean;
  /** The main file, or the URI of the single document. */
  root: string;
  /** Every file it depends on, missing ones too. */
  files: Set<string>;
  diagnostics: Map<string, Diagnostic[]>;
  /** Why the main file cannot be read. The story waits for it to come back. */
  mainError?: string;
}

const DELAY_MS = 300;

/** Files are identified by `fileKey`, because one file can have several URI spellings. */
export class StoryChecker {
  private readonly stories = new Map<string, Story>();
  private readonly uris = new Map<string, string>();
  /** URIs that changed since the last check, latest last. */
  private changed = new Set<string>();
  private checkAll = false;
  private latestUri: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = Promise.resolve();

  constructor(private readonly host: CheckerHost) {}

  documentChanged(uri: string): void {
    this.latestUri = uri;
    this.schedule(uri);
  }

  documentClosed(uri: string): void {
    const key = this.keyOf(uri);
    if (this.stories.get(key)?.isMain === false) this.publish(this.replace(key, undefined));
    // Unsaved edits may have been thrown away
    this.fileChanged(uri);
  }

  /** A file that is not open was created, changed or deleted. */
  fileChanged(uri: string): void {
    const key = this.keyOf(uri);
    if ([...this.stories.values()].some((s) => s.files.has(key))) this.schedule(uri);
  }

  settingsChanged(): void {
    this.checkAll = true;
    this.schedule(this.latestUri);
  }

  private schedule(uri: string | undefined): void {
    if (uri) {
      this.changed.delete(uri);
      this.changed.add(uri);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.running = this.running
        .then(() => this.check())
        .catch((e) => this.host.log(String(e?.stack || e)));
    }, DELAY_MS);
  }

  private async check(): Promise<void> {
    const { mainFile, folders } = await this.host.readSettings();
    const changed = [...this.changed];
    const checkAll = this.checkAll;
    this.changed = new Set();
    this.checkAll = false;
    if (changed.length === 0 && !checkAll) return;

    const mainOf = (uri: string) => {
      const filePath = this.host.toFilePath(uri);
      return filePath && resolveMainFile(mainFile, filePath, folders);
    };
    const changedKeys = changed.map((uri) => this.keyOf(uri));
    const affected = [...this.stories.values()].filter(
      (story) => checkAll || changedKeys.some((key) => story.files.has(key))
    );

    // Main stories first: they decide which documents are checked on their own.
    // One that is compiled already only needs it again when a file of it changed.
    const isNew = (main: string) => {
      const story = this.stories.get(fileKey(main));
      return !story?.isMain || story.mainError !== undefined;
    };
    const singleRoots = affected.filter((s) => !s.isMain).map((s) => s.root);
    const mainPaths = checkAll
      ? [
          ...folders.map((folder) => resolveMainFile(mainFile, folder, folders)),
          ...this.host.knownUris().map(mainOf),
        ]
      : [
          ...affected.filter((s) => s.isMain).map((s) => s.root),
          ...[...changed, ...singleRoots].map(mainOf).filter((m) => m && isNew(m)),
        ];
    const mains = new Map<string, string>();
    for (const main of mainPaths) if (main) mains.set(fileKey(main), main);

    const openTexts = this.host.openTexts();
    const unreachable = new Map<string, Diagnostic[]>();
    for (const uri of this.host.knownUris()) this.uris.set(this.keyOf(uri), uri);
    for (const [uri, list] of this.host.unreachableKnots()) {
      unreachable.set(this.keyOf(uri), list);
    }

    const dirty = new Set<string>();
    const update = (key: string, story: Story | undefined) =>
      this.replace(key, story).forEach((file) => dirty.add(file));

    if (checkAll) {
      // The setting may have changed: forget main files that are not used any more
      for (const [key, story] of [...this.stories]) {
        if (story.isMain && !mains.has(key)) update(key, undefined);
      }
    }
    for (const [key, main] of mains) {
      try {
        update(key, this.checkMain(readMainFile(main, openTexts), openTexts, unreachable));
      } catch (e: any) {
        update(key, {
          isMain: true,
          root: main,
          files: new Set([key, ...(this.stories.get(key)?.files ?? [])]),
          diagnostics: new Map(),
          mainError: e.message,
        });
      }
    }

    // Single documents: those checked before that are affected, and the latest change
    // Any main story counts: workspace folders can share a file
    const isCovered = (uri: string) =>
      [...this.stories.values()].some(
        (s) => s.isMain && s.mainError === undefined && s.files.has(this.keyOf(uri))
      );
    const singles = new Set(singleRoots);
    const latest = changed
      .reverse()
      .find((uri) => this.host.openText(uri) !== undefined && !isCovered(uri));
    if (latest) singles.add(latest);
    for (const [key, story] of [...this.stories]) {
      if (!story.isMain && isCovered(story.root)) update(key, undefined);
    }
    for (const uri of singles) {
      const text = this.host.openText(uri);
      if (text === undefined || isCovered(uri)) continue;
      const main = mainOf(uri);
      const source = { text, filePath: this.host.toFilePath(uri) };
      const story = this.checkSingle(uri, source, openTexts, unreachable);
      const mainError = main && this.stories.get(fileKey(main))?.mainError;
      if (mainError) {
        story.files.add(fileKey(main));
        story.diagnostics
          .get(this.keyOf(uri))!
          .unshift(toDiagnostic({ line: 0, message: mainError, severity: "error" }));
      }
      update(this.keyOf(uri), story);
    }
    this.publish(dirty);
  }

  /** Every file of a main story gets its own messages. */
  private checkMain(
    source: StorySource,
    openTexts: OpenText,
    unreachable: Map<string, Diagnostic[]>
  ): Story {
    const result = compileStory(source, openTexts);
    const diagnostics = new Map<string, Diagnostic[]>();
    for (const file of result.files) {
      const key = fileKey(file);
      diagnostics.set(key, []);
      if (!this.uris.has(key)) this.uris.set(key, pathToFileURL(file).href);
    }
    for (const message of result.messages) {
      diagnostics.get(fileKey(message.filePath!))?.push(toDiagnostic(message));
    }
    for (const [key, list] of diagnostics) list.push(...(unreachable.get(key) ?? []));
    return {
      isMain: true,
      root: source.filePath!,
      files: new Set(diagnostics.keys()),
      diagnostics,
    };
  }

  /** A single document gets all messages, those of INCLUDEd files on the INCLUDE line. */
  private checkSingle(
    uri: string,
    source: StorySource,
    openTexts: OpenText,
    unreachable: Map<string, Diagnostic[]>
  ): Story {
    const key = this.keyOf(uri);
    this.uris.set(key, uri);
    const result = compileStory(source, openTexts);
    const own = result.messages.map((m) => toDiagnostic(moveToIncludeLine(m, source, result)));
    return {
      isMain: false,
      root: uri,
      files: new Set([key, ...result.files.map(fileKey)]),
      diagnostics: new Map([[key, [...own, ...(unreachable.get(key) ?? [])]]]),
    };
  }

  /** Returns the files whose diagnostics may differ now. */
  private replace(key: string, story: Story | undefined): string[] {
    const before = this.stories.get(key);
    if (story) this.stories.set(key, story);
    else this.stories.delete(key);
    return [...(before?.diagnostics.keys() ?? []), ...(story?.diagnostics.keys() ?? [])];
  }

  /** Two main stories can share a file, so a file shows the messages of all stories. */
  private publish(files: Iterable<string>): void {
    for (const key of files) {
      const unique = new Map<string, Diagnostic>();
      for (const story of this.stories.values()) {
        for (const d of story.diagnostics.get(key) ?? []) {
          unique.set(`${d.range.start.line}:${d.message}`, d);
        }
      }
      this.host.send(this.uris.get(key)!, [...unique.values()]);
    }
  }

  private keyOf(uri: string): string {
    const filePath = this.host.toFilePath(uri);
    return filePath ? fileKey(filePath) : uri;
  }
}

function moveToIncludeLine(
  message: StoryMessage,
  source: StorySource,
  result: CompiledStory
): StoryMessage {
  const { filePath } = message;
  if (!filePath || !source.filePath || fileKey(filePath) === fileKey(source.filePath)) {
    return message;
  }
  const place = describePlace(message, path.dirname(source.filePath));
  return {
    ...message,
    line: result.includeLine(filePath),
    message: `${place}: ${message.message}`,
  };
}

function toDiagnostic(message: StoryMessage): Diagnostic {
  return {
    range: Range.create(message.line, 0, message.line, 1000),
    message: message.message,
    severity:
      message.severity === "error"
        ? DiagnosticSeverity.Error
        : DiagnosticSeverity.Warning,
    source: "inkjs",
  };
}
