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
