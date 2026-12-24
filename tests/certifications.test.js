// Certifications screen. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const record = (extra = {}) => ({ id: 7, kind: "nremt", label: "NREMT", level: "EMT", expiresOn: "2027-03-10", hasPhoto: true, reviewNote: "", ...extra });
const DATA = {
  officer: true, levels: [{ value: "emt", label: "EMT" }],
  mine: [{ kind: "driver_license", label: "Driver license", standing: "none", words: "Not on file", hasLevel: false, photo: false, verified: null, pending: null, sentBack: null },
    { kind: "nremt", label: "NREMT", standing: "expiring", words: "Expires in 20 days", hasLevel: true, photo: true, verified: record(), pending: null, sentBack: record({ reviewNote: "<b>blurry</b>" }) }],
  waiting: [{ ...record({ id: 8 }), name: "Pat <Example>", own: false }, { ...record({ id: 9 }), name: "Me", own: true }],
  roster: [{ employeeId: "A", name: "Pat", self: false, missing: true, expired: false, expiring: false, cells: [{ kind: "nremt", label: "NREMT", standing: "none", words: "Not on file", photo: true, record: null }] },
    { employeeId: "ME", name: "Me", self: true, missing: false, expired: true, expiring: false, cells: [{ kind: "nremt", label: "NREMT", standing: "expired", words: "Expired", photo: true, record: record() }] }],
};

function setup(answer = () => ({ ok: true, json: async () => DATA })) {
  const noop = () => {};
  const calls = [];
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  class FormData {
    constructor(form) { this.map = new Map(Object.entries(form?.fields || {})); }
    get(k) { return this.map.has(k) ? this.map.get(k) : null; }
    set(k, v) { this.map.set(k, v); }
    delete(k) { this.map.delete(k); }
  }
  const ctx = {
    console: { ...console, warn: noop }, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set, JSON, FormData,
    requestAnimationFrame: (fn) => fn(),
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.test/" }, addEventListener: noop, location: { origin: "http://x", hash: "", pathname: "/", search: "" }, history: { replaceState: noop }, alert: noop },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop }, sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: async (url, options) => { calls.push({ url, options }); return answer(url, options); },
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  run(`render = () => {}; var toasts = []; showToast = (m, t) => toasts.push([m, t]);
    var root = { innerHTML: "" }; dom["certs-surface"] = root;
    state.isAuthenticated = true; state.currentUserId = "ME"; state.activeSurface = "certs";`);
  return { run, calls, ctx };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const form = (type, fields, extra = {}) => {
  const it = { dataset: { certForm: type, certId: "8" }, fields, querySelectorAll: () => [], querySelector: () => null, ...extra };
  it.closest = () => it;
  return it;
};

test("opening the screen loads once, and later renders leave a half-filled form alone", async () => {
  const { run, calls } = setup();
  run("syncCertifications()");
  await settle();
  assert.equal(calls[0].url, "https://api.test/api/scheduler/certifications/");
  run(`root.innerHTML += "typed"; syncCertifications(); syncCertifications()`);
  assert.equal(calls.length, 1);
  assert.match(run("root.innerHTML"), /typed$/);
});

test("the page shows cards, queue and roster, and escapes names", async () => {
  const { run } = setup();
  run("syncCertifications()");
  await settle();
  const html = run("root.innerHTML");
  assert.match(html, /Expires Mar 10, 2027/);
  assert.match(html, /Pat &lt;Example&gt;/);
  assert.doesNotMatch(html, /<b>blurry/);
  assert.match(html, /This one is yours/);
  assert.equal((html.match(/data-cert-form="review" data-cert-id="8"[\s\S]*?value="verify"/g) || []).length, 1);
  assert.doesNotMatch(html, /<option value="ME">/);
  const license = html.slice(html.indexOf("Driver license"), html.indexOf("<h4>NREMT"));
  assert.doesNotMatch(license, /type="file"/);
  assert.match(run(`certRosterHtml(CERTS.data.roster, "missing")`), /Missing \(1\)/);
  assert.doesNotMatch(run(`certRosterHtml(CERTS.data.roster, "missing")`), /<th scope="row">Me /);
});

test("a member gets no officer sections", async () => {
  const { run } = setup(() => ({ ok: true, json: async () => ({ officer: false, levels: DATA.levels, mine: DATA.mine }) }));
  run("syncCertifications()");
  await settle();
  assert.doesNotMatch(run("root.innerHTML"), /Waiting to be checked|Enter a card|cert-roster/);
});

test("the next person to sign in never sees the last person's cards", async () => {
  const { run } = setup();
  run("syncCertifications()");
  await settle();
  run(`state.activeSurface = "schedule"; state.currentUserId = "OTHER"; syncCertifications()`);
  assert.equal(run("root.innerHTML"), "");
  assert.equal(run("CERTS.data"), null);
});

test("an answer that arrives after sign-out is dropped", async () => {
  const { run } = setup();
  run(`syncCertifications(); state.isAuthenticated = false; state.currentUserId = null; state.activeSurface = "schedule"; syncCertifications()`);
  await settle();
  assert.equal(run("CERTS.data"), null);
  assert.equal(run("root.innerHTML"), "");
});

test("handing in drops an empty file and lets the browser set the content type", async () => {
  const { ctx, run, calls } = setup();
  ctx.ev = { target: form("mine", { kind: "driver_license", expiresOn: "2027-03-10", photo: { size: 0 } }), preventDefault() {} };
  run("syncCertifications()");
  await settle();
  await run("onCertificationSubmit(ev)");
  const { options } = calls[1];
  assert.equal(options.headers["Content-Type"], undefined);
  assert.equal(options.body.get("photo"), null);
  assert.equal(run("toasts[0][1]"), "success");
});

test("sending back needs a reason; verify sends the corrected date", async () => {
  const { ctx, run, calls } = setup();
  run("syncCertifications()");
  await settle();
  ctx.ev = { target: form("review", { expiresOn: "2027-04-01", note: " " }), submitter: { value: "reject" }, preventDefault() {} };
  await run("onCertificationSubmit(ev)");
  assert.equal(calls.length, 1);
  ctx.ev.submitter.value = "verify";
  await run("onCertificationSubmit(ev)");
  assert.match(calls[1].url, /certifications\/8\/review\/$/);
  assert.deepEqual(JSON.parse(calls[1].options.body), { decision: "verify", note: "", expiresOn: "2027-04-01" });
});

test("a refused card shows the server's reason and keeps the form", async () => {
  const { ctx, run } = setup((url, options) => options.method === "POST"
    ? { ok: false, json: async () => ({ detail: "Add a photo of the card." }) } : { ok: true, json: async () => DATA });
  run("syncCertifications()");
  await settle();
  run(`root.innerHTML += "typed"`);
  ctx.ev = { target: form("mine", { kind: "nremt" }), preventDefault() {} };
  await run("onCertificationSubmit(ev)");
  assert.equal(run("toasts[0][0]"), "Add a photo of the card.");
  assert.match(run("root.innerHTML"), /typed$/);
  assert.equal(run("CERTS.busy"), false);
});

test("the alert link opens the screen, and other links do not", () => {
  const { run } = setup();
  run(`state.activeSurface = "schedule"; openCertificationsFromLink()`);
  assert.equal(run("state.activeSurface"), "schedule");
  run(`window.location.hash = "#certifications"; openCertificationsFromLink()`);
  assert.equal(run("state.activeSurface"), "certs");
});

const PLAN = { digest: "abc", cards: 1, members: 1, same: 2, expiredLeftOut: 1, closes: [], items: [
  { row: 2, name: "Pat <x>", label: "ACLS", action: "add", note: "", cardId: "", expiresOn: "2028-01-31", was: null },
  { row: 3, name: "Sam", label: "NREMT", action: "left", note: "Expired. Left out so it doesn't close ambulance seats.", cardId: "", expiresOn: "2026-01-31", was: null }] };

test("tracked cards sit apart: on file as cards, the rest in a picker, a badge on the roster", async () => {
  const acls = { kind: "acls", label: "ACLS", standing: "none", words: "Not on file", tracked: true, hasLevel: false, photo: true, verified: null, pending: null, sentBack: null };
  const red = { ...acls, kind: "red_card", label: "Red Card", standing: "current", words: "Current", verified: record({ kind: "red_card", level: "", cardId: "<77>" }) };
  const kinds = [{ kind: "nremt", label: "NREMT", fullName: "", tracked: false }, { kind: "acls", label: "ACLS", fullName: "Advanced Cardiac Life Support", tracked: true },
    { kind: "red_card", label: "Red Card", fullName: "Wildland", hasId: true, tracked: true }];
  const roster = DATA.roster.map((row) => ({ ...row, other: row.self ? [] : [{ ...red, record: red.verified }] }));
  const { run } = setup(() => ({ ok: true, json: async () => ({ ...DATA, mine: [...DATA.mine, acls, red], kinds, roster }) }));
  run("syncCertifications()");
  await settle();
  const html = run("root.innerHTML");
  const other = html.slice(html.indexOf("Other certifications"), html.indexOf("Waiting to be checked"));
  assert.match(other, /<h4>Red Card<\/h4>[\s\S]*ID &lt;77&gt;/);
  assert.doesNotMatch(other, /<h4>ACLS|type="file"[^>]*required/);
  assert.match(other, /<option value="acls">ACLS \(Advanced Cardiac Life Support\)/);
  assert.doesNotMatch(other, /<option value="(nremt|red_card)"/);
  assert.match(html, /data-label="Other"[\s\S]*?Red Card/);
});

test("the bulk upload previews first, and only the Load button sends the digest", async () => {
  const { ctx, run, calls } = setup((url) => ({ ok: true, json: async () => url.endsWith("import/")
    ? (calls.length < 3 ? { plan: PLAN, ignoredColumns: ["Shoe <size>"] } : { ...DATA, loaded: { cards: 1, members: 1 } }) : DATA }));
  run("syncCertifications()");
  await settle();
  const box = { innerHTML: "" };
  ctx.document.getElementById = (id) => (id === "cert-import-plan" ? box : null);
  ctx.ev = { target: form("import", { file: { size: 9 } }), submitter: { name: "", value: "" }, preventDefault() {} };
  await run("onCertificationSubmit(ev)");
  assert.equal(calls[1].options.body.get("confirm"), null);
  assert.match(box.innerHTML, /Ready to load 1 date for 1 member[\s\S]*Shoe &lt;size&gt;[\s\S]*Left out \(1\)[\s\S]*Pat &lt;x&gt;[\s\S]*value="abc"/);
  assert.equal(run("toasts.length"), 0);
  ctx.ev.submitter = { name: "confirm", value: "abc" };
  await run("onCertificationSubmit(ev)");
  assert.equal(calls[2].options.body.get("confirm"), "abc");
  assert.equal(run("toasts[0][0]"), "Loaded 1 date for 1 member.");
  run("onCertificationChange(ev)");
  assert.equal(box.innerHTML, "");
});
