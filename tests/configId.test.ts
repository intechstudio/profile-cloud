import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldUpload } from "../src/lib/backup.ts";
import {
  configId,
  localConfigId,
  needsConverting,
} from "../src/lib/configId.ts";

const me = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";
const someoneElse = "c4b8e2a7-61f0-4d3e-8f5a-0b9e7d2c1a44";
const firestoreId = "0aPmJ8sXkL2qRtVwYz3B";
const fileId = "f8087186-3f63-4410-b8b2-bcdeb18bdc30";

// The id functions

test("a Firestore id always gives the same UUID", () => {
  // Pinned: if this changes, every migrated id and old link breaks.
  assert.equal(configId(firestoreId), "2c112309-3c83-5ba0-b90b-c98dbf91bf64");
});

test("a UUID of any version is kept as it is", () => {
  for (const id of [
    fileId,
    "0190f3a2-7b1c-7def-8abc-0123456789ab", // v7
    "F8087186-3F63-4410-B8B2-BCDEB18BDC30",
    "00000000-0000-0000-0000-000000000000",
  ]) {
    assert.equal(needsConverting(id), false, id);
    assert.equal(configId(id), id);
  }
});

test("anything that is not a UUID needs converting", () => {
  for (const id of [
    firestoreId,
    "",
    "f8087186-3f63-4410-b8b2-bcdeb18bdc3", // one character short
    "f80871863f634410b8b2bcdeb18bdc30", // no hyphens
    `{${fileId}}`,
  ]) {
    assert.equal(needsConverting(id), true, id);
  }
});

test("a converted id is a UUID and is not converted again", () => {
  const id = configId(firestoreId);
  assert.equal(needsConverting(id), false);
  assert.equal(configId(id), id);
});

test("Firestore ids that differ only in case give different UUIDs", () => {
  assert.notEqual(configId("abcDEF"), configId("ABCdef"));
});

test("a file without cloudId goes by its own id", () => {
  assert.equal(localConfigId({ id: fileId }), fileId);
  assert.equal(localConfigId({ id: fileId, cloudId: "" }), fileId);
});

// The cases of section 4.2 of the migration plan

test("first upload: the cloud copy gets the file's id", () => {
  assert.equal(localConfigId({ id: fileId }), fileId);
});

test("uploaded again: the same id, so the cloud copy is replaced", () => {
  const copy = { id: fileId, ownerId: me, modifiedAt: 1000 };
  const edited = { id: fileId, modifiedAt: 2000 };
  assert.equal(localConfigId(edited), copy.id);
  assert.equal(shouldUpload(edited, [copy], me), true);
});

test("uploaded after its cloud copy was deleted: the same id comes back, and only through Upload", () => {
  const deleted = {
    id: fileId,
    ownerId: me,
    modifiedAt: 1000,
    deletedAt: 1500,
  };
  const file = { id: fileId, modifiedAt: 2000 };
  assert.equal(localConfigId(file), deleted.id);
  assert.equal(shouldUpload(file, [deleted], me), false);
});

test("a file whose id is someone else's cloud config is not backed up", () => {
  // The server refuses such an upload; the client then gives the file a new id.
  const theirs = { id: fileId, ownerId: someoneElse, modifiedAt: 1000 };
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 2000 }, [theirs], me),
    false,
  );
});

test("one's own cloud config on a second computer lines up with its cloud copy", () => {
  const copy = { id: fileId, ownerId: me, modifiedAt: 1000 };
  const fetched = { id: copy.id, modifiedAt: copy.modifiedAt };
  assert.equal(localConfigId(fetched), copy.id);
  assert.equal(shouldUpload(fetched, [copy], me), false);
  assert.equal(
    shouldUpload({ ...fetched, modifiedAt: 2000 }, [copy], me),
    true,
  );
});

test("someone else's imported config is a new file, not tied to the original", () => {
  const original = { id: fileId, ownerId: someoneElse, modifiedAt: 1000 };
  const first = { id: crypto.randomUUID(), modifiedAt: 2000 };
  const second = { id: crypto.randomUUID(), modifiedAt: 2000 };
  assert.notEqual(localConfigId(first), original.id);
  assert.notEqual(localConfigId(first), localConfigId(second));
  assert.equal(shouldUpload(first, [original], me), false);
});

test("a file with an old cloudId lines up with its migrated cloud copy", () => {
  const migrated = { id: configId(firestoreId), ownerId: me, modifiedAt: 1000 };
  const file = { id: fileId, cloudId: firestoreId, modifiedAt: 1001 };
  assert.equal(localConfigId(file), migrated.id);
  // The file is always a moment newer than the migrated copy: uploaded once.
  assert.equal(shouldUpload(file, [migrated], me), true);
  assert.equal(
    shouldUpload(file, [{ ...migrated, modifiedAt: 1001 }], me),
    false,
  );
});

test("a file with an old cloudId and no cloud copy is a local file under the computed id", () => {
  const file = { id: fileId, cloudId: firestoreId, modifiedAt: 1000 };
  assert.equal(localConfigId(file), configId(firestoreId));
  assert.equal(shouldUpload(file, [], me), false);
});

test("an old link opens the migrated config", () => {
  const idFromLink = new URL(
    `grid-editor://?config-link=${firestoreId}`,
  ).searchParams.get("config-link")!;
  const idFromMigration = configId(firestoreId);
  assert.equal(configId(idFromLink), idFromMigration);
});
