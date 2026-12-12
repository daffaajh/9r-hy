import https from "https";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pkg from "../../../../package.json" with { type: "json" };

const execFileAsync = promisify(execFile);
const GITHUB_REPO = process.env.GITHUB_REPO || "daffaajh/9r-hy";
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || "main";
const VERSION_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const versionCache = (global.__githubVersionCache ??= { data: null, fetchedAt: 0 });

function fetchRemotePackageVersion() {
  return new Promise((resolve) => {
    const req = https.get(
      `https://raw.githubusercontent.com/${GITHUB_REPO}/${GITHUB_BRANCH}/package.json`,
      { timeout: 2500 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data).version || null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}

function compareVersions(a, b) {
  const pa = String(a || "0.0.0").split(".").map(Number);
  const pb = String(b || "0.0.0").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

async function getBehindCommitCount() {
  if (!fs.existsSync(path.join(process.cwd(), ".git"))) return 0;
  try {
    await execFileAsync("git", ["fetch", "origin", GITHUB_BRANCH, "--quiet"], { timeout: 4000 });
    const { stdout } = await execFileAsync(
      "git",
      ["rev-list", "--count", `HEAD..origin/${GITHUB_BRANCH}`],
      { timeout: 3000 }
    );
    const count = Number(stdout.trim());
    return Number.isFinite(count) ? count : 0;
  } catch {
    return 0;
  }
}

export async function GET() {
  if (versionCache.data && Date.now() - versionCache.fetchedAt < VERSION_CACHE_TTL_MS) {
    return Response.json(versionCache.data);
  }

  const [latestVersion, behindCommits] = await Promise.all([
    fetchRemotePackageVersion(),
    getBehindCommitCount(),
  ]);

  const currentVersion = pkg.version;
  const versionAhead = latestVersion ? compareVersions(latestVersion, currentVersion) > 0 : false;
  const hasUpdate = versionAhead || behindCommits > 0;

  const payload = {
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    hasUpdate,
    behindCommits,
    repo: GITHUB_REPO,
    branch: GITHUB_BRANCH,
  };

  versionCache.data = payload;
  versionCache.fetchedAt = Date.now();

  return Response.json(payload);
}
