// Clear a unit to the Bench. Run: node --test tests/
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
  const run = (code) => vm.runInContext(code, ctx);
  run(`state.employees = []; seedEmployees(); state.units = defaultUnits();
       state.currentRole = "supervisor"; state.isAuthenticated = true; state.currentView = "day";
       var DATE = "2026-11-18";
       var DUTY = state.employees.filter(e => e.shift === getShiftForDate(DATE)).slice(0, 12);
       var OFFPLATOON = state.employees.find(e => e.shift !== getShiftForDate(DATE));
       state.assignments = { [DATE]: {} };
       render = () => {}; persistAppState = () => {}; showToast = () => {};`);
  return run;
}

test("clearing a unit sends its crew to the Bench and keeps PTO rows", () => {
  const run = setup();
  const res = JSON.parse(run(`
    state.assignments[DATE].E1 = [{ ...DUTY[0] }, { ...DUTY[1] }, { ...DUTY[2], _off: "PTO" }];
    const names = clearUnitToBench(DATE, "E1");
    const bench = displacedForDate(DATE).map(d => d.person.id);
    JSON.stringify({ names: names.length, left: getAssignments(DATE, "E1").map(p => p.id),
      bench0: bench.includes(DUTY[0].id), bench1: bench.includes(DUTY[1].id), pto: bench.includes(DUTY[2].id),
      manual: getAssignments(DATE, "E1").every(p => p._src === "manual") })`));
  assert.equal(res.names, 2);
  assert.deepEqual(res.left, [run(`DUTY[2].id`)]);
  assert.equal(res.bench0, true);
  assert.equal(res.bench1, true);
  assert.equal(res.pto, false);
  assert.equal(res.manual, true);
});

test("the Bench lists cleared members even when no unit has crew left", () => {
  const run = setup();
  assert.equal(run(`
    state.assignments[DATE].E1 = [{ ...DUTY[0] }];
    clearUnitToBench(DATE, "E1");
    displacedForDate(DATE).some(d => d.person.id === DUTY[0].id)`), true);
});

test("an off-platoon member cleared from a unit stays on the Bench until re-seated", () => {
  const run = setup();
  assert.equal(run(`
    state.assignments[DATE].E1 = [{ ...DUTY[0] }, { ...OFFPLATOON }];
    state.assignments[DATE].E2 = [{ ...DUTY[3] }];
    clearUnitToBench(DATE, "E1");
    displacedForDate(DATE).some(d => d.person.id === OFFPLATOON.id)`), true);
  assert.equal(run(`
    state.assignments[DATE].E2.push({ ...OFFPLATOON });
    displacedForDate(DATE).some(d => d.person.id === OFFPLATOON.id)`), false);
});

test("Clear shows only for supervisors on a unit with working crew", () => {
  const run = setup();
  assert.equal(run(`unitClearControlHtml(unitById("E1"), DATE)`), "");
  run(`state.assignments[DATE].E1 = [{ ...DUTY[0] }]`);
  assert.match(run(`unitClearControlHtml(unitById("E1"), DATE)`), /data-clear-unit="E1"/);
  run(`state.currentRole = "member"`);
  assert.equal(run(`unitClearControlHtml(unitById("E1"), DATE)`), "");
});
