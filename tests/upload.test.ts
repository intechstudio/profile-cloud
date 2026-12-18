import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filesToUpload,
  shouldUpload,
  type CloudCopy,
} from "../src/lib/upload.ts";
import { configId } from "../src/lib/configId.ts";

const me = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";
const someoneElse = "c4b8e2a7-61f0-4d3e-8f5a-0b9e7d2c1a44";
const fileId = "f8087186-3f63-4410-b8b2-bcdeb18bdc30";

function myCopy(modifiedAt: number, deletedAt?: number): CloudCopy {
  return { id: fileId, ownerId: me, modifiedAt, deletedAt };
}

// The rows of the actions table in section 4.9 of the migration plan that
// backup decides. The rows it has no part in (editing a cloud-only config,
// deleting the file, loading onto a module) touch no file upload.

test("create, signed in: the new cloud copy is not uploaded again", () => {
  const file = { id: fileId, modifiedAt: 1000 };
  assert.equal(shouldUpload(file, [myCopy(1000)], me), false);
});

test("create, signed out: the file stays local until Upload, also after sign-in", () => {
  const file = { id: fileId, modifiedAt: 1000 };
  assert.equal(shouldUpload(file, [], undefined), false);
  assert.equal(shouldUpload(file, [], me), false);
});

test("edit, rename or overwrite from a module: a newer file is uploaded", () => {
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 2000 }, [myCopy(1000)], me),
    true,
  );
});

test("a file that is not newer than its cloud copy is not uploaded", () => {
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 1000 }, [myCopy(1000)], me),
    false,
  );
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 500 }, [myCopy(1000)], me),
    false,
  );
});

test("signed out, nothing is uploaded; the edits go up after the next sign-in", () => {
  const file = { id: fileId, modifiedAt: 2000 };
  assert.equal(shouldUpload(file, [myCopy(1000)], undefined), false);
  assert.equal(shouldUpload(file, [myCopy(1000)], ""), false);
  assert.equal(shouldUpload(file, [myCopy(1000)], me), true);
});

test("a file time with a fraction of a millisecond does not count as newer than its own upload", () => {
  const file = { id: fileId, modifiedAt: 1000.6 };
  assert.equal(shouldUpload(file, [myCopy(1000)], me), false);
});

test("import someone else's config: the new file is not uploaded", () => {
  const original = { id: fileId, ownerId: someoneElse, modifiedAt: 1000 };
  const imported = { id: crypto.randomUUID(), modifiedAt: 2000 };
  assert.equal(shouldUpload(imported, [original], me), false);
});

test("get the cloud version: written with the copy's time, not uploaded back", () => {
  const copy = myCopy(1000);
  assert.equal(
    shouldUpload({ id: copy.id, modifiedAt: copy.modifiedAt }, [copy], me),
    false,
  );
});

test("delete in the panel: a file left on another computer is not uploaded again", () => {
  const file = { id: fileId, modifiedAt: 3000 };
  assert.equal(shouldUpload(file, [myCopy(1000, 2000)], me), false);
});

test("only the cloud copy with the file's id counts", () => {
  const other = { ...myCopy(1000), id: crypto.randomUUID() };
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 2000 }, [other], me),
    false,
  );
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 2000 }, [other, myCopy(1000)], me),
    true,
  );
});

// The id cases of section 4.2 that backup decides.

test("a file whose id is someone else's cloud config is not backed up", () => {
  const theirs = { id: fileId, ownerId: someoneElse, modifiedAt: 1000 };
  assert.equal(
    shouldUpload({ id: fileId, modifiedAt: 2000 }, [theirs], me),
    false,
  );
});

test("a file with an old cloudId is backed up to its migrated cloud copy", () => {
  const firestoreId = "0aPmJ8sXkL2qRtVwYz3B";
  const migrated = { id: configId(firestoreId), ownerId: me, modifiedAt: 1000 };
  const file = { id: fileId, cloudId: firestoreId, modifiedAt: 1001 };
  // The file is always a moment newer than the migrated copy: uploaded once.
  assert.equal(shouldUpload(file, [migrated], me), true);
  assert.equal(
    shouldUpload({ ...file, modifiedAt: 1000 }, [migrated], me),
    false,
  );
});

test("a file with an uppercase id matches its cloud copy", () => {
  const file = { id: fileId.toUpperCase(), modifiedAt: 2000 };
  assert.equal(shouldUpload(file, [myCopy(1000)], me), true);
});

test("two files with one id: neither is backed up until only one holds it", () => {
  const original = { id: fileId, modifiedAt: 2000 };
  const duplicate = { id: fileId.toUpperCase(), modifiedAt: 3000 };
  assert.deepEqual(
    filesToUpload([original, duplicate], [myCopy(1000)], me),
    [],
  );
  assert.deepEqual(filesToUpload([original], [myCopy(1000)], me), [original]);
});
