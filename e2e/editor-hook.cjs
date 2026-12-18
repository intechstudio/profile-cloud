// Loaded into the desktop editor's main process with `-r`, before its own
// code. A test editor must leave the computer as it found it: it does not
// make itself the handler of grid-editor:// links, which the installed
// editor owns, and it logs into its own user data, not the installed
// editor's log folder.

const { app } = require("electron");
const path = require("node:path");

app.setAsDefaultProtocolClient = () => true;

// The editor's own copy of electron-log, so this is the instance it logs with.
const log = require(
  require.resolve("electron-log", { paths: [process.env.E2E_GRID_EDITOR_DIR] }),
);
log.transports.file.resolvePath = () =>
  path.join(app.getPath("userData"), "logs", "main.log");
