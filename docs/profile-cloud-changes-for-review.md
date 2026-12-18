# Profile Cloud after the move off Firebase: what changes for users

Status: **a plan, written on 2026-11-26 and updated on 2026-12-07 and
2026-12-18. Nothing here is built yet.** This
sheet is for review. The full technical plan is
`docs/firebase-migration-plan.md`.

## In short

Profile Cloud moves from Google's Firebase to a server we run ourselves.
For a customer almost everything stays the same. We use the move to make
one area simpler: how the config files on a computer relate to their copies
in the cloud.

The idea behind the changes: **the files on the computer come first, the
cloud is an extra.** Saving and editing configs must work well with no
internet. The cloud is there to share a finished config and to get your
configs back on another computer.

## What stays the same

- Browsing the public configs and loading any of them onto a module without
  saving it as a file.
- Saving configs as files in the `grid-userdata/configs` folder.
- Uploading a config, making it public or private, copying its link.
- Usernames, descriptions and the images in them.
- Search: part of a name, type, folder or description, and `$` with part
  of an action block name.
- Usernames are case-sensitive, as today.
- With no internet, the panel still shows the "can't load Profile Cloud"
  screen with the "Load Offline" button.

## What changes

| Area | Today | After |
|---|---|---|
| The two small indicators on a config | They mix two things: where the config is, and which side is newer | They only say where the config is: on this computer, in your cloud, or both. Someone else's config with the same id does not light the cloud one. Both lit is the normal look of a backed-up config |
| Importing someone else's config | Your own copy as a file, and while signed in also in the cloud | Your own copy as a file only. Press Upload to put it in the cloud |
| Backup while signed in | A config's cloud copy is updated when you edit it in the editor | Same, and it now also catches files changed outside the editor, by hand or by a tool |
| Edits made while signed out | Stay on the computer until you press Upload | Go up by themselves after you sign in again |
| Deleting in the panel | The file and the cloud copy are removed for good | The file is removed for good, as today. The cloud copy is hidden and its link stops working, but it stays in our database |
| The cloud list | Updates live | A Refresh button. A dot on it tells you something changed |
| A broken file in the folder | Can make the whole local list disappear | That one file is skipped and named in a message; the rest load |
| Opening a config | Everything is downloaded up front | A config's content is fetched when you click it, so the list is lighter |
| Staying signed in | Until you sign out, or after 30 days of not opening the editor | Until you sign out, or after 6 months of not opening the editor |

## How backup works after the change

- **Signed in means backup is on. Signed out means nothing is sent.**
- **A config is in the cloud once you created it while signed in, or pressed
  Upload on it.** From then on its cloud copy follows the file.
- **Files that get into the folder another way stay on the computer** until
  you press Upload. That covers files copied from a pendrive and files
  created while signed out.
- **Offline, nothing gets in the way.** A config created while signed in
  but offline is saved to the computer; the editor's log says once that the
  upload failed, possibly offline, and the config stays on the computer
  until you press Upload. Backup of a config already in the cloud tries
  again at the next start, sign-in or Refresh, and says so once, not at
  every try. Upload pressed while offline reports the failure once.
- **Backup only uploads.** It never changes or deletes a file on a
  computer, and it never deletes anything in the cloud.
- **Deleting a file outside the editor does not delete the cloud copy.** The
  config then shows as "in the cloud only" and can be brought back.
- **Two computers:** nothing is merged. If the same config is edited on
  both, the one saved last ends up in the cloud. A file on one computer is
  never changed because of the other.
- **Getting your configs on a new computer:** sign in, and bring the ones
  you want into the folder.
- **Signing in with another account never changes the files on the
  computer.** Pressing Upload on a config that belongs to someone else
  saves a copy of it as a new file and puts the copy in your cloud; the
  original file stays as it was.
- **A config file duplicated in the file system** (for example copied in
  Finder) is not backed up while both copies exist. Saving one of them in
  the editor makes it a config of its own, which goes to the cloud right
  away if you are signed in; the other keeps the cloud copy.
  Nothing renames or splits a file by itself.

## What to expect at the release

- **Profile Cloud will be unavailable for a while,** possibly hours, while
  the data is moved. Configs on the computer keep working during that time.
- **Every desktop user has to update Grid Editor.** Older editors lose the
  Profile Cloud panel and show a notice to update. The panel is where local
  configs are listed, saved and loaded, so those are gone from an older
  editor too until it is updated. The files stay on the computer untouched
  and come back with the update.
- **Old config links keep working** in the new editor.
- **The old web addresses (`profile-cloud.web.app`) stop working.** The new
  address is `profile-cloud.intech.studio`.
- **On the first start after the update, the editor uploads each backed-up
  config once.** Nothing changes for the user; it is a side effect of the
  move.
- **About 20 old accounts are not moved over,** because they have no
  account in our new sign-in system. Their configs, public ones included,
  are not in the new Profile Cloud. We see the exact list before the move.

## Limits we accept

- **No sign on a config says "this one is not up to date".** The only
  signal is the cloud indicator being off for a config that was never
  uploaded.
- **A file that was emptied or broken replaces its cloud copy** if it is the
  newer one. The file is treated as the truth.
- **A half-finished edit of a public config reaches the cloud** like any
  other edit.
- **A deleted config has no restore button.** It can be brought back by
  hand from the database.
- **No version history.**

## Questions for the reviewer

1. Is "signed in means backed up, for configs that are already in the
   cloud" easy enough to explain to a customer?
2. Files copied in from a pendrive are not backed up until Upload is
   pressed. Is that what customers would expect?
3. Do the two indicators make sense without any "newer" or "synced" state?
4. Is there something customers do with Profile Cloud today that this sheet
   does not mention?
5. What should the update notice say to someone on an older editor?
