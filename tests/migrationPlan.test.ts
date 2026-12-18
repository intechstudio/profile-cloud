import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { configId } from "../src/lib/configId.ts";
import {
  featuredUids,
  planMigration,
  type FeaturedUid,
  type Plan,
} from "../scripts/migration-plan.ts";
import {
  readFromDir,
  reworkReferenced,
  type Source,
} from "../scripts/migration-read.ts";

// The migration plan on made-up Firebase data (tests/fixtures/firebase):
// who becomes a user, who is left out, and what their configs and images
// become.

const dir = "tests/fixtures/firebase";
const imageBase = "https://profile-cloud.intech.studio/v1/images";
const featured = featuredUids(
  JSON.parse(readFileSync("Configuration.json", "utf8")),
);
let source: Source;
let reworked: Awaited<ReturnType<typeof reworkReferenced>>;
let plan: Plan;

function planWith(featured: FeaturedUid[]) {
  return planMigration(
    source.data,
    JSON.parse(readFileSync(`${dir}/uid-map.json`, "utf8")),
    featured,
    reworked,
    { provider: "oidc.keycloak", legacyProvider: "oidc.is-auth", imageBase },
  );
}

before(async () => {
  source = await readFromDir(dir);
  reworked = await reworkReferenced(source);
  plan = planWith(featured);
});

const user = (id: string) => plan.users.find((u) => u.id === id);
const config = (firestoreId: string) =>
  plan.configs.find((c) => c.firestoreId === firestoreId);

test("an account with only the old identity is found through the uid map and keeps its username and configs", () => {
  assert.ok(plan.accounts.byUidMap.includes("bobUid"));
  assert.equal(user("b0b00000-0000-4000-8000-000000000001")?.username, "bob");
  assert.equal(
    config("Rg2sF6vNq8ZbHt4WxL7k")?.ownerId,
    "b0b00000-0000-4000-8000-000000000001",
  );
});

test("where the Keycloak identity and the uid map disagree, the Keycloak identity wins and it is reported", () => {
  assert.deepEqual(plan.accounts.disagreements, [
    {
      uid: "erinUid",
      keycloak: "e1000000-0000-4000-8000-000000000001",
      uidMap: "e2000000-0000-4000-8000-000000000002",
    },
  ]);
  assert.equal(
    config("Ea7yN4cRm9KgWq2ZsJ6t")?.ownerId,
    "e1000000-0000-4000-8000-000000000001",
  );
});

test("two accounts with one Keycloak id become one user with the older account's username", () => {
  const carol = "ca000000-0000-4000-8000-000000000001";
  assert.deepEqual(plan.accounts.merged, [
    { user: carol, accounts: ["carolOldUid", "carolNewUid"] },
  ]);
  assert.equal(user(carol)?.username, "carol");
  assert.deepEqual(plan.usernames.conflicts, [
    { user: carol, kept: "carolOldUid", dropped: ["carolNewUid"] },
  ]);
  assert.equal(config("Yd9pK1mVc3RfGs5TjQ8w")?.ownerId, carol);
  assert.equal(config("Wn4hB7xLt2PqMz6CkS9v")?.ownerId, carol);
});

test("an account without a Keycloak user is left out with its username, configs and images, and the report says what it owned", () => {
  assert.deepEqual(plan.accounts.leftOut, [
    {
      uid: "daveUid",
      username: true,
      configs: 2,
      publicConfigs: 1,
      images: 1,
    },
  ]);
  assert.equal(config("Ue6jZ2rYb8NwDf1HgP5m"), undefined);
  assert.equal(config("Sc1tM5gQk7XvJa3RhE4n"), undefined);
  assert.ok(!plan.users.some((u) => u.username === "dave"));
  assert.ok(!plan.images.some((i) => i.object.endsWith(".jpg")));
  // A config whose owner has no account at all is left out too.
  assert.deepEqual(plan.configsReport.ownerWithoutAccount, [
    "Gx3fH8wPn1LsTd6VbK2y",
  ]);
  assert.equal(plan.expected.firestoreConfigs, 11);
  assert.equal(plan.expected.leftOutConfigs, 3);
  assert.equal(plan.configs.length, 8);
});

test("configs get the id computed from their Firestore id, the old types are fixed and access is dropped", () => {
  const vsn1 = config("Kq3vT8nZp2LmXw7RcY4a")!;
  assert.equal(vsn1.id, configId("Kq3vT8nZp2LmXw7RcY4a"));
  assert.equal(vsn1.target, "VSN1L");
  assert.equal(config("Hb5nW1qJr9TsVx3MdF6e")?.target, "potmeter");
  assert.equal(plan.configsReport.vsn1, 1);
  assert.equal(plan.configsReport.potentiometer, 1);
  assert.ok(!("access" in vsn1));
  assert.deepEqual(plan.configsReport.accessNotOwner, ["Mt7rD3hXw5YjKp9BnC2f"]);
});

test("the five uids of Configuration.json are featured, and one that does not map stops the run", () => {
  assert.equal(plan.featured.length, 5);
  assert.ok(plan.featured.every((f) => f.user));
  assert.equal(
    user("f0000000-0000-4000-8000-000000000005")?.featured,
    "workflow",
  );
  assert.equal(plan.users.filter((u) => u.featured).length, 5);
  assert.deepEqual(plan.blocking, []);

  const unmapped = planWith([
    ...featured,
    { uid: "daveUid", featured: "recommended" },
  ]);
  assert.deepEqual(unmapped.blocking, [
    "featured uid daveUid has no Keycloak id",
  ]);
});

test("a description with two images, one animated, points at the copies under their own uuid", () => {
  const mixer = config("Pz8cL4kGy6NaQe2UvB1s")!;
  assert.match(
    mixer.description,
    new RegExp(
      `\\(${imageBase}/3f8a2c4d-1b6e-4f9a-a7d2-5c0e8b1f4a29\\)[\\s\\S]*\\(${imageBase}/6d1e9a7b-2c4f-4b8e-9f3a-7e5d1c0b2a84\\)`,
    ),
  );
  assert.ok(!mixer.description.includes("firebasestorage"));
  // The imported copy refers to the same image, which belongs to the owner
  // of the older config and is copied once.
  const shared = plan.images.filter(
    (i) => i.id === "3f8a2c4d-1b6e-4f9a-a7d2-5c0e8b1f4a29",
  );
  assert.equal(shared.length, 1);
  assert.equal(shared[0].ownerId, mixer.ownerId);
  assert.deepEqual(plan.imagesReport.animated.sort(), [
    "6d1e9a7b-2c4f-4b8e-9f3a-7e5d1c0b2a84.gif",
    "9b2f6c1e-4d7a-4e3b-8c5f-2a1d0e9f7b63.gif",
  ]);
});

test("an animation still over 500 KB after the rework keeps its first frame, and a missing image keeps its old URL; both are reported", () => {
  assert.deepEqual(plan.imagesReport.firstFrameOnly, [
    "9b2f6c1e-4d7a-4e3b-8c5f-2a1d0e9f7b63.gif",
  ]);
  const flash = plan.images.find((i) => i.object.startsWith("9b2f6c1e"))!;
  assert.ok(flash.data.length < 500 * 1024);
  assert.deepEqual(plan.imagesReport.missing, [
    {
      config: "Wn4hB7xLt2PqMz6CkS9v",
      object: "a4c8e2f6-0b1d-4c3e-9a7f-6e2b8d0c4f15.png",
    },
  ]);
  assert.match(
    config("Wn4hB7xLt2PqMz6CkS9v")!.description,
    /firebasestorage.*a4c8e2f6/,
  );
  assert.equal(plan.images.length, 3);
});
