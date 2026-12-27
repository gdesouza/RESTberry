"use strict";
const mapping = {
  3: 2,
  5: 3,
  7: 4,
  8: 14,
  10: 15,
  11: 17,
  12: 18,
  13: 27,
  15: 22,
  16: 23,
  18: 24,
  19: 10,
  21: 9,
  22: 25,
  23: 11,
  24: 8,
  26: 7,
  29: 5,
  31: 6,
  32: 12,
  33: 13,
  35: 19,
  36: 16,
  37: 26,
  38: 20,
  40: 21,
};
const ground = [6, 9, 14, 20, 25, 30, 34, 39];
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
class Gpio {
  constructor(mode = "simulation", driver) {
    if (!["simulation", "hardware"].includes(mode))
      throw new Error("GPIO_MODE must be simulation or hardware");
    this.mode = mode;
    this.driver = mode === "hardware" ? driver || require("rpi-gpio") : null;
    if (this.driver) this.driver.setMode(this.driver.MODE_RPI);
    this.pins = Array.from({ length: 40 }, (_, i) => {
      const id = i + 1,
        bcm = mapping[id];
      return {
        id,
        bcm: bcm ?? null,
        name:
          bcm !== undefined
            ? `GPIO ${bcm}`
            : ground.includes(id)
              ? "Ground"
              : [1, 17].includes(id)
                ? "3.3V"
                : [2, 4].includes(id)
                  ? "5V"
                  : "ID EEPROM",
        configurable: bcm !== undefined,
        mode: bcm !== undefined ? "unconfigured" : "fixed",
        value: null,
      };
    });
    this.queue = Promise.resolve();
  }
  serial(fn) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }
  pin(id) {
    if (!/^\d+$/.test(String(id)) || !this.pins[Number(id) - 1])
      throw new ApiError(404, "Physical pin must be between 1 and 40");
    return this.pins[Number(id) - 1];
  }
  async call(method, ...args) {
    if (this.driver)
      await new Promise((resolve, reject) =>
        this.driver[method](...args, (err, value) =>
          err
            ? reject(new ApiError(503, `GPIO ${method} failed: ${err.message}`))
            : resolve(value),
        ),
      );
  }
  async read(pin) {
    if (this.driver && pin.configurable && pin.mode !== "unconfigured") {
      pin.value = await new Promise((resolve, reject) =>
        this.driver.read(pin.id, (err, value) =>
          err
            ? reject(new ApiError(503, `GPIO read failed: ${err.message}`))
            : resolve(Number(value)),
        ),
      );
    }
    return { ...pin };
  }
  list() {
    return this.serial(async () => ({
      mode: this.mode,
      numbering: "physical",
      pins: await Promise.all(this.pins.map((pin) => this.read(pin))),
    }));
  }
  get(id) {
    return this.serial(() => this.read(this.pin(id)));
  }
  update(id, body) {
    return this.serial(async () => {
      const pin = this.pin(id);
      if (!pin.configurable)
        throw new ApiError(
          400,
          "Power, ground and EEPROM pins cannot be configured",
        );
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some((k) => !["mode", "value"].includes(k)) ||
        !Object.keys(body).length
      )
        throw new ApiError(400, "Provide mode and/or value");
      if (body.mode !== undefined && !["input", "output"].includes(body.mode))
        throw new ApiError(400, "Mode must be input or output");
      const mode = body.mode || pin.mode;
      if (body.value !== undefined && body.value !== 0 && body.value !== 1)
        throw new ApiError(400, "Value must be 0 or 1");
      if (body.value !== undefined && mode !== "output")
        throw new ApiError(409, "Configure the pin as output before writing");
      if (body.mode && body.mode !== pin.mode) {
        await this.call(
          "setup",
          pin.id,
          body.mode === "input" ? this.driver?.DIR_IN : this.driver?.DIR_LOW,
        );
        pin.mode = body.mode;
        pin.value = body.mode === "output" ? 0 : null;
        if (body.mode === "output") await this.call("write", pin.id, false);
      }
      if (body.value !== undefined) {
        await this.call("write", pin.id, Boolean(body.value));
        pin.value = body.value;
      }
      return this.read(pin);
    });
  }
  release(id) {
    return this.serial(async () => {
      const pin = this.pin(id);
      if (!pin.configurable)
        throw new ApiError(400, "This pin cannot be released");
      await this.call("setup", pin.id, this.driver?.DIR_IN);
      pin.mode = "input";
      pin.value = null;
      return this.read(pin);
    });
  }
  close() {
    return this.serial(() => this.call("destroy"));
  }
}
module.exports = { Gpio, ApiError };
