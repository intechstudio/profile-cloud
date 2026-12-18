// What a test sees of the editor's folder: every file below it, with its
// bytes, the id in its JSON and its modified time.

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface FolderFile {
  path: string; // relative to the folder, with forward slashes
  bytes: Buffer;
  sha256: string;
  modifiedMs: number;
  json?: Record<string, unknown>; // undefined when the file is not JSON
  id?: string;
}

export async function readFolder(folder: string): Promise<FolderFile[]> {
  const entries = await fs.readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const full = path.join(entry.parentPath, entry.name);
        const [bytes, stat] = await Promise.all([
          fs.readFile(full),
          fs.stat(full),
        ]);
        let json: Record<string, unknown> | undefined;
        try {
          json = JSON.parse(bytes.toString("utf8"));
        } catch {
          json = undefined;
        }
        return {
          path: path.relative(folder, full).split(path.sep).join("/"),
          bytes,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          modifiedMs: stat.mtimeMs,
          json,
          id: typeof json?.id === "string" ? json.id : undefined,
        };
      }),
  );
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

// Hash and time of every file: what "byte for byte the same, with the same
// times" compares.
export async function snapshotFolder(folder: string) {
  return Object.fromEntries(
    (await readFolder(folder)).map((file) => [
      file.path,
      { sha256: file.sha256, modifiedMs: file.modifiedMs },
    ]),
  );
}

// The editor keeps configs in <profile folder>/configs.
export function configsDir(folder: string) {
  return path.join(folder, "configs");
}

export async function readConfigs(folder: string) {
  return readFolder(configsDir(folder));
}

// A config file written from outside the editor, as an agent, a pendrive or
// a hand edit would. `time` sets its modified time (milliseconds).
export async function writeConfigFile(
  folder: string,
  fileName: string,
  content: Record<string, unknown> | string,
  time?: number,
) {
  const file = path.join(configsDir(folder), fileName);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    typeof content === "string" ? content : JSON.stringify(content, null, 4),
  );
  if (time !== undefined) await fs.utimes(file, time / 1000, time / 1000);
}

// The modified time a test compares: whole milliseconds, as the database and
// the client keep them.
export function fileTime(file: FolderFile) {
  return Math.floor(file.modifiedMs);
}
