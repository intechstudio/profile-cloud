import { localConfigId } from "./configId.ts";

// Times are milliseconds since the epoch.
export type LocalFile = { id: string; cloudId?: string; modifiedAt: number };
export type CloudCopy = {
  id: string;
  ownerId: string;
  modifiedAt: number;
  deletedAt?: number | null;
};

// Whether backup uploads this file now. Only a file with a cloud copy of the
// signed-in user's own, not deleted, is kept up to date; any other file waits
// for the user to press Upload.
export function shouldUpload(
  file: LocalFile,
  cloudCopies: CloudCopy[],
  userId: string | undefined,
) {
  if (!userId) return false;
  const id = localConfigId(file);
  const copy = cloudCopies.find(
    (c) => c.id === id && c.ownerId === userId && !c.deletedAt,
  );
  if (!copy) return false;
  // The cloud copy keeps whole milliseconds. A file time with a fraction
  // of a millisecond would otherwise look newer than its own upload forever.
  return Math.floor(file.modifiedAt) > copy.modifiedAt;
}
