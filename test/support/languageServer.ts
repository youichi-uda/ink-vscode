// Talks to the bundled language server the way VS Code does, over JSON-RPC.
import { spawn } from "child_process";
import * as path from "path";
import { pathToFileURL } from "url";
import {
  createProtocolConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-languageserver/node";

export async function startServer(
  root: string,
  settings: Record<string, unknown>,
  folderNames: string[] = ["."]
) {
  const child = spawn(process.execPath, [process.env.INK_SERVER!, "--stdio"], {
    // Not the project folder: the server must not depend on where it was started.
    cwd: __dirname,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const connection = createProtocolConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin)
  );
  const uri = (file: string) => pathToFileURL(file).href;
  const folders = folderNames.map((name) => ({ uri: uri(path.join(root, name)), name }));
  const published = new Map<string, any[]>();

  connection.onRequest("workspace/configuration", (params: any) =>
    params.items.map((item: any) => (item.section === "ink" ? settings : null))
  );
  connection.onRequest("workspace/workspaceFolders", () => folders);
  connection.onRequest("client/registerCapability", () => null);
  connection.onNotification("textDocument/publishDiagnostics", (params: any) => {
    published.set(params.uri, params.diagnostics);
  });
  connection.listen();

  await connection.sendRequest("initialize", {
    processId: process.pid,
    rootUri: uri(root),
    workspaceFolders: folders,
    capabilities: { workspace: { configuration: true, workspaceFolders: true } },
  });
  await connection.sendNotification("initialized", {});

  return {
    settings,
    uri,
    request: (method: string, params?: any): Promise<any> =>
      connection.sendRequest(method, params),
    notify: (method: string, params?: any) =>
      connection.sendNotification(method, params),
    open: (file: string, text: string) =>
      connection.sendNotification("textDocument/didOpen", {
        textDocument: { uri: uri(file), languageId: "ink", version: 1, text },
      }),
    change: (file: string, text: string, version = 2) =>
      connection.sendNotification("textDocument/didChange", {
        textDocument: { uri: uri(file), version },
        contentChanges: [{ text }],
      }),
    close: (file: string) =>
      connection.sendNotification("textDocument/didClose", {
        textDocument: { uri: uri(file) },
      }),
    /** Diagnostics for a file once they satisfy the check (or the latest after 3 s). */
    async diagnostics(file: string, check: (list: any[]) => boolean = () => true) {
      const end = Date.now() + 3000;
      for (;;) {
        const list = published.get(uri(file));
        if ((list && check(list)) || Date.now() > end) return list;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    async stop() {
      await connection.sendRequest("shutdown");
      await connection.sendNotification("exit");
      connection.dispose();
      child.kill();
    },
  };
}
