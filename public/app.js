"use strict";
const $ = (id) => document.getElementById(id);
let token = sessionStorage.getItem("restberry-token") || "",
  pins = [],
  selected = 7,
  busy = false,
  refreshing = false,
  pendingAction;
const text = (id, value) => ($(id).textContent = value);
const bytes = (value) =>
  value >= 1073741824
    ? `${(value / 1073741824).toFixed(1)} GB`
    : `${Math.round(value / 1048576)} MB`;
function notice(message) {
  $("notice").hidden = !message;
  text("notice", message || "");
}
async function api(path, method = "GET", data) {
  const response = await fetch(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !$("token-dialog").open)
      $("token-dialog").showModal();
    throw new Error(result.error || "Request failed");
  }
  return result;
}
function node(tag, value, className) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (className) el.className = className;
  return el;
}
function renderPins() {
  $("pinboard").replaceChildren(
    ...pins.map((pin) => {
      const button = node(
        "button",
        "",
        `pin${selected === pin.id ? " selected" : ""}`,
      );
      button.type = "button";
      button.setAttribute("aria-label", `Physical pin ${pin.id}, ${pin.name}`);
      button.setAttribute("aria-pressed", String(selected === pin.id));
      button.append(node("b", pin.id));
      const dot = node(
        "i",
        "",
        pin.configurable ? "io" : pin.name.includes("V") ? "voltage" : "ground",
      );
      button.append(dot, node("span", pin.name));
      button.onclick = () => {
        selected = pin.id;
        renderPins();
      };
      return button;
    }),
  );
  const pin = pins.find((p) => p.id === selected);
  if (!pin) return;
  text("pin-name", `Physical pin ${pin.id}`);
  text("pin-description", pin.name);
  text("pin-value", pin.value === null ? "—" : pin.value ? "HIGH" : "LOW");
  $("pin-mode").value = pin.mode === "fixed" ? "unconfigured" : pin.mode;
  $("pin-mode").disabled = !pin.configurable || busy;
  $("apply-mode").disabled = !pin.configurable || busy;
  $("release").disabled =
    !pin.configurable || pin.mode === "unconfigured" || busy;
  for (const [id, value] of [
    ["low", 0],
    ["high", 1],
  ]) {
    $(id).disabled = pin.mode !== "output" || busy;
    $(id).classList.toggle("on", pin.mode === "output" && pin.value === value);
  }
  text(
    "pin-help",
    !pin.configurable
      ? "Reserved pin. This connection cannot be controlled."
      : pin.mode === "output"
        ? "Select LOW or HIGH to change the output."
        : pin.mode === "input"
          ? "Input readings refresh automatically."
          : "Configure as output to control this pin.",
  );
}
function renderSystem(s) {
  text("hostname", s.hostname);
  text("model", s.model);
  text("connection", "● Connected");
  text("mode", s.gpioMode === "simulation" ? "Simulation" : "Hardware");
  text("cpu", s.cpu.load[0].toFixed(2));
  text("cores", `${s.cpu.cores} cores · 1 min load average`);
  $("cpu-meter").style.width =
    `${Math.min(100, (s.cpu.load[0] / s.cpu.cores) * 100)}%`;
  const used = s.memory.total - s.memory.free;
  text("memory", `${Math.round((used / s.memory.total) * 100)}%`);
  text("memory-detail", `${bytes(used)} of ${bytes(s.memory.total)} used`);
  $("memory-meter").style.width = `${(used / s.memory.total) * 100}%`;
  text(
    "temperature",
    s.temperature === null ? "Unavailable" : `${s.temperature.toFixed(1)} °C`,
  );
  text(
    "uptime",
    s.uptime >= 86400
      ? `${Math.floor(s.uptime / 86400)}d ${Math.floor((s.uptime % 86400) / 3600)}h`
      : `${Math.floor(s.uptime / 3600)}h ${Math.floor((s.uptime % 3600) / 60)}m`,
  );
  text(
    "disk",
    s.disk ? `${bytes(s.disk.free)} disk available` : "Disk data unavailable",
  );
  $("details").replaceChildren(
    ...[
      ["Operating system", `${s.platform} ${s.release}`],
      ["Architecture", s.model],
      [
        "Network address",
        s.network.map((n) => n.address).join(", ") || "No network address",
      ],
      ["GPIO backend", s.gpioMode],
      ["API access", s.authenticated ? "Token protected" : "Local access"],
    ].flatMap(([k, v]) => [node("dt", k), node("dd", v)]),
  );
  $("reboot").disabled = !s.capabilities.power || busy;
  $("shutdown").disabled = !s.capabilities.power || busy;
  text(
    "power-note",
    s.capabilities.power
      ? "These actions disconnect your device."
      : "Enable RESTBERRY_ALLOW_POWER=1 on the device to use.",
  );
}
function renderServices(services) {
  $("service-list").className = services.length ? "" : "empty";
  if (!services.length) {
    text(
      "service-list",
      "No services enabled. Configure RESTBERRY_SERVICES on your device to manage selected services.",
    );
    return;
  }
  $("service-list").replaceChildren(
    ...services.map((service) => {
      const row = node("div", "", "service"),
        title = node("div", "", "service-title");
      title.append(node("strong", service.name), node("span", service.state));
      row.append(title);
      for (const action of ["start", "stop", "restart"]) {
        const button = node("button", action);
        button.disabled = busy;
        button.onclick = () =>
          confirmAction(
            `${action} ${service.name}?`,
            "This changes the service state on your device.",
            () =>
              operation(() =>
                api(
                  `/api/services/${encodeURIComponent(service.name)}/${action}`,
                  "POST",
                  {},
                ),
              ),
          );
        row.append(button);
      }
      return row;
    }),
  );
}
async function refresh() {
  if (refreshing || busy) return;
  refreshing = true;
  try {
    const [s, g, services, events] = await Promise.all([
      api("/api/system"),
      api("/api/gpio"),
      api("/api/services"),
      api("/api/events"),
    ]);
    pins = g.pins;
    renderSystem(s);
    renderPins();
    renderServices(services);
    $("events").className = events.length ? "" : "empty";
    if (events.length)
      $("events").replaceChildren(
        ...events.map((e) => {
          const row = node("div", "", "event"),
            time = node("time", new Date(e.at).toLocaleTimeString());
          time.dateTime = e.at;
          row.append(node("span", e.message), time);
          return row;
        }),
      );
    else
      text(
        "events",
        "No activity yet. Your device operations will appear here.",
      );
    notice("");
    document.body.classList.remove("offline");
  } catch (e) {
    notice(e.message);
    text("connection", "Disconnected");
    document.body.classList.add("offline");
    for (const id of [
      "apply-mode",
      "release",
      "low",
      "high",
      "reboot",
      "shutdown",
    ])
      $(id).disabled = true;
    document
      .querySelectorAll(".service button")
      .forEach((b) => (b.disabled = true));
  } finally {
    refreshing = false;
  }
}
async function operation(fn) {
  if (busy) return;
  busy = true;
  renderPins();
  let error;
  try {
    await fn();
  } catch (e) {
    error = e.message;
  } finally {
    busy = false;
    await refresh();
    if (error) notice(error);
  }
}
function confirmAction(title, description, fn) {
  text("confirm-title", title);
  text("confirm-text", description);
  pendingAction = fn;
  $("confirm-dialog").showModal();
}
$("apply-mode").onclick = () => {
  const mode = $("pin-mode").value;
  if (mode === "unconfigured") {
    notice("Choose Input or Output to configure this pin.");
    return;
  }
  operation(() => api(`/api/gpio/${selected}`, "PATCH", { mode }));
};
$("low").onclick = () =>
  operation(() => api(`/api/gpio/${selected}`, "PATCH", { value: 0 }));
$("high").onclick = () =>
  operation(() => api(`/api/gpio/${selected}`, "PATCH", { value: 1 }));
$("release").onclick = () =>
  operation(() => api(`/api/gpio/${selected}`, "DELETE", {}));
$("refresh").onclick = refresh;
$("connect").onclick = () => $("token-dialog").showModal();
$("cancel-token").onclick = () => $("token-dialog").close();
$("token-form").onsubmit = (e) => {
  e.preventDefault();
  token = $("token").value.trim();
  sessionStorage.setItem("restberry-token", token);
  $("token").value = "";
  $("token-dialog").close();
  refresh();
};
$("cancel-action").onclick = () => $("confirm-dialog").close();
$("confirm-action").onclick = () => {
  $("confirm-dialog").close();
  pendingAction?.();
};
for (const action of ["reboot", "shutdown"])
  $(action).onclick = () =>
    confirmAction(
      action === "reboot" ? "Reboot this device?" : "Shut down this device?",
      action === "reboot"
        ? "Your device and this connection will be temporarily unavailable."
        : "The device will go offline. Physical access may be needed to turn it on again.",
      () =>
        operation(() =>
          api(`/api/system/${action}`, "POST", { confirm: action }),
        ),
    );
for (const link of document.querySelectorAll("nav a"))
  link.addEventListener("click", () => {
    document.querySelector("nav .active")?.classList.remove("active");
    link.classList.add("active");
  });
refresh();
setInterval(refresh, 5000);
