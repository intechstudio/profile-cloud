import assert from "node:assert/strict";
import { test } from "node:test";
import {
  configId,
  localConfigId,
  needsConverting,
} from "../src/lib/configId.ts";

const firestoreId = "0aPmJ8sXkL2qRtVwYz3B";
const fileId = "f8087186-3f63-4410-b8b2-bcdeb18bdc30";

test("a Firestore id always gives the same UUID", () => {
  // Pinned: if this changes, every migrated id and old link breaks.
  assert.equal(configId(firestoreId), "2c112309-3c83-5ba0-b90b-c98dbf91bf64");
});

test("a UUID of any version is kept, in lowercase", () => {
  for (const id of [
    fileId,
    "0190f3a2-7b1c-7def-8abc-0123456789ab", // v7
    "00000000-0000-0000-0000-000000000000",
  ]) {
    assert.equal(needsConverting(id), false, id);
    assert.equal(configId(id), id);
  }
  const upper = fileId.toUpperCase();
  assert.equal(needsConverting(upper), false);
  assert.equal(configId(upper), fileId);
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

test("a file with an old cloudId goes by the computed id", () => {
  assert.equal(
    localConfigId({ id: fileId, cloudId: firestoreId }),
    configId(firestoreId),
  );
});
