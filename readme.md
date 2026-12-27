# RESTberry

A Raspberry Pi management API with a responsive web console. View live device health, configure the 40-pin GPIO header, manage selected systemd services, and optionally reboot or shut down the device.

## Run locally

Requires Node.js 22 or later (validated on Node 24). No frontend build step is required.

```sh
npm ci
npm test
npm start
```

Open `http://127.0.0.1:3000`. The default GPIO backend is **simulation**, with in-memory pin states. System metrics describe the host running the server; they are not simulated. There is no database. Pin state and the last 100 activity events are reset when the server restarts. Services and power commands are real even in simulation if explicitly enabled.

The GPIO hardware dependency is optional; simulation runs without native modules. For restricted workspaces, use writable caches:

```sh
npm_config_devdir=/workspace/.node-gyp npm --cache /workspace/.npm-cache ci
```

## Run on a Raspberry Pi

```sh
GPIO_MODE=hardware npm start
```

Hardware mode uses `rpi-gpio` 2.1.7 and its legacy Linux **sysfs GPIO** interface. It requires a compatible Raspberry Pi/kernel with `/sys/class/gpio` export support and appropriate permissions for the application user. Native module installation requires Python, make, a C++ compiler and Node headers. On systems where the optional dependency failed to build, install these prerequisites and run `npm rebuild rpi-gpio epoll`. Loading the driver fails explicitly rather than silently switching to simulation.

The pin map targets the modern **40-pin Raspberry Pi header**, using physical numbering (pin 7 is BCM GPIO 4). Older 26-pin boards and Raspberry Pi 5 / kernels requiring a GPIO character-device backend are not supported by this driver. Hardware operation has not been tested on a physical Pi in this cloud workspace.

All configurable pins start unconfigured. Setting output initializes LOW; writing requires output mode. Reset to input removes the driven output but keeps the pin exported for input reads. Server shutdown unexports pins owned by the driver; it does not promise a specific electrical state after process termination or power loss. Use external pull resistors and hardware interlocks where needed. GPIO logic is 3.3V, never 5V tolerant. Power, ground and EEPROM pins are protected from writes.

## Network access and authentication

Default binding is loopback. To access from another computer, set `HOST=0.0.0.0` and a strong `RESTBERRY_TOKEN` through your process environment or a protected service environment file. The server refuses network binding without a token. Enter that token using **Access token** in the dashboard; it is stored in the current browser tab's session storage. API clients send `Authorization: Bearer <token>` on every request, including reads. Static dashboard assets are public.

Use HTTPS via a trusted reverse proxy or an SSH tunnel outside a trusted local network. Do not expose plain HTTP or the device management port to the public internet. The token grants full access to all enabled controls. No user roles are implemented. Browser control requests enforce same-origin checks; a proxy should preserve the externally visible Host and Origin consistently. No CORS access is enabled.

## Optional controls

| Variable                | Default      | Purpose                                                    |
| ----------------------- | ------------ | ---------------------------------------------------------- |
| `HOST`                  | `127.0.0.1`  | Listening interface                                        |
| `PORT`                  | `3000`       | HTTP port                                                  |
| `GPIO_MODE`             | `simulation` | `simulation` or `hardware`                                 |
| `RESTBERRY_TOKEN`       | unset        | Shared access token; required for network binding          |
| `RESTBERRY_SERVICES`    | empty        | Comma-separated allowlist, e.g. `ssh.service,cron.service` |
| `RESTBERRY_ALLOW_POWER` | `0`          | Set `1` to enable reboot and shutdown                      |

Service and power controls use `systemctl` with fixed argument lists and no shell. The application user must have permission for the chosen operations via your system's service authorization policy. RESTberry does not run sudo or change system permissions. Missing permissions produce an API error. Enable only the services this device should manage. Reboot and shutdown require confirmation in the UI and an explicit confirmation value in API calls. Shutdown may require physical access to power the Pi back on.

## API

JSON errors have the form `{ "error": "message" }`. Mutations require `Content-Type: application/json`. GPIO IDs always refer to physical pins 1–40.

| Method | Path                          | Result / body                                                                           |
| ------ | ----------------------------- | --------------------------------------------------------------------------------------- |
| GET    | `/api/system`                 | Host, model, OS, CPU load, memory, temperature, uptime, disk, network and capabilities  |
| GET    | `/api/gpio`                   | `{mode, numbering: "physical", pins: [...]}`                                            |
| GET    | `/api/gpio/:id`               | One physical pin                                                                        |
| PATCH  | `/api/gpio/:id`               | Set `{ "mode": "input" }` or `{ "mode": "output", "value": 0 }`; write `{ "value": 1 }` |
| DELETE | `/api/gpio/:id`               | Reset a configurable pin to input                                                       |
| GET    | `/api/services`               | State of allowlisted systemd units                                                      |
| POST   | `/api/services/:name/start`   | Start an allowlisted unit; body `{}`                                                    |
| POST   | `/api/services/:name/stop`    | Stop an allowlisted unit; body `{}`                                                     |
| POST   | `/api/services/:name/restart` | Restart an allowlisted unit; body `{}`                                                  |
| POST   | `/api/system/reboot`          | `{ "confirm": "reboot" }`; returns 202 after systemctl accepts                          |
| POST   | `/api/system/shutdown`        | `{ "confirm": "shutdown" }`; returns 202 after systemctl accepts                        |
| GET    | `/api/events`                 | Recent successful control requests, newest first                                        |

`/gpio` and `/gpio/:id` remain aliases for GPIO routes. Unsupported API routes return 404. Validation errors return 400, unauthenticated requests 401, denied operations 403, writes to input/unconfigured pins 409, and hardware/system failures 503. Missing thermal/disk data is represented by `null` rather than fabricated values.

## Development and validation

`npm test` uses Node's built-in runner and an isolated simulation backend. Tests exercise the pin lifecycle, validation and fixed-pin protection, authentication and origins, service allowlists, disabled power controls, command argument construction, hardware callback handling with a fake driver, and asset delivery. The tests never execute real power or service commands. Desktop and mobile browser checks were also run against the dashboard to configure a pin, write HIGH and reset to input.

Frontend files are in `public/`; API routing is in `api/server.js`, and hardware/system adapters are in `api/lib/`. There are no external fonts, CDN scripts, or build dependencies.

## Continuous integration and code coverage

GitHub Actions runs the unit tests with coverage on every push and pull request, and supports manual runs from the Actions tab. The matrix checks Node.js 22 and 24 on Ubuntu. CI uses the simulation backend and a fake GPIO driver; it does not need Raspberry Pi hardware, secrets, service permissions, or native GPIO dependencies.

Run the same coverage command locally:

```sh
npm run test:coverage
```

Node's built-in runner prints line, branch and function coverage to the terminal and writes an LCOV report to `coverage/lcov.info`. Each run clears previous coverage output. Download the `coverage-node-22` or `coverage-node-24` artifact from the workflow run to use the LCOV report in your editor or coverage tools. Artifacts are retained for 14 days. Tests retain their normal failing exit status; coverage reporting does not hide failures.

Coverage is scoped to `api/**/*.js`; it excludes test code and browser JavaScript. Dashboard browser checks and physical GPIO validation are separate from this unit-test workflow. No coverage upload service or token is required.
