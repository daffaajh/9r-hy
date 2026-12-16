import { NextResponse } from "next/server";
import os from "os";

export const dynamic = "force-dynamic";

// Store previous CPU measurements for calculating usage
let prevCpuInfo = null;
let prevCpuTime = null;

function getCpuUsage() {
  const cpus = os.cpus();
  const currentTime = Date.now();
  
  let totalIdle = 0;
  let totalTick = 0;
  
  for (const cpu of cpus) {
    for (const type in cpu.times) {
      totalTick += cpu.times[type];
    }
    totalIdle += cpu.times.idle;
  }
  
  // Calculate usage if we have previous measurements
  if (prevCpuInfo !== null && prevCpuTime !== null) {
    const idleDiff = totalIdle - prevCpuInfo.idle;
    const totalDiff = totalTick - prevCpuInfo.total;
    const usage = totalDiff > 0 ? Math.round(100 - (100 * idleDiff / totalDiff)) : 0;
    
    // Update previous measurements
    prevCpuInfo = { idle: totalIdle, total: totalTick };
    prevCpuTime = currentTime;
    
    return Math.max(0, Math.min(100, usage));
  }
  
  // First call - initialize and return 0
  prevCpuInfo = { idle: totalIdle, total: totalTick };
  prevCpuTime = currentTime;
  
  return 0;
}

function getMemoryUsage() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const usagePercent = Math.round((usedMem / totalMem) * 100);
  
  return {
    total: totalMem,
    free: freeMem,
    used: usedMem,
    usagePercent
  };
}

function getCpuName() {
  const cpus = os.cpus();
  if (cpus && cpus.length > 0) {
    return cpus[0].model || "Unknown CPU";
  }
  return "Unknown CPU";
}

function getPlatform() {
  const platform = os.platform();
  const release = os.release();
  const arch = os.arch();
  
  // Human-readable platform names
  const platformNames = {
    win32: "Windows",
    darwin: "macOS",
    linux: "Linux",
    freebsd: "FreeBSD",
    openbsd: "OpenBSD"
  };
  
  return {
    name: platformNames[platform] || platform,
    version: release,
    arch,
    hostname: os.hostname()
  };
}

export async function GET() {
  try {
    const cpuUsage = getCpuUsage();
    const memoryInfo = getMemoryUsage();
    const cpuName = getCpuName();
    const platform = getPlatform();
    const cpuCount = os.cpus().length;
    
    return NextResponse.json({
      cpu: {
        name: cpuName,
        usage: cpuUsage,
        cores: cpuCount
      },
      memory: {
        ...memoryInfo,
        totalGB: Math.round(memoryInfo.total / (1024 * 1024 * 1024) * 10) / 10,
        usedGB: Math.round(memoryInfo.used / (1024 * 1024 * 1024) * 10) / 10,
        freeGB: Math.round(memoryInfo.free / (1024 * 1024 * 1024) * 10) / 10
      },
      platform,
      uptime: os.uptime()
    });
  } catch (error) {
    console.error("[API] Failed to get system specs:", error);
    return NextResponse.json({ error: "Failed to fetch system specs" }, { status: 500 });
  }
}
