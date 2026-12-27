"use strict";
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { timingSafeEqual } = require("node:crypto");
const { Gpio, ApiError } = require("./lib/gpio");
const system = require("./lib/system");
function createApp(options = {}) {
  const gpio = options.gpio || new Gpio(process.env.GPIO_MODE || "simulation");
  const token = options.token ?? process.env.RESTBERRY_TOKEN ?? "";
  const services =
    options.services || system.servicesFrom(process.env.RESTBERRY_SERVICES);
  const power = options.power ?? process.env.RESTBERRY_ALLOW_POWER === "1";
  const run = options.run || system.run;
  const events = [];
  const record = (message) => {
    events.unshift({ at: new Date().toISOString(), message });
    events.splice(100);
  };
  const send = (res, status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  const authenticated = (req) => {
    const supplied = (req.headers.authorization || "").replace(/^Bearer /, "");
    return (
      token &&
      Buffer.byteLength(supplied) === Buffer.byteLength(token) &&
      timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
    );
  };
  async function body(req) {
    let value = "";
    for await (const chunk of req) {
      value += chunk;
      if (Buffer.byteLength(value) > 8192)
        throw new ApiError(413, "Request body is too large");
    }
    try {
      return JSON.parse(value || "{}");
    } catch {
      throw new ApiError(400, "Invalid JSON");
    }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    try {
      const url = new URL(req.url, "http://localhost"),
        route = url.pathname;
      const isApi =
        route.startsWith("/api/") ||
        route === "/gpio" ||
        route.startsWith("/gpio/");
      if (isApi) {
        if (token && !authenticated(req))
          throw new ApiError(401, "Enter the device access token to connect");
        if (!["GET", "HEAD"].includes(req.method)) {
          if (
            !token &&
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
              req.socket.remoteAddress,
            )
          )
            throw new ApiError(403, "Remote controls require RESTBERRY_TOKEN");
          if (
            req.headers.origin &&
            req.headers.origin !== `http://${req.headers.host}` &&
            req.headers.origin !== `https://${req.headers.host}`
          )
            throw new ApiError(403, "Cross-origin controls are not permitted");
          if (!req.headers["content-type"]?.startsWith("application/json"))
            throw new ApiError(415, "Use application/json");
        }
        if (req.method === "GET" && route === "/api/system")
          return send(res, 200, {
            ...(await system.status()),
            gpioMode: gpio.mode,
            capabilities: { services, power },
            authenticated: Boolean(token),
          });
        if (req.method === "GET" && route === "/api/events")
          return send(res, 200, events);
        if (req.method === "GET" && ["/api/gpio", "/gpio"].includes(route))
          return send(res, 200, await gpio.list());
        const pin = route.match(/^\/(?:api\/)?gpio\/(\d+)$/);
        if (pin) {
          if (req.method === "GET")
            return send(res, 200, await gpio.get(pin[1]));
          if (req.method === "PATCH") {
            const result = await gpio.update(pin[1], await body(req));
            record(
              `Pin ${pin[1]} set to ${result.mode}${result.value === null ? "" : ` · ${result.value}`}`,
            );
            return send(res, 200, result);
          }
          if (req.method === "DELETE") {
            const result = await gpio.release(pin[1]);
            record(`Pin ${pin[1]} reset to input`);
            return send(res, 200, result);
          }
        }
        if (route === "/api/services" && req.method === "GET")
          return send(
            res,
            200,
            await Promise.all(
              services.map(async (name) => {
                try {
                  return {
                    name,
                    state: await run("systemctl", [
                      "show",
                      name,
                      "--property=ActiveState",
                      "--value",
                    ]),
                  };
                } catch {
                  return { name, state: "unavailable" };
                }
              }),
            ),
          );
        const service = route.match(
          /^\/api\/services\/([^/]+)\/(start|stop|restart)$/,
        );
        if (service && req.method === "POST") {
          const name = decodeURIComponent(service[1]);
          if (!services.includes(name))
            throw new ApiError(403, "Service is not enabled for management");
          await body(req);
          await run("systemctl", [service[2], name]);
          record(`${name}: ${service[2]}`);
          return send(res, 200, { ok: true });
        }
        const action = route.match(/^\/api\/system\/(reboot|shutdown)$/);
        if (action && req.method === "POST") {
          if (!power) throw new ApiError(403, "Power controls are disabled");
          const data = await body(req);
          if (!data || data.confirm !== action[1])
            throw new ApiError(400, `Confirm with {"confirm":"${action[1]}"}`);
          await run("systemctl", [
            action[1] === "shutdown" ? "poweroff" : "reboot",
            "--no-block",
          ]);
          record(`Requested ${action[1]}`);
          return send(res, 202, { ok: true, action: action[1] });
        }
        throw new ApiError(404, "API endpoint not found");
      }
      if (req.method !== "GET" && req.method !== "HEAD")
        throw new ApiError(405, "Method not allowed");
      const files = {
        "/": "index.html",
        "/app.js": "app.js",
        "/style.css": "style.css",
      };
      if (!files[route]) throw new ApiError(404, "Page not found");
      const file = files[route],
        content = await fs.readFile(path.join(__dirname, "../public", file));
      res.writeHead(200, {
        "Content-Type": file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
      });
      res.end(req.method === "HEAD" ? undefined : content);
    } catch (err) {
      if (!res.headersSent)
        send(res, err.status || 503, {
          error: err.status
            ? err.message
            : "Device operation failed. Check GPIO permissions or system service permissions.",
        });
      else res.end();
    }
  });
  return { server, gpio };
}
if (require.main === module) {
  const { server, gpio } = createApp();
  const host = process.env.HOST || "127.0.0.1",
    port = Number(process.env.PORT || 3000);
  if (
    !["127.0.0.1", "localhost", "::1"].includes(host) &&
    !process.env.RESTBERRY_TOKEN
  )
    throw new Error(
      "Set RESTBERRY_TOKEN before listening on a network interface",
    );
  server.listen(port, host, () =>
    console.log(`RESTberry listening on ${host}:${port} (${gpio.mode})`),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      server.close();
      gpio.close().finally(() => process.exit(0));
    });
}
module.exports = { createApp };
