// Trade requests are never gated by qualifications or seat fit; the approving
// officer sees a warning and decides. Run: node --test tests/
// Loads app.js into a stubbed browser context -- no DOM, no network, no API.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load() {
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
  return ctx;
}

// Medic 1 is staffed by a paramedic (medA) and an EMT. medA wants to trade the
// day away. spareEmt is an EMT only, so taking medA's place leaves the medic's
// required paramedic seat uncovered.
function setup() {
  const ctx = load();
  const run = (code) => vm.runInContext(code, ctx);
  run(`
    var DATE = "2026-11-18";
    var SHIFT = getShiftForDate(DATE);
    const P = (id, name, title, certs, extra) => ({ id, name, title, shift: SHIFT, certs, rideUp: [], status: "active", ...(extra || {}) });
    state.employees = [
      P("cap", "Cap Officer", "Captain", ["officer", "emt"]),
      P("eng", "Eng Driver", "Engineer", ["engineer", "emt"]),
      P("medA", "Medic A", "FF/EMTP", ["paramedic", "emt"]),
      P("emtA", "Emt A", "FF/EMT", ["emt"]),
      P("spareMed", "Spare Medic", "FF/EMTP", ["paramedic", "emt"]),
      P("spareEmt", "Spare Emt", "FF/EMT", ["emt"]),
      P("gone", "Gone Member", "FF/EMT", ["emt"], { status: "archived" }),
    ];
    const U = (id, name, type, sortOrder) => ({ id, name, type, visible: true, sortOrder, minStaff: 2 });
    state.units = [U("E1", "Engine 1", "Engine", 1), U("M1", "Medic 1", "Medic", 2)];
    const A = (id, seat) => ({ ...state.employees.find((e) => e.id === id), _seat: seat });
    state.assignments = { [DATE]: {
      E1: [A("cap", "Officer"), A("eng", "Engineer")],
      M1: [A("medA", "EMTP"), A("emtA", "EMT")],
    } };
    state.trades = []; state.shiftDebts = [];
    state.isAuthenticated = true;
    render = () => {}; persistAppState = () => {}; showToast = () => {};
    queueNotification = () => {}; addAudit = () => {};
    var draft = (partnerId) => ({ id: "TR-1", employeeId: "medA", partnerId, date: DATE, unitId: "M1",
      role: "paramedic", status: "posted", type: partnerId ? "direct" : "trade" });
  `);
  return run;
}

test("a member who does not fit the poster's seat can still be asked and can accept", () => {
  const run = setup();
  // Seat check fails, but that no longer gates the request.
  assert.equal(run(`tradeCrewIsLegal(draft("spareEmt"), employeeById("spareEmt"))`), false);
  assert.equal(run(`canAcceptTrade(draft("spareEmt"), "spareEmt")`), true);
  assert.equal(run(`canAcceptTrade(draft(null), "spareEmt")`), true);
  // A fully qualified member is of course still eligible.
  assert.equal(run(`canAcceptTrade(draft("spareMed"), "spareMed")`), true);
});

test("the direct-trade partner list includes members regardless of qualifications", () => {
  const run = setup();
  const ids = run(`activeEmployees()
    .filter((e) => canAcceptTrade(draft(e.id), e.id)).map((e) => e.id).sort().join(",")`);
  assert.equal(ids, "spareEmt,spareMed");
});

test("real conflicts still block: own shift, already scheduled, archived, not the named partner", () => {
  const run = setup();
  assert.equal(run(`canAcceptTrade(draft("medA"), "medA")`), false);        // own shift
  assert.equal(run(`canAcceptTrade(draft("eng"), "eng")`), false);          // working that date
  assert.equal(run(`canAcceptTrade(draft("gone"), "gone")`), false);        // archived
  assert.equal(run(`canAcceptTrade(draft("spareMed"), "spareEmt")`), false); // sent to someone else
  assert.equal(run(`canAcceptTrade({ ...draft(null), status: "accepted" }, "spareEmt")`), false);
});

test("officer approval of a seat-short trade warns and respects the officer's choice", async () => {
  const run = setup();
  run(`state.currentRole = "supervisor";
       state.trades = [{ ...draft(null), id: "TR-2", partnerId: "spareEmt", status: "accepted" }];
       var asked = 0;`);

  run(`window.confirm = () => { asked += 1; return false; }`);
  await run(`approveTrade("TR-2")`);
  assert.equal(run(`asked`), 1);
  assert.equal(run(`tradeById("TR-2").status`), "accepted");
  assert.equal(run(`getAssignments(DATE, "M1").map((p) => p.id).sort().join(",")`), "emtA,medA");

  run(`window.confirm = () => { asked += 1; return true; }`);
  await run(`approveTrade("TR-2")`);
  assert.equal(run(`asked`), 2);
  assert.equal(run(`tradeById("TR-2").status`), "approved");
  assert.equal(run(`getAssignments(DATE, "M1").map((p) => p.id).sort().join(",")`), "emtA,spareEmt");
});

test("officer approval of a fully covered trade does not prompt", async () => {
  const run = setup();
  run(`state.currentRole = "supervisor";
       state.trades = [{ ...draft(null), id: "TR-3", partnerId: "spareMed", status: "accepted" }];
       var asked = 0; window.confirm = () => { asked += 1; return false; };`);
  await run(`approveTrade("TR-3")`);
  assert.equal(run(`asked`), 0);
  assert.equal(run(`tradeById("TR-3").status`), "approved");
});

test("employees cannot approve trades", async () => {
  const run = setup();
  run(`state.currentRole = "employee";
       state.trades = [{ ...draft(null), id: "TR-4", partnerId: "spareMed", status: "accepted" }];`);
  await run(`approveTrade("TR-4")`);
  assert.equal(run(`tradeById("TR-4").status`), "accepted");
});
