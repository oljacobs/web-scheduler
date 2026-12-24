// The mandatory list comes back from supervisors as an Excel file, or as a CSV
// Excel has saved with its own date format. Both must import.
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
  vm.runInContext(`
    render = () => {}; persistAppState = () => {}; showToast = () => {};
    state.currentRole = "supervisor"; state.isAuthenticated = true; state.auditLog = [];
    dom["mandatory-import-message"] = {}; dom["mandatory-import-file"] = {};
    state.employees = ["one", "two", "three"].map((n) => ({ id: n, name: n, email: n + "@d7fr.org", shift: "A", status: "active", certs: [] }));
    var day = "2027-01-05"; while (mandatoryEligibleShift(day) !== "A") day = addDays(day, 1);
    var [y, m, d] = day.split("-").map(Number);
    var line = (date, spot, who) => [date, getShiftForDate(day), "A", spot, who, spot === "Primary" ? 1 : 2, ""].join(",");
    var sheet = (...lines) => ["date,onDutyPlatoon,mandatoryPlatoon,designation,employeeEmailOrBadge,order,notes", ...lines].join("\\n");
    var apply = (text) => { state.mandatoryImportPreview = previewMandatoryImport(text); applyMandatoryImport(); };
    var picks = () => state.mandatoryBackfill.map((p) => p.order + ":" + p.employeeId).sort().join(" ");
  `, ctx);
  return { ctx, run: (code) => vm.runInContext(code, ctx) };
}

test("dates in Excel's own CSV form import as the same day", () => {
  const { run } = setup();
  const out = JSON.parse(run(`JSON.stringify(previewMandatoryImport(sheet(line(m + "/" + d + "/" + y, "Primary", "ONE@d7fr.org "))))`));
  assert.deepEqual(out.errors, []);
  assert.equal(out.validRows[0].date, run("day"));
});

test("a date that does not exist is refused, and blank rows are ignored", () => {
  const { run } = setup();
  assert.equal(run(`mandatoryDateIso("2/30/2027")`), "");
  assert.equal(run(`mandatoryDateIso("13/1/2027")`), "");
  assert.equal(run(`mandatoryDateIso("1/5/27")`), "2027-01-05");
  const out = JSON.parse(run(`JSON.stringify(previewMandatoryImport(sheet(line("soon", "Primary", "one@d7fr.org"), line("soon", "Secondary", ""))))`));
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0].message, /Row 2: "soon" is not a date/);
});

test("a workbook is read from the sheet with the template columns, dates as day numbers", () => {
  const { ctx, run } = setup();
  ctx.window.XLSX = {
    read: () => ({ SheetNames: ["Notes", "List"], Sheets: { Notes: [["hello"]], List: [
      ["date", "onDutyPlatoon", "mandatoryPlatoon", "designation", "employeeEmailOrBadge", "order", "notes"],
      ["", "", "", "", "", "", ""],
      [46392, "B", "A", "Primary", "one@d7fr.org ", 1, ""]] } }),
    utils: { sheet_to_json: (ws) => ws },
    SSF: { parse_date_code: (n) => { assert.equal(n, 46392); return { y: 2027, m: 1, d: 5 }; } },
  };
  const rows = JSON.parse(run("JSON.stringify(parseMandatoryWorkbook(new ArrayBuffer(0)))"));
  assert.equal(rows.length, 2, "blank rows stay, so row numbers match Excel's");
  assert.deepEqual([rows[1].date, rows[1].employeeemailorbadge, rows[1].order], ["2027-01-05", "one@d7fr.org", "1"]);
});

test("one person in both spots keeps the first and warns instead of blocking the file", () => {
  const { run } = setup();
  const out = JSON.parse(run(`JSON.stringify(previewMandatoryImport(sheet(line(day, "Primary", "one@d7fr.org"), line(day, "Secondary", "one@d7fr.org"))))`));
  assert.equal(out.errors.length, 0);
  assert.deepEqual(out.validRows.map((r) => r.order), [1]);
  assert.match(out.warnings[0].message, /secondary spot stays empty/);
});

test("a corrected sheet replaces the old pick, handles a swap, and leaves empty spots alone", () => {
  const { run } = setup();
  run(`apply(sheet(line(day, "Primary", "one@d7fr.org"), line(day, "Secondary", "two@d7fr.org")))`);
  assert.equal(run("picks()"), "1:one 2:two");
  run(`apply(sheet(line(day, "Primary", "two@d7fr.org"), line(day, "Secondary", "one@d7fr.org")))`);
  assert.equal(run("picks()"), "1:two 2:one");
  run(`apply(sheet(line(day, "Primary", "three@d7fr.org"), line(day, "Secondary", "")))`);
  assert.equal(run("picks()"), "1:three 2:one");
});
