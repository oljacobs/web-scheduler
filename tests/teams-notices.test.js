// Overtime notices queue an email AND a Teams copy; other notices stay email only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup() {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "" }, addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: () => Promise.reject(new Error("no network in tests")),
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  return (code) => vm.runInContext(code, ctx);
}

test("an overtime notice queues one email and one Teams copy to the same person", () => {
  const run = setup();
  const rows = JSON.parse(run(`state.notifications = [];
    queueOvertimeNotice({ recipientId: "EMP-1", channel: "email", subject: "Overtime available", message: "m",
      relatedKind: "overtime", relatedId: "OT-1" });
    JSON.stringify(state.notifications.map(n => [n.channel, n.recipientId, n.subject, n.title]))`));
  assert.deepEqual(rows, [["email", "EMP-1", "Overtime available", "Email"],
                          ["teams", "EMP-1", "Overtime available", "Teams"]]);
  assert.notEqual(run(`state.notifications[0].id`), run(`state.notifications[1].id`));
});

test("trade notices stay email only", () => {
  const run = setup();
  const n = run(`state.notifications = [];
    queueNotification({ recipientId: "EMP-1", subject: "Trade approved", message: "m", relatedKind: "trade" });
    state.notifications.length`);
  assert.equal(n, 1);
});
