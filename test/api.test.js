"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../api/server");
const { Gpio } = require("../api/lib/gpio");
// Tests must never inherit device credentials, permissions, or real commands.
function testApp(options = {}) {
  return createApp({
    token: "",
    services: [],
    power: false,
    run: async () => {
      throw new Error(
        "Unexpected device command: inject a fake runner explicitly",
      );
    },
    ...options,
    gpio: options.gpio || new Gpio("simulation"),
  });
}
async function fixture(t, options = {}) {
  const app = testApp(options);
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  t.after(
    () =>
      new Promise((r) => {
        app.server.close(r);
        app.server.closeAllConnections();
      }),
  );
  return async (path, method = "GET", data, headers = {}) => {
    const response = await fetch(
      `http://127.0.0.1:${app.server.address().port}${path}`,
      {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: data === undefined ? undefined : JSON.stringify(data),
      },
    );
    return { status: response.status, data: await response.json() };
  };
}
test("GPIO lifecycle, physical mapping, validation and protected pins", async (t) => {
  const request = await fixture(t);
  const all = await request("/gpio");
  assert.equal(all.data.pins.length, 40);
  assert.equal(all.data.numbering, "physical");
  assert.equal(all.data.pins[6].bcm, 4);
  assert.equal((await request("/gpio/41")).status, 404);
  assert.equal(
    (await request("/api/gpio/1", "PATCH", { mode: "output" })).status,
    400,
  );
  assert.equal(
    (await request("/api/gpio/7", "PATCH", { value: 1 })).status,
    409,
  );
  assert.equal(
    (await request("/api/gpio/7", "PATCH", { mode: "output", value: 2 }))
      .status,
    400,
  );
  assert.equal((await request("/api/gpio/7")).data.mode, "unconfigured");
  assert.equal(
    (await request("/api/gpio/7", "PATCH", { mode: "output", value: 1 })).data
      .value,
    1,
  );
  assert.equal((await request("/gpio/7")).data.value, 1);
  assert.equal(
    (await request("/api/gpio/7", "PATCH", { mode: "input", value: 1 })).status,
    409,
  );
  assert.equal((await request("/api/gpio/7", "DELETE", {})).data.mode, "input");
  assert.equal(
    (await request("/api/gpio/7", "PATCH", { value: 0 })).status,
    409,
  );
  assert.equal((await request("/api/events")).data.length, 2);
});
test("authentication, origin checks, power gating and service allowlist", async (t) => {
  const calls = [];
  const request = await fixture(t, {
    token: "test-token",
    services: ["ssh.service"],
    power: true,
    run: async (...args) => {
      calls.push(args);
      return "active";
    },
  });
  assert.equal((await request("/api/system")).status, 401);
  const headers = { Authorization: "Bearer test-token" };
  assert.equal(
    (await request("/api/system", "GET", undefined, headers)).data.gpioMode,
    "simulation",
  );
  assert.equal(
    (
      await request(
        "/api/gpio/7",
        "PATCH",
        { mode: "output" },
        { ...headers, Origin: "https://other.test" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("/api/system/reboot", "POST", {}, headers)).status,
    400,
  );
  assert.equal(
    (
      await request(
        "/api/system/reboot",
        "POST",
        { confirm: "reboot" },
        headers,
      )
    ).status,
    202,
  );
  assert.deepEqual(calls.pop(), ["systemctl", ["reboot", "--no-block"]]);
  assert.equal(
    (await request("/api/services/evil.service/start", "POST", {}, headers))
      .status,
    403,
  );
  assert.equal(
    (await request("/api/services/ssh.service/restart", "POST", {}, headers))
      .status,
    200,
  );
  assert.deepEqual(calls.pop(), ["systemctl", ["restart", "ssh.service"]]);
  assert.equal(
    (await request("/api/services", "GET", undefined, headers)).data[0].state,
    "active",
  );
});
test("power disabled by default, malformed JSON and method handling", async (t) => {
  const request = await fixture(t);
  assert.equal(
    (await request("/api/system/shutdown", "POST", { confirm: "shutdown" }))
      .status,
    403,
  );
  assert.equal((await request("/api/gpio/7", "PATCH", {})).status, 400);
  assert.equal((await request("/api/gpio/7", "PATCH", [])).status, 400);
  assert.equal((await request("/api/unknown")).status, 404);
});
test("hardware adapter handles callbacks, low initialization, reads, input reset and cleanup", async () => {
  const calls = [];
  const driver = {
    MODE_RPI: "physical",
    DIR_IN: "in",
    DIR_LOW: "low",
    setMode: (m) => calls.push(["setMode", m]),
    setup: (...args) => {
      calls.push(args.slice(0, -1));
      args.at(-1)(null);
    },
    write: (id, value, cb) => {
      calls.push(["write", id, value]);
      cb(null);
    },
    read: (id, cb) => cb(null, true),
    destroy: (cb) => {
      calls.push(["destroy"]);
      cb(null);
    },
  };
  const gpio = new Gpio("hardware", driver);
  assert.equal((await gpio.update(7, { mode: "output", value: 1 })).value, 1);
  assert.ok(calls.some((c) => c[0] === 7 && c[1] === "low"));
  assert.ok(calls.some((c) => c[0] === "write" && c[2] === false));
  assert.equal((await gpio.release(7)).mode, "input");
  await gpio.close();
  assert.deepEqual(calls.at(-1), ["destroy"]);
  driver.setup = (id, mode, cb) => cb(new Error("permission denied"));
  await assert.rejects(gpio.update(11, { mode: "input" }), /permission denied/);
  assert.equal((await gpio.get(11)).mode, "unconfigured");
});
test("web assets are served with security headers", async (t) => {
  const { server } = testApp();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ["/", "/style.css", "/app.js"]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200);
    assert.ok(r.headers.get("content-security-policy"));
    assert.ok((await r.text()).length > 100);
  }
});

test("fixtures ignore host device configuration and never use the real runner", async (t) => {
  const names = [
    "GPIO_MODE",
    "RESTBERRY_TOKEN",
    "RESTBERRY_SERVICES",
    "RESTBERRY_ALLOW_POWER",
  ];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  );
  try {
    process.env.GPIO_MODE = "hardware";
    process.env.RESTBERRY_TOKEN = "host-token";
    process.env.RESTBERRY_SERVICES = "not-a-valid-service-name";
    process.env.RESTBERRY_ALLOW_POWER = "1";
    const request = await fixture(t);
    const system = await request("/api/system");
    assert.equal(system.status, 200);
    assert.equal(system.data.gpioMode, "simulation");
    assert.equal(system.data.authenticated, false);
    assert.deepEqual(system.data.capabilities, { services: [], power: false });
    assert.deepEqual((await request("/api/services")).data, []);
    for (const action of ["reboot", "shutdown"]) {
      assert.equal(
        (await request(`/api/system/${action}`, "POST", { confirm: action }))
          .status,
        403,
      );
    }
    // Even an intentionally enabled test control cannot fall through to execFile.
    const enabled = await fixture(t, { power: true });
    assert.equal(
      (await enabled("/api/system/shutdown", "POST", { confirm: "shutdown" }))
        .status,
      503,
    );
    const service = await fixture(t, { services: ["ssh.service"] });
    assert.equal(
      (await service("/api/services/ssh.service/restart", "POST", {})).status,
      503,
    );
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});
