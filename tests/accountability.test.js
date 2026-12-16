// Admin → Accountability: dense table grouped by shift day, exception filter, quick ranges, payroll export URL.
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
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.example/" }, addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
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

const REPORT = `{
  captureKind: "shift_end", start: "2026-12-10", end: "2026-12-11",
  totals: { unitSnapshots: 4, unitsBelowMinimum: 1, overtimeHours: 12, forcedOvertimePosts: 0,
            overtimeHoursByReason: { sick: 12 } },
  snapshots: [
    { shiftDate: "2026-12-10", unitName: "E115", requiredStaff: 4, staffedCount: 4, minimumStaffingMet: true, overtimeHours: 0 },
    { shiftDate: "2026-12-10", unitName: "M115", requiredStaff: 2, staffedCount: 2, minimumStaffingMet: true, overtimeHours: 12 },
    { shiftDate: "2026-12-11", unitName: "E116", requiredStaff: 4, staffedCount: 3, minimumStaffingMet: false, overtimeHours: 0 },
    { shiftDate: "2026-12-11", unitName: "<b>X</b>", requiredStaff: null, staffedCount: 1, minimumStaffingMet: null, overtimeHours: 0 },
  ] }`;

function render(run, exceptionsOnly = false) {
  return run(`
    dom["snapshot-report-message"] = {};
    dom["snapshot-report-summary"] = {};
    dom["snapshot-report-list"] = {};
    state.staffingReport = ${REPORT};
    state.accountabilityExceptionsOnly = ${exceptionsOnly};
    renderStaffingReport();
    ({ message: dom["snapshot-report-message"].textContent, summary: dom["snapshot-report-summary"].innerHTML,
       list: dom["snapshot-report-list"].innerHTML })`);
}

test("report renders one table grouped by shift day, flagging only problems", () => {
  const out = render(setup());
  assert.match(out.message, /Shift-ended snapshots · Thu, Dec 10 through Fri, Dec 11/);
  assert.match(out.summary, /acct-stat is-alert/);
  assert.equal((out.list.match(/class="acct-day"/g) || []).length, 2);
  assert.equal((out.list.match(/acct-row is-below/g) || []).length, 1);
  assert.match(out.list, /Sick-call coverage/);
  assert.match(out.list, /Not rated/);
  assert.ok(!out.list.includes("<b>X</b>"), "unit names are escaped");
});

test("exceptions filter keeps below-minimum and overtime rows only", () => {
  const out = render(setup(), true);
  assert.match(out.list, /M115/);
  assert.match(out.list, /E116/);
  assert.ok(!out.list.includes(">E115<"));
  assert.match(out.list, /overtime \(2\)/);
});

test("quick ranges use shift days and whole months", () => {
  const run = setup();
  assert.deepEqual({ ...run(`accountabilityPresetRange("last14", "2026-12-16")`) }, { start: "2026-12-03", end: "2026-12-16" });
  assert.deepEqual({ ...run(`accountabilityPresetRange("month", "2026-12-16")`) }, { start: "2026-12-01", end: "2026-12-16" });
  assert.deepEqual({ ...run(`accountabilityPresetRange("lastmonth", "2026-03-05")`) }, { start: "2026-02-01", end: "2026-02-28" });
});

test("payroll export URL avoids DRF's reserved format parameter", () => {
  const url = setup()(`payrollExportUrl({ report: "summary", file: "xlsx", captureKind: "shift_end", start: "2026-12-01", end: "2026-12-14" })`);
  assert.equal(url, "https://api.example/api/scheduler/payroll/export/?report=summary&file=xlsx&captureKind=shift_end&start=2026-12-01&end=2026-12-14");
  assert.ok(!/[?&]format=/.test(url));
});
