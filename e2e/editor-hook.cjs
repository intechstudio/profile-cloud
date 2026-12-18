// Loaded into the desktop editor's main process with `-r`, before its own
// code. A test editor must leave the computer as it found it and reach
// nothing outside it:
//
// - It does not make itself the handler of grid-editor:// links, which the
//   installed editor owns.
// - It logs into its own user data, not the installed editor's log folder.
// - Its documents folder, where the package manager keeps packages, is in
//   its own user data, not the owner's Documents.
// - It opens no browser: shell.openExternal keeps the URL instead, for the
//   sign-in helper (Editor.openedUrls).
// - Requests to hosts outside this computer are refused: from Node in this
//   process and in utility processes (e2e/local-only.cjs), and from every
//   session, which covers the windows and net.fetch.

const { app, shell, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const LOCAL_ONLY = path.join(__dirname, "local-only.cjs");
const { LOCAL_HOSTS, refused } = require(LOCAL_ONLY);

app.setAsDefaultProtocolClient = () => true;

// The editor's own copy of electron-log, so this is the instance it logs with.
const log = require(
  require.resolve("electron-log", { paths: [process.env.E2E_GRID_EDITOR_DIR] }),
);
log.transports.file.resolvePath = () =>
  path.join(app.getPath("userData"), "logs", "main.log");

const documents = path.join(app.getPath("userData"), "documents");
fs.mkdirSync(documents, { recursive: true });
app.setPath("documents", documents);

const opened = [];
globalThis.__e2eOpened = opened;
shell.openExternal = async (url) => {
  opened.push(url);
};

// A utility process ignores --require in its execArgv (Electron 42); it
// does read NODE_OPTIONS from the env it is given.
const fork = utilityProcess.fork;
utilityProcess.fork = (modulePath, args, options) => {
  if (!Array.isArray(args)) [args, options] = [[], args];
  const env = { ...(options?.env ?? process.env) };
  env.NODE_OPTIONS =
    `${env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(LOCAL_ONLY)}`.trim();
  return fork.call(utilityProcess, modulePath, args, { ...options, env });
};

const NETWORK = new Set(["http:", "https:", "ws:", "wss:"]);
app.on("session-created", (session) => {
  session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    if (!NETWORK.has(url.protocol) || LOCAL_HOSTS.has(url.hostname)) {
      return callback({});
    }
    refused(details.url, "session");
    callback({ cancel: true });
  });
});
