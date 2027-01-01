const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { pathToFileURL } = require("url");

const origCreate = http.createServer.bind(http);

// Per-process secret proving x-9r-real-ip was stamped below rather than sent by the client.
// A bare `next start` / `next dev` never loads this file, so it cannot produce a matching
// header even though the env var is inherited by child processes. Named like x-9r-cli-token
// so the request-detail header sanitizer redacts it too.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;

// Dedicated per-process secret for Go sidecar internal bridge routes (/api/internal/go-*).
// Inherited by the Go child process via env; never stamped onto incoming HTTP requests.
const GO_INTERNAL_SECRET = crypto.randomBytes(32).toString("hex");
process.env.GO_INTERNAL_SECRET = GO_INTERNAL_SECRET;

let backgroundRefreshStarted = false;
let goSidecarConfig = null;
let goSidecarStarted = false;
let goChild = null;
let goRestartTimer = null;
let goShuttingDown = false;
let goCleanupRegistered = false;

function stopGoSidecar() {
  goShuttingDown = true;
  if (goRestartTimer) {
    clearTimeout(goRestartTimer);
    goRestartTimer = null;
  }
  if (goChild && !goChild.killed) {
    try {
      goChild.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

function handleGoShutdownSignal(signal) {
  stopGoSidecar();
  // If no other handler (e.g. Next.js standalone) is listening for this signal,
  // exit cleanly so the process doesn't hang with the Go sidecar dead.
  if (process.listenerCount(signal) === 0) {
    process.exit(0);
  }
}

function startGoSidecar(server) {
  if (!goSidecarConfig || goSidecarStarted) return;
  goSidecarStarted = true;

  const addr = server && typeof server.address === "function" ? server.address() : null;
  const actualInternalPort =
    addr && typeof addr === "object" && addr.port ? addr.port : goSidecarConfig.internalPort;
  const { goBinPath, publicHost, publicPort } = goSidecarConfig;
  const formattedHost =
    publicHost.includes(":") && !publicHost.startsWith("[") ? `[${publicHost}]` : publicHost;
  const listenAddr = `${formattedHost}:${publicPort}`;
  const upstreamUrl = `http://127.0.0.1:${actualInternalPort}`;

  if (!goCleanupRegistered) {
    goCleanupRegistered = true;
    process.once("SIGINT", () => handleGoShutdownSignal("SIGINT"));
    process.once("SIGTERM", () => handleGoShutdownSignal("SIGTERM"));
    process.once("exit", stopGoSidecar);
  }

  const scheduleRestart = (reason) => {
    if (goShuttingDown || goRestartTimer) return;
    console.warn(`[GoSidecar] Exited unexpectedly (${reason}); restarting in 1s...`);
    goRestartTimer = setTimeout(() => {
      goRestartTimer = null;
      if (!goShuttingDown) spawnGo();
    }, 1000);
    if (typeof goRestartTimer.unref === "function") {
      goRestartTimer.unref();
    }
  };

  const spawnGo = () => {
    if (goShuttingDown) return;
    const child = spawn(goBinPath, [], {
      env: {
        ...process.env,
        GO_LISTEN_ADDR: listenAddr,
        GO_UPSTREAM_URL: upstreamUrl,
      },
      stdio: "inherit",
    });
    goChild = child;

    child.on("error", (err) => {
      if (goChild === child) goChild = null;
      console.error("[GoSidecar] Spawn error:", err && err.message ? err.message : err);
      scheduleRestart(err && err.message ? err.message : "spawn error");
    });

    child.on("exit", (code, signal) => {
      if (goChild === child) goChild = null;
      scheduleRestart(signal ? `signal ${signal}` : `code ${code}`);
    });
  };

  spawnGo();
}

function configureGoSidecarIfEnabled() {
  const goBinName = process.platform === "win32" ? "9r-go-router.exe" : "9r-go-router";
  const goBinPath = path.join(__dirname, "bin", goBinName);
  if (process.env.GO_ROUTER_ENABLED === "false" || !fs.existsSync(goBinPath)) {
    return;
  }

  const args = process.argv.slice(2);
  let cliPort = null;
  let cliHost = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "-p" || arg === "--port") && i + 1 < args.length) {
      cliPort = args[i + 1];
      i++;
    } else if (arg.startsWith("--port=")) {
      cliPort = arg.slice("--port=".length);
    } else if (arg.startsWith("-p=")) {
      cliPort = arg.slice("-p=".length);
    } else if ((arg === "-H" || arg === "--hostname") && i + 1 < args.length) {
      cliHost = args[i + 1];
      i++;
    } else if (arg.startsWith("--hostname=")) {
      cliHost = arg.slice("--hostname=".length);
    } else if (arg.startsWith("-H=")) {
      cliHost = arg.slice("-H=".length);
    }
  }

  const publicPortStr = String(cliPort || process.env.PORT || "20127");
  const publicHost = String(cliHost || process.env.HOSTNAME || "0.0.0.0");
  const publicPortNum = Number.parseInt(publicPortStr, 10);
  const resolvedPublicPort =
    Number.isInteger(publicPortNum) && publicPortNum > 0 && publicPortNum <= 65535
      ? publicPortNum
      : 20127;

  const envInternalPort = Number.parseInt(process.env.GO_ROUTER_INTERNAL_PORT || "", 10);
  const defaultInternalPort =
    resolvedPublicPort + 10000 <= 65000
      ? resolvedPublicPort + 10000
      : resolvedPublicPort - 1000;
  const internalPort =
    Number.isInteger(envInternalPort) &&
    envInternalPort > 0 &&
    envInternalPort <= 65535 &&
    envInternalPort !== resolvedPublicPort
      ? envInternalPort
      : defaultInternalPort;

  process.env.GO_PUBLIC_PORT = String(resolvedPublicPort);
  process.env.PORT = String(internalPort);
  process.env.HOSTNAME = "127.0.0.1";

  const rewrittenArgs = [];
  let hasPortArg = false;
  let hasHostArg = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "-p" || arg === "--port") && i + 1 < args.length) {
      rewrittenArgs.push(arg, String(internalPort));
      hasPortArg = true;
      i++;
    } else if (arg.startsWith("--port=")) {
      rewrittenArgs.push(`--port=${internalPort}`);
      hasPortArg = true;
    } else if (arg.startsWith("-p=")) {
      rewrittenArgs.push(`-p=${internalPort}`);
      hasPortArg = true;
    } else if ((arg === "-H" || arg === "--hostname") && i + 1 < args.length) {
      rewrittenArgs.push(arg, "127.0.0.1");
      hasHostArg = true;
      i++;
    } else if (arg.startsWith("--hostname=")) {
      rewrittenArgs.push("--hostname=127.0.0.1");
      hasHostArg = true;
    } else if (arg.startsWith("-H=")) {
      rewrittenArgs.push("-H=127.0.0.1");
      hasHostArg = true;
    } else {
      rewrittenArgs.push(arg);
    }
  }
  if (!hasPortArg) {
    rewrittenArgs.push("-p", String(internalPort));
  }
  if (!hasHostArg) {
    rewrittenArgs.push("-H", "127.0.0.1");
  }
  process.argv = [process.argv[0], process.argv[1], ...rewrittenArgs];

  goSidecarConfig = {
    goBinPath,
    publicHost,
    publicPort: resolvedPublicPort,
    internalPort,
  };
}

function startBackgroundTokenRefreshFromCustomServer() {
  if (backgroundRefreshStarted) return;
  backgroundRefreshStarted = true;
  // Prefer source path (repo / standalone that still has src). Fail-open if missing
  // — initializeApp also starts the same scheduler when the Next app boots.
  const modPath = path.join(__dirname, "src", "sse", "services", "backgroundTokenRefresh.js");
  import(pathToFileURL(modPath).href)
    .then((m) => {
      try {
        m.startBackgroundTokenRefresh();
      } catch (e) {
        console.error("[BackgroundTokenRefresh] start failed:", e && e.message ? e.message : e);
      }
      const stop = () => {
        try {
          m.stopBackgroundTokenRefresh();
        } catch {
          /* ignore */
        }
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((e) => {
      // Expected in published CLI standalone (src/ not on disk). App bootstrap covers it.
      if (process.env.DEBUG_BACKGROUND_TOKEN_REFRESH) {
        console.error("[BackgroundTokenRefresh] import failed:", e && e.message ? e.message : e);
      }
    });
}

// Wrap Next standalone HTTP server: derive client IP from the TCP socket
// (unspoofable) and strip client-supplied forwarding headers so downstream
// rate-limiting keys on the real peer address instead of attacker-controlled XFF.
http.createServer = (...args) => {
  const handler = args.find((a) => typeof a === "function");
  const rest = args.filter((a) => typeof a !== "function");
  if (!handler) return origCreate(...args);
  const wrapped = (req, res) => {
    const socketIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "";
    const xff = req.headers["x-forwarded-for"];
    const xRealIp = req.headers["x-real-ip"];
    const viaProxy = !!(xff || xRealIp);
    const isLoopbackProxy = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
    // Trust forwarding headers only when the TCP peer is a local reverse proxy.
    // Direct/public sockets remain keyed by the unspoofable peer address.
    const proxyIp = xRealIp || (xff ? String(xff).split(",")[0].trim() : "");
    const ip = isLoopbackProxy && proxyIp ? proxyIp : socketIp;
    delete req.headers["x-9r-real-ip"];
    delete req.headers["x-forwarded-for"];
    delete req.headers["x-9r-via-proxy"];
    delete req.headers["x-9r-peer-token"];
    if (!isLoopbackProxy) {
      delete req.headers["x-9r-go-secret"];
    }
    req.headers["x-9r-real-ip"] = ip;
    req.headers["x-9r-peer-token"] = PEER_TOKEN;
    if (viaProxy) req.headers["x-9r-via-proxy"] = "1";
    return handler(req, res);
  };
  const server = origCreate(...rest, wrapped);
  server.once("listening", () => {
    startBackgroundTokenRefreshFromCustomServer();
    startGoSidecar(server);
  });
  const origEmit = server.emit;
  // JBR 25 sends h2c upgrades that the HTTP/1.1 server would otherwise close.
  server.emit = function (event, ...eventArgs) {
    const [req, socket, head] = eventArgs;
    if (event !== "upgrade" || String(req.headers.upgrade || "").toLowerCase() !== "h2c") {
      return origEmit.call(this, event, ...eventArgs);
    }

    const MAX_H2C_BODY_BYTES = 10 * 1024 * 1024;
    const contentLength = Number(req.headers["content-length"] || 0);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_H2C_BODY_BYTES) {
      socket.destroy();
      return true;
    }
    delete req.headers.upgrade;
    delete req.headers["http2-settings"];
    req.headers.connection = "close";

    let chunks = [head];
    let received = head.length;
    if (received > MAX_H2C_BODY_BYTES) {
      chunks = null;
      socket.destroy();
      return true;
    }
    const cleanup = () => {
      chunks = null;
      socket.off("data", readBody);
    };
    function readBody(chunk) {
      received += chunk.length;
      if (received > MAX_H2C_BODY_BYTES) {
        cleanup();
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      if (received < contentLength) return;
      socket.off("data", readBody);
      socket.off("close", cleanup);
      socket.off("error", cleanup);
      serve();
    }
    const serve = () => {
      // Replay the upgraded request through the existing HTTP/1.1 handler.
      const replay = new http.IncomingMessage(socket);
      Object.assign(replay, { method: req.method, url: req.url, headers: req.headers, complete: true });
      if (received && chunks) replay.push(Buffer.concat(chunks, received).subarray(0, contentLength));
      chunks = null;
      replay.push(null);
      const res = new http.ServerResponse(replay);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.once("finish", () => socket.end());
      Promise.resolve().then(() => wrapped(replay, res)).catch((error) => {
        console.error("Failed to downgrade h2c request", error);
        socket.destroy();
      });
    };
    if (received >= contentLength) serve();
    else {
      socket.once("close", cleanup);
      socket.once("error", cleanup);
      socket.on("data", readBody);
      socket.resume();
    }
    return true;
  };
  return server;
};

if (require.main === module) {
  configureGoSidecarIfEnabled();
  const standalone = path.join(__dirname, "server.js");
  if (fs.existsSync(standalone)) {
    require(standalone);
  } else {
    // Repo checkout has no standalone build next to us. `next start` builds its HTTP
    // server in-process, so the wrapper above still sanitizes every request.
    const nextBin = require.resolve("next/dist/bin/next");
    process.argv = [process.argv[0], nextBin, "start", ...process.argv.slice(2)];
    require(nextBin);
  }
}
