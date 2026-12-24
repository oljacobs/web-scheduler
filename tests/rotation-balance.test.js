// Paramedic rotation balance: board chips, template suffix, report table, self-view.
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

const DATA = `{
  start: "2026-10-01", end: "2027-09-30", countedFrom: "2026-12-07", scheduledFrom: "2026-12-17", includeOvertime: true, scope: "all",
  medicUnits: ["Medic 115"], otherUnits: ["Engine 115"],
  rows: [
    { employeeId: "P1", name: "Pat <b>", shift: "A", medicHours: 504, otherHours: 96, scheduledMedicHours: 24, scheduledOtherHours: 0, medicShare: 0.84, band: "out_of_balance", lastMedicDate: "2026-12-14", lastOtherDate: "2026-10-30" },
    { employeeId: "P2", name: "Riley", shift: "B", medicHours: 300, otherHours: 300, scheduledMedicHours: 0, scheduledOtherHours: 0, medicShare: 0.5, band: "balanced", lastMedicDate: null, lastOtherDate: null },
    { employeeId: "P3", name: "New Hire", shift: "C", medicHours: 24, otherHours: 0, scheduledMedicHours: 0, scheduledOtherHours: 0, medicShare: 1, band: "out_of_balance", lastMedicDate: null, lastOtherDate: null },
    { employeeId: "P4", name: "No Shifts", shift: "C", medicHours: 0, otherHours: 0, scheduledMedicHours: 0, scheduledOtherHours: 0, medicShare: null, band: "no_hours", lastMedicDate: null, lastOtherDate: null },
  ] }`;

test("fiscal year starts October 1 and is named by its end year", () => {
  const run = setup();
  assert.equal(run(`fiscalYearFor("2026-10-01")`), 2027);
  assert.equal(run(`fiscalYearFor("2026-09-30")`), 2026);
});

test("officers see a banded chip from the first shift; no-hours people and non-officers see none", () => {
  const run = setup();
  run(`state.currentRole = "supervisor"; state.rotationBalance = ${DATA};`);
  const chip = run(`rotationChipHtml("P1")`);
  assert.match(chip, /Medic 84%/);
  assert.match(chip, /badge-danger/);
  assert.match(run(`rotationChipHtml("P2")`), /badge-success/);
  assert.match(run(`rotationChipHtml("P3")`), /Medic 100%/);
  assert.match(run(`rotationChipHtml("P4")`), /Medic –/);                  // in the rotation, no counted hours: chip stays
  assert.equal(run(`rotationChipHtml("NOPE")`), "");
  assert.equal(run(`rotationOptionSuffix("P2")`), " · Medic 50%");
  run(`state.currentRole = "employee";`);
  assert.equal(run(`rotationChipHtml("P1")`), "");
  assert.equal(run(`rotationOptionSuffix("P1")`), "");
});

test("a member's own row shows on their home panel; others get nothing", () => {
  const run = setup();
  run(`state.rotationBalance = ${DATA}; state.rotationBalance.scope = "self"; state.currentUserId = "P2";`);
  const html = run(`renderRotationSelf()`);
  assert.match(html, /Your medic balance · FY2027/);
  assert.match(html, /50% medic/);
  run(`state.currentUserId = "X9";`);
  assert.equal(run(`renderRotationSelf()`), "");
});

test("report table filters by shift, escapes names, and lists counted units", () => {
  const run = setup();
  const html = run(`
    dom["rotation-message"] = {}; dom["rotation-list"] = { innerHTML: "", querySelectorAll: () => [] };
    usesSchedulerApi = () => true;
    state.rotationReport = ${DATA};
    state.rotationPlatoon = "all";
    renderRotationReport();
    const all = dom["rotation-list"].innerHTML;
    state.rotationPlatoon = "B";
    renderRotationReport();
    JSON.stringify({ all, b: dom["rotation-list"].innerHTML });
  `);
  const { all, b } = JSON.parse(html);
  assert.match(all, /Pat &lt;b&gt;/);
  assert.doesNotMatch(all, /Pat <b>/);
  assert.match(all, /84%/);
  assert.match(all, /Counted as medic: Medic 115/);
  assert.doesNotMatch(b, /Pat/);
  assert.match(b, /Riley/);
});

test("signing in loads the balance once identity is set (regression: chips never appeared)", async () => {
  const run = setup();
  run(`
    var calls = [];
    usesSchedulerApi = () => true;
    schedulerApiHeaders = async () => ({});
    fetchGraphProfile = async () => ({ displayName: "Oren", mail: "o@d7fr.org", id: "x", jobTitle: "Batt. Chief" });
    syncEmployeeFromEntraProfile = () => ({ id: "B1", title: "Batt. Chief", isSupervisor: true });
    baselineDisplayedSeatRoles = () => 0;
    fetch = async (url) => { calls.push(String(url)); return { ok: true, json: async () => ({ scope: "all", rows: [] }) }; };
  `);
  await run(`setAuthFromToken("t", { name: "Oren", username: "o@d7fr.org" })`);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(run(`calls.some((u) => u.includes("/rotation-balance/"))`));
});

test("chips follow board placements through the viewed day, including moves", () => {
  const run = setup();
  run(`
    state.currentRole = "supervisor";
    state.rotationBalance = ${DATA};
    state.units = [
      { id: "M115", name: "Medic 115", type: "Medic", printCategoryEffective: "medical", scheduleClass: "operations" },
      { id: "E115", name: "Engine 115", type: "Engine", printCategoryEffective: "suppression", scheduleClass: "operations" },
    ];
    // P2 has 300 medic / 300 other worked. Scheduled: Dec 17 and Dec 19 on E115.
    state.assignments = {
      "2026-12-16": { M115: [{ id: "P2" }] },             // before scheduledFrom: already in server totals
      "2026-12-17": { E115: [{ id: "P2" }] },
      "2026-12-19": { E115: [{ id: "P2" }], M115: [{ id: "P2", _off: "PTO" }] },
    };
  `);
  assert.match(run(`rotationChipHtml("P2", "2026-12-15")`), /Medic 50%/);   // past day: worked only
  const p19 = run(`JSON.stringify(rotationProjection("P2", "2026-12-19"))`);
  const { medic, other } = JSON.parse(p19);
  assert.equal(medic, 300);
  assert.equal(other, 348);                                                  // two 24h engine tours, PTO ignored
  assert.match(run(`rotationChipHtml("P2", "2026-12-19")`), /Medic 46%/);
  // Move P2 from the engine to the medic on Dec 19: the chip follows.
  run(`state.assignments["2026-12-19"] = { M115: [{ id: "P2" }] };`);
  assert.match(run(`rotationChipHtml("P2", "2026-12-19")`), /Medic 50%/);
});

test("partial blocks count their hours on the board", () => {
  const run = setup();
  run(`
    state.rotationBalance = ${DATA};
    state.units = [{ id: "M115", name: "Medic 115", type: "Medic", scheduleClass: "operations" }];
    state.assignments = { "2026-12-17": { M115: [{ id: "P2", _start: 0, _end: 300 }] } };
  `);
  assert.equal(JSON.parse(run(`JSON.stringify(rotationBoardHours("P2", "2026-12-17"))`)).medic, 5);
});

test("only M115/M115B count as medic on the board; M116 counts on neither side", () => {
  const run = setup();
  run(`
    state.rotationBalance = Object.assign(${DATA}, { medicUnitCodes: ["M115", "M115B"] });
    state.units = [
      { id: "M115B", name: "Medic 115B", type: "Medic", printCategoryEffective: "medical", scheduleClass: "operations" },
      { id: "M116", name: "Medic 116", type: "Medic", printCategoryEffective: "medical", scheduleClass: "operations" },
      { id: "E116", name: "Engine 116", type: "Engine", printCategoryEffective: "suppression", scheduleClass: "operations" },
    ];
    state.assignments = {
      "2026-12-17": { M115B: [{ id: "P2" }] },
      "2026-12-18": { M116: [{ id: "P2" }] },
      "2026-12-19": { E116: [{ id: "P2" }] },
    };
  `);
  const hours = JSON.parse(run(`JSON.stringify(rotationBoardHours("P2", "2026-12-19"))`));
  assert.deepEqual(hours, { medic: 24, other: 24 });
  assert.equal(run(`rotationSide({ id: "M116", name: "Medic 116", type: "Medic" }, { })`), "skip");
  assert.equal(run(`rotationSide({ id: "X1", name: "M115", type: "Medic" }, { })`), "medic");
});
