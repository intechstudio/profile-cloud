// Loaded with --require into the test editor's main process and into each
// of its utility processes (e2e/editor-hook.cjs adds it to both). Every
// connection Node opens goes through net.Socket's connect: node-fetch, http,
// https, WebSockets and fetch alike. One to a host outside this computer
// fails as if the network were down, and is printed to stderr, where the
// fixture collects it (Editor.blocked).

const net = require("node:net");

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function refused(what, where) {
  process.stderr.write(`[e2e] refused ${what} (${where})\n`);
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect and tls.connect pass their arguments on as one array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    typeof first === "object" && first !== null
      ? first
      : {
          port: first,
          host: typeof args[1] === "string" ? args[1] : undefined,
        };
  if (options.path || LOCAL_HOSTS.has(options.host ?? "localhost")) {
    return connect.apply(this, args);
  }
  const address = `${options.host}:${options.port}`;
  refused(address, process.type ?? "node");
  const error = Object.assign(
    new Error(`connect ENETUNREACH ${address}, outside this computer`),
    { code: "ENETUNREACH" },
  );
  process.nextTick(() => this.destroy(error));
  return this;
};

module.exports = { LOCAL_HOSTS, refused };
