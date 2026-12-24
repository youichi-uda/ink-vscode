// The few parts of the "vscode" module the webview panels use, without VS Code.
import * as path from "path";
import { pathToFileURL, fileURLToPath } from "url";

export class Uri {
  constructor(
    readonly scheme: string,
    readonly fsPath: string,
    private readonly text: string
  ) {}
  static file(fsPath: string) {
    return new Uri("file", fsPath, pathToFileURL(fsPath).href);
  }
  static parse(text: string) {
    return text.startsWith("file:")
      ? new Uri("file", fileURLToPath(text), text)
      : new Uri(text.split(":")[0], text.slice(text.indexOf(":") + 1), text);
  }
  toString() {
    return this.text;
  }
}

/** What the tests change. */
export const state = {
  settings: {} as Record<string, unknown>,
  folders: [] as string[],
  documents: [] as any[],
  panels: [] as any[],
  serializers: {} as Record<string, any>,
};

export function resetState() {
  state.settings = {};
  state.folders = [];
  state.documents = [];
  state.panels = [];
  state.serializers = {};
}

export function openDocument(uri: Uri | string, text: string) {
  const target = typeof uri === "string" ? Uri.file(uri) : uri;
  const document = {
    uri: target,
    languageId: "ink",
    text,
    getText: () => document.text,
  };
  state.documents.push(document);
  return document;
}

export enum ViewColumn {
  Beside = -2,
  One = 1,
}

const disposable = { dispose() {} };

export const workspace = {
  get textDocuments() {
    return state.documents;
  },
  get workspaceFolders() {
    return state.folders.map((folder) => ({ uri: Uri.file(folder) }));
  },
  getWorkspaceFolder(uri: Uri) {
    const folder = state.folders.find(
      (f) => !path.relative(f, uri.fsPath).startsWith("..")
    );
    return folder ? { uri: Uri.file(folder) } : undefined;
  },
  getConfiguration: () => ({
    get: (name: string, fallback: unknown) => state.settings[name] ?? fallback,
  }),
  async openTextDocument(uri: Uri) {
    const found = state.documents.find((d) => d.uri.toString() === uri.toString());
    if (!found) throw new Error("not open: " + uri);
    return found;
  },
  onDidSaveTextDocument: () => disposable,
};

export const window = {
  registerWebviewPanelSerializer(viewType: string, serializer: any) {
    state.serializers[viewType] = serializer;
    return disposable;
  },
  createWebviewPanel(viewType: string) {
    const panel = {
      viewType,
      messages: [] as any[],
      receive: undefined as undefined | ((message: any) => void),
      close: undefined as undefined | (() => void),
      reveal() {},
      dispose() {},
      onDidDispose(listener: () => void) {
        panel.close = listener;
        return disposable;
      },
      webview: {
        html: "",
        options: {},
        postMessage(message: any) {
          panel.messages.push(message);
          return Promise.resolve(true);
        },
        onDidReceiveMessage(listener: (message: any) => void) {
          panel.receive = listener;
          return disposable;
        },
      },
    };
    state.panels.push(panel);
    return panel;
  },
};
