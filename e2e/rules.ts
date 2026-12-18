// Rules of the local folder and the cloud (plan, section 4.9) that the
// client does not follow yet. The scenarios are written against the plan; a
// step that checks one of these rules is skipped while the rule is listed
// here, with the rule in its annotation. Once a rule is built, remove it from
// NOT_BUILT and its steps run. To try rules before that, name them:
// E2E_RULES=backupByFileTime,duplicateIds runs their steps too, and
// E2E_RULES=all runs every step.

import type { TestStepInfo } from "@playwright/test";

export const RULES = {
  unreadableFile:
    "a file the element cannot use, such as one without an id, is skipped and named in a message, and the others load",
  backupByFileTime:
    "backup: while signed in, a file with a cloud copy of the user's own is uploaded when its modified time is later than the copy's, at start, at sign-in, when the folder changes and on Refresh, and the copy keeps the file's time",
  cloudVersionTime:
    "get the cloud version: the file is written with the cloud copy's id and time (setFileModifiedAt)",
  uploadCopyForOthersId:
    "Upload of a file whose id is someone else's writes a copy with a new id next to it and uploads the copy; the original stays as it was",
  duplicateIds:
    "two files with one id: an error in the log names both, and backup skips that id while more than one file holds it",
  clearOnUserChange:
    "a change of user clears the previous user's config from the list, the detail card, the editor's overlay and the username field",
} as const;

export type Rule = keyof typeof RULES;

export const NOT_BUILT = new Set<Rule>([
  "unreadableFile",
  "backupByFileTime",
  "cloudVersionTime",
  "uploadCopyForOthersId",
  "duplicateIds",
  "clearOnUserChange",
]);

const tried = new Set((process.env.E2E_RULES ?? "").split(","));

// At the top of a step that checks a rule not built yet.
export function waitsFor(step: TestStepInfo, rule: Rule) {
  const on = !NOT_BUILT.has(rule) || tried.has("all") || tried.has(rule);
  step.skip(!on, `waits for the rule: ${RULES[rule]}`);
}
