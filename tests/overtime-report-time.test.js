// Overtime reports 30 minutes before the open hours begin, and every seat's
// requirement reaches the server in the form its sign-up check reads. Medical
// officer overtime and light duty rules are covered here too.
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

const seed = `
  var day = addDays(todayIso(), 2);
  state.currentRole = "supervisor"; state.isAuthenticated = true;
  render = () => {}; persistAppState = () => {}; showToast = () => {};
  state.auditLog = []; state.notifications = []; state.overtimePosts = []; state.assignments = { [day]: {} };
  state.employees = [{ id: "EMP-1", name: "Acting One", title: "FF/EMTP", shift: "A", status: "active",
    certs: ["paramedic", "engineer", "emt"], rideUp: ["officer", "engineer"] }];
  state.units = [{ id: "BC115", name: "Batt 115", type: "Batt", visible: true, sortOrder: 1 }];
  var ictGap = () => coverageGaps(day, 1).find((g) => g.role === "ICT");
`;

test("an ICT seat sent out reports at 07:30 and notifies an acting officer/engineer", () => {
  const run = setup();
  const out = JSON.parse(run(`${seed}
    var gap = ictGap();
    notifyGap(gap.key, [gap]);
    var p = state.overtimePosts[0];
    JSON.stringify({ report: p.reportTime, cap: p.requiredCap,
                     sentTo: [...new Set(state.notifications.map((n) => n.recipientId))] })`));
  assert.deepEqual(out, { report: "07:30", cap: "officer|engineer", sentTo: ["EMP-1"] });
});

test("report time follows the hours being sent out and the unit's own start", () => {
  const run = setup();
  assert.equal(run(`reportTimeFor(null, [{ start: 240, end: 1440 }])`), "11:30");
  assert.equal(run(`reportTimeFor({ tourStartHour: 18 })`), "17:30");
  assert.equal(run(`reportTimeFor({ tourStartHour: 0 })`), "23:30");
});

test("re-sending an old post replaces its 06:30", () => {
  const run = setup();
  assert.equal(run(`${seed}
    state.overtimePosts = [{ id: "OT-1", unitId: "BC115", date: day, role: "ICT", status: "open",
      requiredCap: "officer|engineer", reportTime: "06:30", applicants: [], notifiedAt: null }];
    var gap2 = ictGap();
    notifyAllGapsOnDate(day, [gap2]);
    state.overtimePosts[0].reportTime`), "07:30");
});

test("the award notice carries the report time", () => {
  const run = setup();
  const msg = run(`${seed}
    var gap3 = ictGap();
    notifyGap(gap3.key, [gap3]);
    awardOvertime(state.overtimePosts[0].id, "EMP-1");
    state.notifications.find((n) => /awarded/.test(n.subject)).message`);
  assert.match(msg, /Report at 07:30\./);
});

test("every seat requirement is a known qualification", () => {
  const run = setup();
  const unknown = JSON.parse(run(`JSON.stringify(Object.values(UNIT_POSITION_REQUIREMENTS).flat()
    .flatMap((p) => [].concat(p.cap || [], p.otCap || [])).filter((c) => !employeeRoles.includes(c)))`));
  assert.deepEqual(unknown, []);
});

const mofSeed = seed + `
  state.units = [{ id: "MOF115", name: "MOF 115", type: "MOF", visible: true, sortOrder: 1 }];
  var E = (id, certs, extra) => ({ id, name: id, title: "FF", shift: "A", status: "active", certs, rideUp: [], ...extra });
  state.employees = [E("CAPT", ["officer", "emt"]), E("MEDOFF", ["mof"]), E("ACTING", ["emt"], { rideUp: ["mof"] }),
                     E("LTD", ["mof"], { lightDutyStart: addDays(day, -5) })];
  var mofGap = () => coverageGaps(day, 1)[0];
`;

test("MOF overtime goes only to medical officers who are not on light duty", () => {
  const run = setup();
  const out = JSON.parse(run(`${mofSeed}
    state.overtimePosts = [{ id: "OT-M", unitId: "MOF115", date: day, role: "MOF", status: "open",
      requiredCap: "officer", reportTime: "06:30", applicants: [], notifiedAt: null }];
    var m = mofGap(); notifyGap(m.key, [m]);
    JSON.stringify({ cap: state.overtimePosts[0].requiredCap,
      sentTo: [...new Set(state.notifications.map((n) => n.recipientId))].sort() })`));
  assert.deepEqual(out, { cap: "mof", sentTo: ["ACTING", "MEDOFF"] });
});

test("an awarded medical officer covers the seat, and a placed officer still does", () => {
  const run = setup();
  for (const id of ["MEDOFF", "CAPT"]) {
    assert.equal(run(`${mofSeed}
      state.assignments[day].MOF115 = [{ ...employeeById("${id}") }]; coverageGaps(day, 1).length`), 0);
  }
});

test("light duty ends the day after its last date, and blocks an award", () => {
  const run = setup();
  assert.deepEqual(JSON.parse(run(`${seed}
    state.employees[0].lightDutyStart = addDays(day, -3);
    state.employees[0].lightDutyEnd = day;
    var during = canApplyToGap(ictGap(), "EMP-1");
    state.overtimePosts = [{ id: "OT-1", unitId: "BC115", date: day, role: "ICT", status: "open", applicants: ["EMP-1"] }];
    awardOvertime("OT-1", "EMP-1");
    var status = state.overtimePosts[0].status;
    state.employees[0].lightDutyEnd = addDays(day, -1);
    JSON.stringify({ during, status, after: canApplyToGap(ictGap(), "EMP-1") })`)),
    { during: false, status: "open", after: true });
});
