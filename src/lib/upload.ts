import { localConfigId } from "./configId.ts";

// Times are milliseconds since the epoch.
export type LocalFile = { id: string; cloudId?: string; modifiedAt: number };
// A cloud copy from the list, which never carries a soft-deleted one: a
// deleted copy does not count, and its file waits for Upload.
export type CloudCopy = {
  id: string;
  ownerId: string;
  modifiedAt: number;
};

// Whether backup uploads this file now. Only a file with a cloud copy of the
// signed-in user's own is kept up to date; any other file waits for the user
// to press Upload.
export function shouldUpload(
  file: LocalFile,
  cloudCopies: CloudCopy[],
  userId: string | undefined,
) {
  if (!userId) return false;
  const id = localConfigId(file);
  const copy = cloudCopies.find((c) => c.id === id && c.ownerId === userId);
  if (!copy) return false;
  // The cloud copy keeps whole milliseconds. A file time with a fraction
  // of a millisecond would otherwise look newer than its own upload forever.
  return Math.floor(file.modifiedAt) > copy.modifiedAt;
}

// The files backup uploads now, in order. An id that more than one file
// holds is skipped until only one holds it: neither file is the config.
export function filesToUpload<F extends LocalFile>(
  files: F[],
  cloudCopies: CloudCopy[],
  userId: string | undefined,
) {
  const holders = new Map<string, number>();
  for (const file of files) {
    const id = localConfigId(file);
    holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  return files.filter(
    (file) =>
      holders.get(localConfigId(file)) === 1 &&
      shouldUpload(file, cloudCopies, userId),
  );
}
