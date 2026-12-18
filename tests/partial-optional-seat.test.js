// A partial block on an OPTIONAL seat (e.g. 5 hours of voluntary OT while a crew
// member is at training) must not demand the rest of the tour be filled.
// Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup() {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set, JSON,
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
  run(`
    var DATE = "2026-11-18";
    var SHIFT = getShiftForDate(DATE);
    const P = (id, name, certs) => ({ id, name, title: "FF", shift: SHIFT, certs, rideUp: [], status: "active" });
    state.employees = [P("cap", "Cap One", ["officer", "emt"]), P("eng", "Eng One", ["engineer", "emt"]),
                       P("ff", "Ff One", ["emt"]), P("ot", "Ot Person", ["emt"])];
    state.units = [{ id: "E115", name: "Engine 115", type: "Engine", visible: true, sortOrder: 1, minStaff: 2 }];
    state.assignments = { [DATE]: { E115: [
      { ...state.employees[0], _seat: "Officer" },
      { ...state.employees[1], _start: 0, _end: 300, _seat: "Engineer" },
      { ...state.employees[2], _seat: "FF1" },
      { ...state.employees[3], _start: 0, _end: 300, _seat: "FF2", _pay: "OT" },
    ] } };
    state.currentRole = "supervisor"; state.isAuthenticated = true;
    var seatsFor = () => assignPeopleToSeats("Engine", getAssignments(DATE, "E115"), state.units[0], DATE).seats;
    var html = (role) => seatSectionHtml(seatsFor().find((s) => s.pos.role === role), state.units[0], DATE, true);
  `);
  return run;
}

test("an optional seat with a 5-hour block shows no red OPEN row for the other 19 hours", () => {
  const run = setup();
  const h = run(`html("FF2")`);
  assert.ok(h.includes("Ot Person"));
  assert.ok(!h.includes("OPEN"), "optional remainder must not read OPEN");
  assert.ok(!/class="seat-row seat-gap"/.test(h), "optional remainder must not use the red gap style");
  // Still pickable, so another rider can be added for the remaining hours.
  assert.ok(h.includes('data-start="300"') && h.includes('data-end="1440"'));
  assert.ok(h.includes("optional 1300-0800"));
});

test("a required seat with only part of the tour covered still shows the red OPEN row", () => {
  const run = setup();
  const h = run(`html("Engineer")`);
  assert.ok(h.includes("Engineer — OPEN 1300-0800"));
  assert.ok(/class="seat-row seat-gap"/.test(h));
});

test("staffing alerts flag the short required seat but not the partial optional seat", () => {
  const run = setup();
  const msgs = JSON.parse(run(`JSON.stringify(checkPositionStaffing(state.units[0], getAssignments(DATE, "E115"), positionsForUnit(state.units[0]), DATE).map((a) => a.message))`));
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /Engineer partially covered/);
});

test("the daily worksheet lists the OT block and no OPEN row for the optional seat", () => {
  const run = setup();
  const rows = JSON.parse(run(`JSON.stringify(worksheetRowsForDate(DATE).map((r) => [r.kind, r.pos.role, r.person ? r.person.id : null]))`));
  assert.ok(rows.some((r) => r[0] === "assigned" && r[2] === "ot"));
  assert.ok(!rows.some((r) => r[0] === "open" && r[1] === "FF2"));
  assert.ok(rows.some((r) => r[0] === "open" && r[1] === "Engineer"));
});

// "At training": the member stays on duty but is off the seat for part of the
// tour, so the seat opens for those hours and voluntary OT can cover them.
test("Training is a time-off reason and the row menu offers At training (split)", () => {
  const run = setup();
  assert.ok(run(`ABSENCE_REASONS.some((r) => r.code === "TRAINING")`));
  assert.equal(run(`absenceLabel("TRAINING")`), "Training (on duty)");
  run(`HOURS_UI.show = true`);
  const h = run(`html("FF1")`);
  assert.ok(h.includes("seat-training") && h.includes("At training (split)"));
});

test("the training dialog presets Training, part of the tour, first 5 hours", () => {
  const run = setup();
  const h = run(`timeOffDialogHtml(state.employees[2], state.units[0], DATE, { start: 0, end: 1440 }, { training: true })`);
  assert.match(h, /<option value="TRAINING" selected>/);
  assert.match(h, /name="off-span" value="part" checked/);
  assert.match(h, /id="off-end" type="time" step="1800" value="13:00"/);
  assert.ok(h.includes("Record training"));
  const plain = run(`timeOffDialogHtml(state.employees[2], state.units[0], DATE, { start: 0, end: 1440 })`);
  assert.ok(!/value="TRAINING" selected/.test(plain) && /value="full" checked/.test(plain));
});

test("recording training keeps the member's hours and opens the seat for just those hours", () => {
  const run = setup();
  run(`state.assignments[DATE].E115 = [
    { ...state.employees[0], _seat: "Officer" },
    { ...state.employees[1], _seat: "Engineer" },
  ]`);
  run(`applyTimeOff({ personId: "eng", unitId: "E115", from: DATE, to: DATE, start: 0, end: 300, reason: "TRAINING", note: "", openForBackfill: true })`);
  const blocks = JSON.parse(run(`JSON.stringify(getAssignments(DATE, "E115").filter((p) => p.id === "eng").map((p) => [p._off || "", blockOf(p, 1440).start, blockOf(p, 1440).end]))`));
  assert.deepEqual(blocks.sort(), [["", 300, 1440], ["TRAINING", 0, 300]].sort());
  const eng = run(`JSON.stringify(seatsFor().find((s) => s.pos.role === "Engineer").gaps)`);
  assert.deepEqual(JSON.parse(eng), [{ start: 0, end: 300 }]);
  // Voluntary OT fills the 5 hours and the seat is whole again.
  run(`state.assignments[DATE].E115.push({ ...state.employees[3], _start: 0, _end: 300, _seat: "Engineer", _pay: "OT" })`);
  assert.equal(run(`seatsFor().find((s) => s.pos.role === "Engineer").covered`), true);
});
