import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** Writes a throwaway project to disk. The folder name has a space and Japanese on purpose. */
export function createProject(files: Record<string, string>) {
  const base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ink-project-"))
  );
  const root = path.join(base, "my story 物語");
  fs.mkdirSync(root);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return {
    root,
    file: (name: string) => path.join(root, name),
    remove: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}
