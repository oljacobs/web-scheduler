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

function render(run, role, userId = "EMP-1") {
  return JSON.parse(run(`
    state.currentRole = ${JSON.stringify(role)};
    state.currentUserId = ${JSON.stringify(userId)};
    state.employees = [{ id: "EMP-2", name: "Other Member" }];
    dom["notification-center"] = {};
    dom["notification-heading"] = {};
    state.notifications = [
      { recipientId: "EMP-1", message: "Own notice", createdBy: "Chief <One>" },
      { recipientId: "EMP-2", message: "Private notice", createdBy: "Chief Two" },
      { recipientId: "EMP-1", message: "Maintenance", relatedKind: "maintenance_closed" }
    ];
    renderNotifications();
    JSON.stringify({ heading: dom["notification-heading"].textContent,
      html: dom["notification-center"].innerHTML });
  `));
}

test("members see My notices and To you with the sender, excluding other recipients", () => {
  const result = render(setup(), "member");
  assert.equal(result.heading, "My notices");
  assert.match(result.html, /To you • from Chief &lt;One&gt;/);
  assert.match(result.html, /Own notice/);
  assert.doesNotMatch(result.html, /Private notice|Other Member|Maintenance/);
});

test("officers see Notice outbox with named recipients and To you for themselves", () => {
  const result = render(setup(), "supervisor");
  assert.equal(result.heading, "Notice outbox");
  assert.match(result.html, /To you • from Chief &lt;One&gt;/);
  assert.match(result.html, /To Other Member • from Chief Two/);
  assert.doesNotMatch(result.html, /Maintenance/);
});

test("unmatched members see the empty state", () => {
  const result = render(setup(), "member", null);
  assert.match(result.html, /No notifications queued/);
  assert.doesNotMatch(result.html, /Own notice|Private notice/);
});

test("outbox names a digest's address and labels board notes instead of Unknown recipient", () => {
  const run = setup();
  const result = JSON.parse(run(`
    state.currentRole = "supervisor";
    state.currentUserId = "EMP-1";
    state.employees = [];
    dom["notification-center"] = {};
    dom["notification-heading"] = {};
    state.notifications = [
      { recipientId: null, recipientEmail: "chief@example.test", channel: "email", message: "Digest", relatedKind: "digest" },
      { recipientId: null, channel: "in_app", message: "Member assigned to E116." }
    ];
    renderNotifications();
    JSON.stringify({ html: dom["notification-center"].innerHTML });
  `));
  assert.match(result.html, /To chief@example\.test/);
  assert.match(result.html, /Board activity/);
  assert.doesNotMatch(result.html, /Unknown recipient/);
});

test("board activity notes are queued in-app, not as email", () => {
  const run = setup();
  const channel = run(`state.notifications = []; createNotification("x moved", "email", "Chief").channel`);
  assert.equal(channel, "in_app");
});
