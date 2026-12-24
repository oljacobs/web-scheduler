// A light-duty member in "Off this tour" must show their name: the "set by their
// light-duty dates" text used to be a no-shrink item that pushed it off the Bench.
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
    state.employees = [{ id: "ld", name: "Lee Duty", title: "FF", shift: getShiftForDate(DATE), certs: ["emt"],
                         rideUp: [], status: "active", lightDutyStart: "2026-11-01" }];
    state.units = [{ id: "E115", name: "Engine 115", type: "Engine", visible: true, sortOrder: 1, minStaff: 2 }];
    state.assignments = { [DATE]: { E115: [{ ...state.employees[0], _seat: "FF1" }] } };
    state.currentRole = "supervisor"; state.isAuthenticated = true;
  `);
  return run;
}

test("a light-duty row leads with the name and keeps the reason in the shrinkable detail text", () => {
  const html = setup()("offBoardHtml(DATE)");
  assert.match(html, /<span class="off-chip">LTD<\/span>/);
  assert.match(html, /<strong>Lee Duty<\/strong>\s*<small>Light duty \(set by their light-duty dates\)/);
  assert.match(html, /title="Lee Duty — Light duty \(set by their light-duty dates\)"/);
  // Nothing after the name block competes with it for width, and there is no ×.
  assert.match(html, /<\/small><\/span>\s*<\/div>/);
  assert.doesNotMatch(html, /data-remove-assignment/);
});
