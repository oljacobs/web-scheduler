// Overtime sign-up goes to its own endpoint: the whole-schedule save is officers
// only, and it used to say "submitted" after the server had refused it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup({ role = "employee", refuse = "" } = {}) {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const calls = [];
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.test/" }, addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {},
    fetch: async (url, opts) => {
      calls.push({ url, method: opts.method, body: JSON.parse(opts.body) });
      return { ok: !refuse, status: refuse ? 400 : 200, json: async () => (refuse ? { detail: refuse } : {}) };
    },
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  ctx.toasts = [];
  ctx.log = [];
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  vm.runInContext(`
    render = () => {}; showToast = (text, kind) => toasts.push([kind, text]);
    persistAppState = () => log.push("whole-schedule save");
    refreshTargetedSchedulerState = async () => log.push("refresh");
    attachCoverageEvents = () => {}; updateCoverageBadge = () => {}; renderCoverageShiftOptions = () => {};
    var day = addDays(todayIso(), 2);
    state.isAuthenticated = true; state.currentRole = ${JSON.stringify(role)}; state.currentUserId = "ME";
    state.overtimePosts = []; state.auditLog = []; state.notifications = []; state.assignments = { [day]: {} };
    state.employees = [{ id: "ME", name: "Me", shift: getShiftForDate(addDays(day, 2)), status: "active", certs: ["paramedic", "emt"], rideUp: [] }];
    state.units = [{ id: "M115", name: "Medic 115", type: "Medic", visible: true, sortOrder: 1 }];
    var gaps = coverageGaps(day, 1); var medic = gaps.find((g) => g.role === "EMTP");
    dom["coverage-list"] = {}; dom["coverage-days"] = { value: "7" };
  `, ctx);
  return { run: (code) => vm.runInContext(code, ctx), calls, ctx };
}

test("sign-up sends one seat to the server and never saves the whole schedule", async () => {
  const { run, calls, ctx } = setup();
  await run("applyForGap(medic.key, gaps)");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.test/api/scheduler/overtime/signup/");
  assert.deepEqual(calls[0].body, { unitId: "M115", date: run("day"), role: "EMTP", reportTime: "07:30", action: "apply" });
  assert.deepEqual([...ctx.log], ["refresh"]);
  assert.equal(ctx.toasts[0][0], "success");
});

test("a refusal shows the server's reason, not success", async () => {
  const { run, ctx } = setup({ refuse: "This seat has already been filled." });
  await run("applyForGap(medic.key, gaps)");
  assert.deepEqual([...ctx.toasts[0]], ["error", "This seat has already been filled."]);
  assert.deepEqual([...ctx.log], []);
});

test("withdraw uses the same endpoint", async () => {
  const { run, calls, ctx } = setup();
  run(`state.overtimePosts = [{ id: "OT-1", unitId: "M115", date: day, role: "EMTP", status: "open", applicants: ["ME"] }]`);
  await run(`withdrawFromGap("OT-1")`);
  assert.equal(calls[0].body.action, "withdraw");
  assert.deepEqual([...ctx.log], ["refresh"]);
});

test("members start on every platoon and see a Sign up button", () => {
  const { run } = setup();
  run("renderCoveragePanel()");
  assert.equal(run("state.coverageShift"), "all");
  assert.match(run(`dom["coverage-list"].innerHTML`), /data-apply-gap="M115\|/);
});

test("officers get Sign up beside Notify only on seats they qualify for", () => {
  const { run } = setup({ role: "supervisor" });
  run(`state.coverageShift = "all"; state.units.push({ id: "E115", name: "E115", type: "Engine", visible: true, sortOrder: 2 }); renderCoveragePanel()`);
  const html = run(`dom["coverage-list"].innerHTML`);
  assert.match(html, /data-apply-gap="M115\|/);
  assert.doesNotMatch(html, /data-apply-gap="E115\|/);
  assert.match(html, /data-notify-gap="E115\|/);
});
