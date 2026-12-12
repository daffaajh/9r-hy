import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || "main";

// POST /api/version/update - Pull latest updates from GitHub origin, rebuild, and exit for restart
export async function POST() {
  try {
    const cwd = process.cwd();
    await execFileAsync("git", ["fetch", "origin", GITHUB_BRANCH], { cwd, timeout: 15000 });
    const { stdout: pullOut } = await execFileAsync(
      "git",
      ["pull", "--ff-only", "origin", GITHUB_BRANCH],
      { cwd, timeout: 30000 }
    );

    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    await execFileAsync(npmCmd, ["install", "--no-audit", "--no-fund"], { cwd, timeout: 120000 });
    await execFileAsync(npmCmd, ["run", "build"], { cwd, timeout: 180000 });

    // Clear cached version check so next boot/poll reflects updated commit
    delete global.__githubVersionCache;

    setTimeout(() => {
      process.exit(0);
    }, 500);

    return NextResponse.json({
      success: true,
      message: "Updated from GitHub and rebuilt. Restarting server...",
      details: pullOut.trim(),
    });
  } catch (error) {
    console.error("[GitUpdater] Update failed:", error);
    return NextResponse.json(
      { success: false, message: error?.message || "Git update failed" },
      { status: 500 }
    );
  }
}
