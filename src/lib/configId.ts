import { v5 as uuidv5 } from "uuid";

// Every migrated config id and every old link is computed under this value.
// Changing it breaks all of them.
export const FIRESTORE_ID_NAMESPACE = "311806c1-ca06-4c67-8722-9f201eb17a23";

// Any UUID version. The uuid package's validate() rejects versions above 5,
// so a v7 id would wrongly count as a Firestore id.
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function needsConverting(id: string) {
  return !UUID_SHAPE.test(id);
}

// The id a config goes by in Profile Cloud: a UUID in lowercase, as Postgres
// returns it, or a UUID v5 for an old Firestore id. The migration script, the
// server and the client all use this, so they agree without a lookup table.
export function configId(id: string) {
  return needsConverting(id)
    ? uuidv5(id, FIRESTORE_ID_NAMESPACE)
    : id.toLowerCase();
}

// A local file that still carries a cloudId goes by its migrated cloud
// copy's id until it is saved again.
export function localConfigId(file: { id: string; cloudId?: string }) {
  return configId(file.cloudId || file.id);
}
