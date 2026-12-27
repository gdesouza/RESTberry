"use strict";
const os = require("node:os");
const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const run = (command, args) =>
  new Promise((resolve, reject) =>
    execFile(
      command,
      args,
      { timeout: 10000, maxBuffer: 65536 },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim())),
    ),
  );
async function status() {
  let temperature = null,
    model = null,
    disk = null;
  try {
    temperature =
      Number(
        await fs.readFile("/sys/class/thermal/thermal_zone0/temp", "utf8"),
      ) / 1000;
  } catch {}
  try {
    model = (await fs.readFile("/proc/device-tree/model", "utf8"))
      .replace(/\0/g, "")
      .trim();
  } catch {}
  try {
    const d = await fs.statfs("/");
    disk = { total: d.blocks * d.bsize, free: d.bavail * d.bsize };
  } catch {}
  return {
    hostname: os.hostname(),
    model: model || `${os.type()} ${os.arch()}`,
    platform: os.platform(),
    release: os.release(),
    uptime: os.uptime(),
    temperature,
    cpu: { cores: os.cpus().length, load: os.loadavg() },
    memory: { total: os.totalmem(), free: os.freemem() },
    disk,
    network: Object.entries(os.networkInterfaces()).flatMap(
      ([name, addresses]) =>
        addresses
          .filter((a) => !a.internal)
          .map((a) => ({ name, address: a.address, family: a.family })),
    ),
  };
}
function servicesFrom(value = "") {
  const list = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.some((s) => !/^[-a-zA-Z0-9_@.]+\.service$/.test(s)))
    throw new Error(
      "RESTBERRY_SERVICES must contain comma-separated .service unit names",
    );
  return [...new Set(list)];
}
module.exports = { status, run, servicesFrom };
