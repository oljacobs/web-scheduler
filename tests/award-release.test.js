// Taking an awarded member off the schedule reopens the overtime seat.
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
  state.auditLog = [];
  state.overtimePosts = [{ id: "OT-1", unitId: "U1", date: day, role: "Officer", status: "awarded",
    approvedEmployeeId: "EMP-1", applicants: ["EMP-1", "EMP-2"], notifiedAt: "2026-11-29T00:00:00Z" }];
  state.assignments = { [day]: { U1: [{ id: "EMP-1", _type: "overtime" }] } };
`;

test("an award stands while the member is still on that unit", () => {
  const run = setup();
  assert.equal(run(`${seed} awardIsHeld(state.overtimePosts[0])`), true);
  assert.equal(run(`reconcileAwardedPosts()`), 0);
  assert.equal(run(`state.overtimePosts[0].status`), "awarded");
});

test("removing the awarded member reopens the seat and keeps other applicants", () => {
  const run = setup();
  const out = JSON.parse(run(`${seed}
    state.assignments[day].U1 = [];
    var held = awardIsHeld(state.overtimePosts[0]);
    var n = reconcileAwardedPosts();
    var p = state.overtimePosts[0];
    JSON.stringify({ held, n, status: p.status, approved: p.approvedEmployeeId, applicants: p.applicants,
                     audit: state.auditLog.length })`));
  assert.deepEqual(out, { held: false, n: 1, status: "open", approved: null, applicants: ["EMP-2"], audit: 1 });
});

test("an absence on the day also releases the award", () => {
  const run = setup();
  assert.equal(run(`${seed} state.assignments[day].U1[0]._off = true; awardIsHeld(state.overtimePosts[0])`), false);
});

test("a date whose schedule isn't loaded is left alone", () => {
  const run = setup();
  assert.equal(run(`${seed} state.assignments = {}; reconcileAwardedPosts()`), 0);
  assert.equal(run(`state.overtimePosts[0].status`), "awarded");
});
