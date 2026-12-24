// An expired card keeps a member out of the seats that need it. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup() {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const alerts = [];
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "" }, addEventListener: noop, location: { origin: "http://x" }, alert: (m) => alerts.push(m), confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: () => Promise.reject(new Error("no network in tests")),
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  run(seed);
  return Object.assign(run, { alerts, json: (code) => JSON.parse(run(`JSON.stringify(${code})`)) });
}

const seed = `
  render = () => {}; persistAppState = () => {}; var toasts = []; showToast = (m) => toasts.push(m);
  document.querySelectorAll = () => [];
  var day = addDays(todayIso(), 2);
  var past = addDays(todayIso(), -1);
  var person = (id, name, certs) => ({ id, name, certs, rideUp: [], status: "active", shift: "A", title: "Engineer" });
  state.employees = [person("EXP", "Lapsed <Pat>", ["engineer", "emt"]), person("OK", "Good Sam", ["engineer", "emt"])];
  state.units = [{ id: "E", name: "E1", type: "Engine", visible: true, minStaff: 2 }, { id: "M", name: "M1", type: "Medic", visible: true, minStaff: 2 }];
  state.assignments = { [day]: {} };
  state.currentRole = "supervisor";
  setCertificationLimits({ EXP: { driver: past, ems: past }, OK: { driver: addDays(todayIso(), 100) } });
  var unit = unitById("E"), medic = unitById("M");
  var engineer = positionsForUnit(unit).find((p) => p.role === "Engineer");
  var place = (u, id, seat, extra) => { state.assignments[day][u] = [...getAssignments(day, u), { ...employeeById(id), _seat: seat, ...extra }]; };
`;

test("which seats a card closes", () => {
  const run = setup();
  const why = (u, role, date = "day") => run(`certSeatBlock(employeeById("EXP"), ${u}, "${role}", ${date})`);
  assert.match(why("unit", "Engineer"), /^Driver license expired /);
  assert.match(why("medic", "EMTP"), /^NREMT\/Texas expired /);
  assert.match(why("medic", "EMT"), /^Driver license expired .* · NREMT\/Texas expired /);
  assert.match(why('{ type: "Batt" }', "ICT"), /^Driver license/);
  assert.match(why('{ type: "MOF" }', "MOF"), /^Driver license/);
  assert.match(why('{ type: "Brush" }', "Driver"), /Driver license/);
  assert.match(why('{ type: "Special" }', "ENGINEER2"), /Driver license/);
  assert.equal(why("unit", "FF1"), "");
  assert.equal(why('{ type: "Batt" }', "BC"), "");
  assert.equal(why("unit", "Engineer", "past"), "");       // correcting an old day
  assert.equal(run(`certSeatBlock({ id: "NOBODY" }, unit, "Engineer", day)`), "");
});

test("a card is good through its date", () => {
  const run = setup();
  run(`setCertificationLimits({ EXP: { driver: day } })`);
  assert.equal(run(`certSeatBlock(employeeById("EXP"), unit, "Engineer", day)`), "");
  assert.match(run(`certSeatBlock(employeeById("EXP"), unit, "Engineer", addDays(day, 1))`), /expires/);
});

test("the picker greys the member out with the reason", () => {
  const run = setup();
  const html = run(`seatDropdownOptions(engineer, unit, day)`);
  assert.match(html, /<option value="OK">/);
  assert.doesNotMatch(html, /value="EXP"/);
  assert.match(html, /<option value="" disabled>Lapsed &lt;Pat&gt; — Driver license expired/);
  assert.match(run(`seatDropdownOptions(positionsForUnit(unit).find((p) => p.role === "FF1"), unit, day)`), /value="EXP"/);
});

test("moves, swaps and the bench keep to it", () => {
  const run = setup();
  run(`place("E", "EXP", "FF1")`);
  const seat = `{ kind: "seat", date: day, unitId: "E", personId: "EXP", startMinute: 0, role: "FF1" }`;
  let keys = run.json(`[...boardMoveTargets(${seat}).keys()]`);
  assert.ok(keys.includes("E|FF2"));
  assert.ok(!keys.some((k) => k === "E|Engineer" || k.startsWith("M|")), keys.join());
  run(`place("E", "OK", "Engineer")`);
  assert.ok(!run.json(`[...boardMoveTargets(${seat}).keys()]`).includes("E|Engineer"));
  // and from the other side: the engineer can't swap them up either
  assert.ok(!run.json(`[...boardMoveTargets({ kind: "seat", date: day, unitId: "E", personId: "OK", startMinute: 0, role: "Engineer" }).keys()]`).includes("E|FF1"));
  run(`state.assignments[day] = {}`);
  keys = run.json(`[...boardMoveTargets({ kind: "bench", date: day, employeeId: "EXP" }).keys()]`);
  assert.deepEqual(keys, ["E|FF1", "E|FF2", "E|FF3"]);
});

test("placing on a unit looks at the seat they would land in", () => {
  const run = setup();
  assert.equal(run(`moveDisplacedPerson({ date: day, employeeId: "EXP", toUnitId: "E" })`), false);
  assert.match(run.alerts[0], /Lapsed <Pat> can't take this seat\. Driver license expired/);
  assert.equal(run(`getAssignments(day, "E").length`), 0);
  assert.equal(run(`moveDisplacedPerson({ date: day, employeeId: "EXP", toUnitId: "E", role: "FF1" })`), true);
  assert.equal(run(`moveDisplacedPerson({ date: day, employeeId: "OK", toUnitId: "E" })`), true);
});

test("overtime lists and awards leave them out", () => {
  const run = setup();
  assert.deepEqual(run.json(`eligibleForGap({ unitId: "E", role: "Engineer", cap: "engineer", date: day }).map((e) => e.id)`), ["OK"]);
  assert.deepEqual(run.json(`eligibleForGap({ unitId: "E", role: "FF1", cap: null, date: day }).map((e) => e.id)`), ["EXP", "OK"]);
  run(`state.overtimePosts = [{ id: "P", unitId: "E", date: day, role: "Engineer", status: "open", applicants: ["EXP"] }]; awardOvertime("P", "EXP")`);
  assert.equal(run(`state.overtimePosts[0].status`), "open");
  assert.match(run(`toasts[0]`), /Driver license expired/);
  assert.match(run(`ownCertNote("EXP")`), /need a license aren't listed.*need it aren't listed/);
  assert.equal(run(`ownCertNote("OK")`), "");
});

test("a pushed crew drops only a card that has already lapsed", () => {
  const run = setup();
  run(`state.staffingTemplates = ["A", "B", "C"].map((shift) => ({ unitId: "E", shift, seats: { Engineer: "EXP", FF1: "OK" } }))`);
  assert.deepEqual(run.json(`crewFromTemplate("E", day).map((p) => p.id)`), ["OK"]);
  assert.deepEqual(run.json(`lapsedTemplateMembers([{ date: day, unitId: "E" }])`), ["Lapsed <Pat> (E1)"]);
  run(`setCertificationLimits({ EXP: { driver: todayIso() } })`);
  assert.deepEqual(run.json(`crewFromTemplate("E", day).map((p) => p.id)`), ["EXP", "OK"]);
});

test("someone already in the seat stays there and is marked", () => {
  const run = setup();
  run(`place("E", "EXP", "Engineer")`);
  const html = run(`seatRowHtml(engineer, getAssignments(day, "E")[0], unit, day, true, true)`);
  assert.match(html, /seat-cert-flag">Driver license expired/);
  assert.equal(run(`assignPeopleToSeats("Engine", getAssignments(day, "E"), unit, day).seats[1].person.id`), "EXP");
});
