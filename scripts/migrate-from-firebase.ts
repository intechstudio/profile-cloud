// Copies Profile Cloud from Firebase into Postgres. Dry run unless --commit
// is passed. Reads Firebase with the operator's gcloud login, or with
// --from a folder of the same data as JSON files; never writes to Firebase.
// Prints counts and ids only; --report writes the full lists. --save writes
// what it read into a folder that --from reads, and stops there.
// Usage: see README, "Migration from Firebase".
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { connect, migrateDatabase } from "../src/lib/server/db.ts";
import { featuredUids, planMigration, type UidMap } from "./migration-plan.ts";
import {
  INCOMPLETE,
  NotASnapshot,
  readFirebase,
  readFromDir,
  reworkReferenced,
  saveToDir,
} from "./migration-read.ts";
import { isEmpty, NotEmpty, verify, writePlan } from "./migration-write.ts";

const MAX_LISTED = 20;

const { values: args } = parseArgs({
  options: {
    project: { type: "string" },
    bucket: { type: "string" },
    from: { type: "string" },
    "uid-map": { type: "string" },
    "legacy-provider": { type: "string", default: "oidc.is-auth" },
    provider: { type: "string", default: "oidc.keycloak" },
    database: { type: "string" },
    "image-base": {
      type: "string",
      default: "https://profile-cloud.intech.studio/v1/images",
    },
    commit: { type: "boolean", default: false },
    reset: { type: "boolean", default: false },
    "fetch-images": { type: "boolean", default: false },
    report: { type: "string" },
    save: { type: "string" },
  },
});

if (!args.from && !args.project) fail("--project or --from is required");
if (args.from && args.project) fail("--project and --from exclude each other");
if (args.save && (args.commit || args.report)) {
  fail("--save excludes --commit and --report");
}
if (args.save && existsSync(args.save) && readdirSync(args.save).length) {
  fail(`${args.save} is not empty`);
}
if (!args.save && !args["uid-map"]) fail("--uid-map is required");
if (args.commit && !args.database) fail("--commit needs --database");
const imageBase = args["image-base"].replace(/\/$/, "");
const bucket = args.bucket ?? `${args.project}.appspot.com`;

console.log(`Source: ${args.from ?? `Firebase project ${args.project}`}`);
if (args.save) {
  console.log(`Mode: save into ${args.save}, no plan and no database`);
  const readAt = new Date().toISOString();
  const saved = await saveToDir(await read(), args.save, {
    ...(args.from ? { from: args.from } : { project: args.project!, bucket }),
    readAt,
  }).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    if (existsSync(join(args.save!, INCOMPLETE))) {
      console.error(
        `${args.save} is incomplete: delete it before a new save; --from refuses it.`,
      );
    }
    process.exit(1);
  });
  console.log(`Saved to ${args.save}:`);
  for (const [name, n] of Object.entries(saved.counts)) {
    console.log(`  ${name}: ${n}`);
  }
  for (const name of saved.skipped) {
    console.log(`Skipped ${name} itself, a zero-byte folder placeholder`);
  }
  process.exit(0);
}
console.log(
  `Mode: ${args.commit ? `commit into ${target(args.database!)}${args.reset ? ", emptied first" : ""}` : "dry run, nothing is written"}`,
);

// A committed run checks the database before reading anything.
const db = args.commit ? connect(args.database!) : undefined;
if (db) {
  await migrateDatabase(db);
  if (!args.reset && !(await isEmpty(db))) {
    await db.$client.end();
    fail(new NotEmpty().message);
  }
}

const uidMap = readMap(args["uid-map"]!);
// The owners of the recommended and workflow configs, by Firebase uid. The
// client used to hold them in Configuration.json; now only the migration
// needs them, to set the featured column.
const featured = featuredUids(
  JSON.parse(readFileSync("scripts/featured-uids.json", "utf8")),
);
const source = await read();

const reworked = await reworkReferenced(source);
const plan = planMigration(source.data, uidMap, featured, reworked, {
  provider: args.provider,
  legacyProvider: args["legacy-provider"],
  imageBase,
});
printPlan();

let checks: Awaited<ReturnType<typeof verify>> = [];
let committed = false;
if (db && plan.blocking.length === 0) {
  await writePlan(db, plan, { reset: args.reset });
  committed = true;
  console.log("");
  console.log("Committed.");
  checks = await verify(db, plan, {
    imageBase,
    fetchUrls: args["fetch-images"],
  });
  console.log("");
  console.log("Verify:");
  for (const c of checks) {
    console.log(`  ${c.ok ? "ok    " : "FAILED"} ${c.name}: ${c.detail}`);
  }
  const passed = checks.every((c) => c.ok);
  console.log(`Verify: ${passed ? "passed" : "FAILED"}`);
} else if (db) {
  console.log("");
  console.log("Not committed: the problems above stop the run.");
}
await db?.$client.end();

if (args.report) {
  writeFileSync(
    args.report,
    JSON.stringify(
      {
        source: args.from ?? args.project,
        commit: args.commit,
        committed,
        blocking: plan.blocking,
        accounts: plan.accounts,
        usernames: plan.usernames,
        configs: plan.configsReport,
        featured: plan.featured,
        images: plan.imagesReport,
        users: plan.users.length,
        configsWritten: plan.configs.length,
        imagesWritten: plan.images.length,
        verify: checks,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Report: ${args.report}`);
}

const failed = plan.blocking.length > 0 || checks.some((c) => !c.ok);
process.exit(failed ? 1 : 0);

function read() {
  return args.from
    ? readFromDir(args.from).catch((e) =>
        e instanceof NotASnapshot ? fail(e.message) : Promise.reject(e),
      )
    : readFirebase({
        project: args.project!,
        bucket,
        accessToken: execFileSync("gcloud", ["auth", "print-access-token"], {
          encoding: "utf8",
        }).trim(),
      });
}

function printPlan() {
  const { accounts, usernames, configsReport: c, imagesReport: i } = plan;
  const leftOut = accounts.leftOut;
  const sum = (key: "configs" | "publicConfigs" | "images") =>
    leftOut.reduce((n, a) => n + a[key], 0);

  console.log("");
  console.log(`Accounts: ${accounts.total}`);
  console.log(
    `  mapped by their Keycloak identity: ${accounts.byKeycloak.length}`,
  );
  console.log(`  mapped through the uid map: ${accounts.byUidMap.length}`);
  console.log(
    `  Keycloak identity and uid map disagree (Keycloak wins): ${accounts.disagreements.length}`,
  );
  printList(
    accounts.disagreements.map(
      (d) => `${d.uid}: ${d.keycloak}, uid map ${d.uidMap}`,
    ),
  );
  console.log(`  without a Keycloak user, left out: ${leftOut.length}`);
  console.log(
    `    they own ${sum("configs")} configs (${sum("publicConfigs")} public), ${sum("images")} images, ${leftOut.filter((a) => a.username).length} usernames`,
  );
  printList(
    leftOut.map(
      (a) =>
        `${a.uid}: ${a.configs} configs, ${a.publicConfigs} public, ${a.images} images`,
    ),
  );
  console.log(`  merged into one user: ${accounts.merged.length} users`);
  printList(accounts.merged.map((m) => `${m.user}: ${m.accounts.join(", ")}`));
  console.log(`Users to write: ${plan.users.length}`);
  console.log(
    `  with a username: ${plan.users.filter((u) => u.username).length}`,
  );
  console.log(`Username conflicts: ${usernames.conflicts.length}`);
  printList(
    usernames.conflicts.map(
      (x) => `${x.user}: kept ${x.kept}'s, dropped ${x.dropped.join(", ")}`,
    ),
  );
  console.log(
    `Inconsistent username documents: ${usernames.inconsistent.length}`,
  );
  printList(usernames.inconsistent.map((x) => `${x.uid}: ${x.reason}`));

  console.log("");
  console.log(`Configs: ${c.total}, public ${c.public}`);
  console.log(`  full list: ${c.bytes} bytes`);
  if (c.largest) {
    console.log(`  largest: ${c.largest.bytes} bytes, ${c.largest.id}`);
  }
  console.log(`  access not [owner]: ${c.accessNotOwner.length}`);
  printList(c.accessNotOwner);
  console.log(
    `  owner has no account, left out: ${c.ownerWithoutAccount.length}`,
  );
  printList(c.ownerWithoutAccount);
  console.log(`  of left-out accounts: ${c.leftOut}`);
  console.log(`  cannot be read: ${c.unreadable.length}`);
  printList(c.unreadable.map((x) => `${x.id}: ${x.reason}`));
  console.log(`  type potentiometer, becomes potmeter: ${c.potentiometer}`);
  console.log(`  type VSN1, becomes VSN1L: ${c.vsn1}`);
  console.log(`Configs to write: ${plan.configs.length}`);

  console.log("");
  const mapped = plan.featured.filter((f) => f.user).length;
  console.log(`Featured uids: ${mapped} of ${plan.featured.length} map`);
  printList(plan.featured.filter((f) => !f.user).map((f) => f.uid));

  console.log("");
  console.log(`Image URLs in descriptions: ${i.urls}, ${i.referenced} images`);
  console.log(
    `Objects under config_images/: ${i.objects}, ${i.objectBytes} bytes`,
  );
  if (i.largestObject) {
    console.log(
      `  largest: ${i.largestObject.bytes} bytes, ${i.largestObject.name}`,
    );
  }
  console.log(`Images to write: ${plan.images.length}`);
  console.log(`  animated: ${i.animated.length}`);
  console.log(
    `  still over 500 KB after the rework, first frame only: ${i.firstFrameOnly.length}`,
  );
  printList(i.firstFrameOnly);
  console.log(`  not in Storage, URL kept: ${i.missing.length}`);
  printList(i.missing.map((m) => `${m.config}: ${m.object}`));
  console.log(`  cannot be reworked, URL kept: ${i.cannotRework.length}`);
  printList(i.cannotRework.map((x) => `${x.object}: ${x.reason}`));

  console.log("");
  console.log(`Problems that stop a committed run: ${plan.blocking.length}`);
  printList(plan.blocking);
}

function printList(lines: string[]) {
  for (const line of lines.slice(0, MAX_LISTED)) console.log(`    ${line}`);
  if (lines.length > MAX_LISTED) {
    console.log(`    ... and ${lines.length - MAX_LISTED} more, see --report`);
  }
}

// Host and database name of a connection URL, without the password.
function target(url: string) {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname}`;
  } catch {
    fail("--database is not a URL");
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function readMap(path: string): UidMap {
  const map = JSON.parse(readFileSync(path, "utf8"));
  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    fail(`${path}: expected an object of uid -> Keycloak id`);
  }
  for (const value of Object.values(map)) {
    if (typeof value !== "string" || !value) {
      fail(`${path}: every value must be a non-empty string`);
    }
  }
  return map;
}
