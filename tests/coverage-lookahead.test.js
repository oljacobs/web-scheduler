// The Coverage tab's "Look ahead (days)" box must honour long windows, not cap at 60.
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

test("look-ahead keeps values up to 365 days", () => {
  const run = setup();
  assert.equal(run(`coverageLookAheadDays("365")`), 365);
  assert.equal(run(`coverageLookAheadDays("90")`), 90);
  assert.equal(run(`coverageLookAheadDays("61")`), 61);
});

test("look-ahead clamps above 365 and falls back to 14 for blank or bad input", () => {
  const run = setup();
  assert.equal(run(`coverageLookAheadDays("1000")`), 365);
  assert.equal(run(`coverageLookAheadDays("")`), 14);
  assert.equal(run(`coverageLookAheadDays("0")`), 14);
  assert.equal(run(`coverageLookAheadDays("abc")`), 14);
});

test("summary and list cover the full window the user typed", () => {
  const run = setup();
  const out = JSON.parse(run(`
    state.employees = []; seedEmployees(); state.units = defaultUnits();
    state.currentRole = "supervisor"; state.coverageShift = "all";
    var days = { value: "365" }, summary = { textContent: "" }, list = { innerHTML: "", querySelectorAll: () => [] };
    dom["coverage-days"] = days; dom["coverage-summary"] = summary; dom["coverage-list"] = list;
    renderCoveragePanel();
    var gaps = coverageGaps(todayIso(), 365);
    var last = gaps.reduce((m, g) => (g.date > m ? g.date : m), "");
    JSON.stringify({ summary: summary.textContent, last, edge: addDays(todayIso(), 364) })`));
  assert.match(out.summary, /next 365 days/);
  assert.equal(out.last, out.edge);
});
