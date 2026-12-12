// qa-documents-ui.mjs — the Documents pages (documents/ui.js) end to end in Chromium,
// at phone width, against local stand-ins: a PostgREST-shaped server on PGlite with
// the REAL messaging + Documents migrations and row security, and an in-memory
// object store behind a stand-in for the doc-storage function (same request shape,
// same doc_can_access / doc_blob_deletable checks as the real one).
//
// Three browser profiles: Luke's phone, Luke's laptop browser, Marijane's phone.
//   no messaging yet → set up → Household and Personal vaults, starting folders,
//   recovery code → add an image, a PDF and a text file → view, edit, move, search,
//   Recently deleted → Marijane waits until they verify each other → she gets the
//   key and opens Luke's file → the laptop is linked, gets the key, takes a drop.
// Self-contained (starts Vite and the stand-ins). Screenshots go to the given folder.
//   node scripts/qa-documents-ui.mjs [screenshotDir]
import { createServer as createVite } from "vite";
import { createServer as createHttp } from "node:http";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { createDocumentsDatabase, pgliteTransport, USERS, GROUP } from "../test/documents-pglite-harness.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = process.argv[2] || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const check = (ok, name, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "  ✔" : "  ✖"} ${name}${ok || !detail ? "" : ` — ${detail}`}`); };

// ---- stand-ins: PostgREST, doc-storage and the object store ------------------------------
const db = await createDocumentsDatabase();
const blobs = new Map();
let appUrl = "";
const UUID_RE = /^[0-9a-f-]{36}$/i;

async function docStorage(uid, body) {
  const t = pgliteTransport(db, uid);
  const { op, items } = JSON.parse(body || "{}");
  if (!["put", "get", "delete"].includes(op) || !Array.isArray(items) || !items.length || items.length > 25) return [400, { error: "request" }];
  for (const s of new Set(items.map((i) => i.scope))) if ((await t.rpc("doc_can_access", { p_scope: s })) !== true) return [403, { error: "scope" }];
  if (items.some((i) => i.tier !== undefined && i.tier !== "everyday")) return [400, { error: "item" }];
  if (op === "delete") for (const i of items) if ((await t.rpc(i.tier === "everyday" ? "doc_pblob_deletable" : "doc_blob_deletable", { p_scope: i.scope, p_file: i.fileId })) !== true) return [403, { error: "not deletable yet" }];
  return [200, { urls: items.map((i) => ({ url: `/blob/${i.tier === "everyday" ? "p/" : ""}${i.scope}/${i.fileId}/${i.part}?op=${op}`, headers: {} })) }]; // relative: each page's own origin
}

const api = createHttp(async (req, res) => {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  if (req.method === "OPTIONS") { res.end(); return; }
  const uid = (req.headers.authorization || "").replace(/^Bearer /, "");
  const url = new URL(req.url, "http://x");
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  try {
    if (url.pathname.startsWith("/blob/")) {
      const key = url.pathname.slice(6);
      const op = url.searchParams.get("op");
      if (req.method === "PUT" && op === "put") { blobs.set(key, raw); res.statusCode = 200; res.end(); return; }
      if (req.method === "GET" && op === "get") { if (!blobs.has(key)) { res.statusCode = 404; res.end(); return; } res.end(blobs.get(key)); return; }
      if (req.method === "DELETE" && op === "delete") { blobs.delete(key); res.statusCode = 204; res.end(); return; }
      res.statusCode = 403; res.end(); return;
    }
    if (url.pathname === "/functions/v1/doc-storage") {
      if (!UUID_RE.test(uid)) { res.statusCode = 401; res.end(JSON.stringify({ error: "sign in" })); return; }
      const [status, out] = await docStorage(uid, raw.toString());
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(out));
      return;
    }
    const t = pgliteTransport(db, uid);
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const query = url.search.slice(1);
    const body = raw.toString();
    let out = null;
    if (path.startsWith("rpc/")) out = await t.rpc(path.slice(4), JSON.parse(body || "{}"));
    else if (req.method === "GET") out = await t.select(path, query);
    else if (req.method === "POST") out = await t.insert(path, JSON.parse(body));
    else if (req.method === "PATCH") out = await t.update(path, query, JSON.parse(body));
    else if (req.method === "DELETE") out = await t.remove(path, query);
    res.setHeader("content-type", "application/json");
    res.end(out === null || out === undefined ? "" : JSON.stringify(out));
  } catch (e) {
    res.statusCode = 400;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ message: String(e.message) }));
  }
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const apiUrl = `http://127.0.0.1:${api.address().port}`;

const vite = await createVite({ root, configFile: false, logLevel: "error", server: { port: 0, host: "127.0.0.1", proxy: { "/rest": apiUrl, "/functions": apiUrl, "/blob": apiUrl } } });
await vite.listen();
appUrl = `http://127.0.0.1:${vite.httpServer.address().port}`;
const appUrlBase = appUrl;
const ARGS = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
const browser = await chromium.launch({ ...ARGS, channel: "chrome" }).catch(() => chromium.launch(ARGS)).catch(() => chromium.launch({ ...ARGS, executablePath: "/opt/pw-browsers/chromium" }));

const MEMBERS = [{ user_id: USERS.luke, display_name: "Luke" }, { user_id: USERS.wife, display_name: "Marijane" }];
const PERSONAL = `u-${USERS.luke}`;

async function device(name, userId, { native, width = 390, host = null, ctx: sameBrowser = null, page: wholePage = false, lockKey = null }) {
  const appUrl = host ? appUrlBase.replace("127.0.0.1", host) : appUrlBase; // passkeys need a domain, not an IP
  // sameBrowser: another tab of an existing profile (shares its IndexedDB).
  const ctx = sameBrowser || await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => { const a = page.__answers?.shift(); d.accept(a); });
  // Have I Been Pwned's range API (PASSWORDS_DESIGN §5): "Summer2024!" is "leaked".
  // Every request is kept so the check can see only 5 hash characters ever leave.
  page.__hibp = [];
  await page.route("https://api.pwnedpasswords.com/**", (r) => {
    page.__hibp.push({ url: r.request().url(), headers: r.request().headers() });
    r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "text/plain" }, body: "0018A45C4D1DEF81644B54AB7F969B88D65:3\r\nA3433F1210A9699D85420E363A1B162ECAC:42\r\n" });
  });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await page.route(`${appUrl}/qa-documents.html`, (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head>
    <body style="margin:0;background:var(--bg);font-family:system-ui"><section class="planner-column do-column documents-page" id="documentsMainPage" style="height:100vh;display:flex;flex-direction:column"><div class="article-page-inner" id="documentsRoot" style="flex:1;min-height:0;display:flex;flex-direction:column"></div></section></body></html>` }));
  await page.goto(`${appUrl}/qa-documents.html`);
  await page.evaluate(async ({ appUrl, userId, native, members, personal, wholePage, lockKey: sharedLockKey }) => {
    const headers = () => ({ authorization: `Bearer ${userId}`, "content-type": "application/json" });
    const { createKeystore, idbBackend } = await import(`${appUrl}/messaging/keystore.js`);
    const { createMessagingServer, createRestTransport } = await import(`${appUrl}/messaging/server.js`);
    const { createMessagingAccount } = await import(`${appUrl}/messaging/account.js`);
    const { loadSodium } = await import(`${appUrl}/messaging/crypto/index.js`);
    await loadSodium();
    // Messaging's setup, linking and verification are Messages' screens (tested by
    // qa-messaging-ui); here they're driven directly on the same keystore.
    window.__msg = createMessagingAccount({ server: createMessagingServer(createRestTransport({ baseUrl: () => appUrl, headers })), store: createKeystore(await idbBackend()), userId });
    window.__toasts = [];
    window.__opened = [];
    // The Face ID stand-in's key: one per profile (a second tab gets the first's).
    const lockKey = sharedLockKey || btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    window.__lock = {
      key: lockKey, prompts: 0, cancelNext: false, delayMs: 0,
      async unlock() {
        this.prompts++;
        if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs)); // Face ID on screen
        if (this.cancelNext) { this.cancelNext = false; throw Object.assign(new Error("Cancelled"), { code: "CANCELLED" }); }
        return { key: this.key };
      },
    };
    const { createReceiptOutbox } = await import(`${appUrl}/documents/outbox.js`);
    window.__outbox = createReceiptOutbox(createKeystore((await import(`${appUrl}/messaging/keystore.js`)).memoryBackend()));
    window.__receipts = [];
    // wholePage: the Document page (documents/page.js) with the Safe inside it; else
    // the Safe's module on its own (documents/ui.js).
    const { mountDocuments } = await import(`${appUrl}/documents/ui.js`);
    const { mountDocumentPage } = await import(`${appUrl}/documents/page.js`);
    const { fileReceipts } = await import(`${appUrl}/documents/outbox.js`);
    const { createEverydayLibrary } = await import(`${appUrl}/documents/everyday.js`);
    const { createDocumentsStorage, edgePresigner } = await import(`${appUrl}/documents/storage.js`);
    const { MIME_TYPES } = await import(`${appUrl}/documents/common.js`);
    window.__fileReceipts = async (scope) => {
      const library = createEverydayLibrary({ transport: createRestTransport({ baseUrl: () => appUrl, headers }), storage: createDocumentsStorage({ presign: edgePresigner({ functionsUrl: `${appUrl}/functions/v1`, getToken: async () => userId }), tier: "everyday" }) });
      const folderId = (await library.ensureStartingFolders(scope, { receipts: true })).find((f) => f.kind === "receipts").id;
      return fileReceipts({ outbox: window.__outbox, library, scope, folderId, receipts: () => window.__receipts, mimeOk: (m) => MIME_TYPES.includes(m) });
    };
    window.__ui = await (wholePage ? mountDocumentPage : mountDocuments)(document.getElementById("documentsRoot"), {
      fileReceipts: (scope) => window.__fileReceipts(scope),
      userId, baseUrl: () => appUrl, headers, functionsUrl: () => `${appUrl}/functions/v1`, getToken: async () => userId,
      isNative: native, nativeMessagingKeys: () => null,
      // A stand-in for the iPhone's DocumentsLock (Face ID): a fixed key per profile,
      // a count of prompts, and a switch to cancel the next one.
      nativeDocumentsLock: () => (native ? window.__lock : null),
      receiptOutbox: async () => window.__outbox,
      nativeAttachmentPreview: () => (native ? { openData: async (a) => { window.__ql = a; return { opened: true }; } } : null),
      signOutOtherSessions: async () => { window.__signOuts = (window.__signOuts || 0) + 1; return true; },
      receipts: () => window.__receipts,
      // A stand-in for Apple's document camera in PDF mode: three pages, a thumbnail
      // and the text read from each page.
      nativeDocumentScanner: () => (native ? {
        async scan(opts) {
          window.__scanOpts = opts;
          const pdf = "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 3 >> endobj\n3 0 obj << /Type /Page >> endobj\n4 0 obj << /Type /Page >> endobj\n5 0 obj << /Type /Page >> endobj\n%%EOF";
          const c = document.createElement("canvas"); c.width = 240; c.height = 320; c.getContext("2d").fillRect(0, 0, 240, 320);
          const thumb = c.toDataURL("image/jpeg").split(",")[1];
          return { cancelled: false, pdf: btoa(pdf), pageCount: 3, thumb, pageText: ["LEASE AGREEMENT", "Page two", "Signed"] };
        },
      } : null),
      household: () => ({ scope: "7aa1feaf-4c11-4b20-a1b4-234082e90c97", members }),
      personalScope: () => personal,
      toast: (t) => window.__toasts.push(t),
      openMessages: () => window.__opened.push("messages"),
    });
  }, { appUrl, userId, native, members: MEMBERS, personal: userId === USERS.luke ? PERSONAL : null, wholePage, lockKey });
  return { name, page, errors, ctx };
}

const shot = async (d, label) => { if (SHOTS) await d.page.screenshot({ path: `${SHOTS}/${d.name}-${label}.png` }); };
const text = (d) => d.page.locator("#documentsRoot").innerText();
const show = (d, scope, kind) => d.page.evaluate(({ scope, kind }) => window.__ui.show(scope, { kind, title: kind === "personal" ? "Personal Documents" : "Household Documents" }), { scope, kind });
const household = (d) => show(d, GROUP, "household");
const personal = (d) => show(d, PERSONAL, "personal");
const idle = (d) => d.page.waitForFunction(() => !document.querySelector("#documentsRoot [role=status]"), null, { timeout: 20000 });
const noSideScroll = (d) => d.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const fileNames = (d) => d.page.locator(".docs-file-name").allInnerTexts();
// On a phone the folders are a drawer behind the ☰ button (as on Watch).
async function pick(d, selector) {
  if ((await d.page.evaluate(() => window.innerWidth)) <= 680) await d.page.click("[data-act=toggle-sidebar]");
  await d.page.click(selector);
}
// The recovery panel can only be closed by re-typing the two groups it asks for.
async function confirmCode(d, code, { wrong = false } = {}) {
  const groups = code.trim().split("-");
  const labels = await d.page.locator("[data-form=confirm-code] label").allInnerTexts();
  const [a, b] = labels.map((l) => Number(/Group (\d)/.exec(l)[1]) - 1);
  await d.page.fill("[data-form=confirm-code] [name=a]", wrong ? "ZZZZ" : groups[a].toLowerCase());
  await d.page.fill("[data-form=confirm-code] [name=b]", groups[b]);
  await d.page.click("[data-form=confirm-code] button[type=submit]");
}
const folderTabs = (d) => d.page.locator(".docs-sidebar .article-sidebar-tab span").allInnerTexts();

// Files made in the page: a real PNG from a canvas, a two-page PDF, and a text file
// with markup in it. `how` is "input" (the + button's picker) or "drop".
async function addFiles(d, how) {
  await d.page.evaluate(async (how) => {
    const c = document.createElement("canvas"); c.width = 600; c.height = 800;
    const g = c.getContext("2d"); g.fillStyle = "#2a6"; g.fillRect(0, 0, 600, 800); g.fillStyle = "#fff"; g.fillRect(60, 60, 480, 120);
    const png = await new Promise((r) => c.toBlob(r, "image/png"));
    const pdf = "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF";
    const dt = new DataTransfer();
    dt.items.add(new File([png], "Car title.png", { type: "image/png" }));
    dt.items.add(new File([pdf], "Home insurance 2026.pdf", { type: "application/pdf" }));
    dt.items.add(new File(["Notes <b>not bold</b><img src=x onerror=alert(1)>"], "notes.txt", { type: "text/plain" }));
    dt.items.add(new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg", { type: "image/svg+xml" }));
    if (how === "drop") {
      document.querySelector("[data-drop]").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    } else {
      const input = document.querySelector("[data-file-input]");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, how);
  await d.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Added")), null, { timeout: 30000 });
  await idle(d);
}

try {
  console.log("Before messaging is set up");
  const phone = await device("luke-phone", USERS.luke, { native: true });
  const wife = await device("wife-phone", USERS.wife, { native: true });
  await household(phone);
  check((await text(phone)).includes("Open Messages"), "with no messaging keys, the page sends you to Messages first");
  await phone.page.click("[data-act=open-messages]");
  check((await phone.page.evaluate(() => window.__opened)).includes("messages"), "…and the button opens Messages");

  console.log("Setting up on Luke's phone");
  for (const d of [phone, wife]) await d.page.evaluate(() => window.__msg.setupPhone());
  await household(phone);
  check((await text(phone)).includes("Set up Household Documents"), "the phone offers to set up Household Documents");
  check((await text(phone)).includes("Marijane"), "…and says who can open them");
  await shot(phone, "1-setup");
  await phone.page.click("[data-act=create]");
  await phone.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  const tabs = await folderTabs(phone);
  check(JSON.stringify(tabs) === JSON.stringify(["Passwords", "All documents", "IDs & Records", "Insurance", "Medical", "New folder", "Recently deleted"]), "the Household Safe starts with its three private folders (Receipts, Home and Vehicles are everyday now)", tabs.join(", "));
  check((await text(phone)).includes("verified Marijane"), "an unverified household member is flagged, with a way to Messages");
  await shot(phone, "2-household-empty");
  check(await noSideScroll(phone), "the empty page fits a phone-width window");

  console.log("Personal and the recovery code");
  await personal(phone);
  await phone.page.click("[data-act=create]");
  await phone.page.waitForSelector("[data-recovery-code]", { timeout: 30000 });
  const code = await phone.page.locator("[data-recovery-code]").innerText();
  check(/^([A-Z2-9]{4}-){7}[A-Z2-9]{4}$/.test(code.trim()), "Personal setup shows a recovery code in 8 groups of 4", code);
  await shot(phone, "3-recovery-code");
  check(await noSideScroll(phone), "the recovery screen fits a phone-width window");
  await confirmCode(phone, code, { wrong: true });
  check(await phone.page.locator("[data-recovery-code]").count() === 1 && (await text(phone)).includes("don't match"), "a wrong group keeps the code on screen");
  await confirmCode(phone, code);
  await phone.page.waitForSelector(".docs-sidebar");
  const ptabs = await folderTabs(phone);
  check(JSON.stringify(ptabs) === JSON.stringify(["Passwords", "All documents", "Work", "Personal", "New folder", "Recently deleted"]), "Personal starts with Work and Personal, no Receipts", ptabs.join(", "));
  check(!(await text(phone)).includes("Make your recovery code"), "with a code made, no reminder to make one");

  console.log("Adding documents");
  await household(phone);
  await phone.page.waitForSelector(".docs-sidebar");
  await addFiles(phone, "input");
  const names = await fileNames(phone);
  check(names.includes("Car title") && names.includes("Home insurance 2026") && names.includes("notes"), "three files are added, listed by name", names.join(", "));
  check(!names.includes("logo") && (await text(phone)).includes("logo.svg"), "an SVG is refused, with the reason shown");
  check((await text(phone)).includes("2 pages"), "the PDF's page count is shown");
  await phone.page.waitForSelector(".docs-thumb img", { timeout: 10000 });
  check(true, "the image gets a thumbnail");
  await shot(phone, "4-list");
  check(await noSideScroll(phone), "the list fits a phone-width window");
  const stored = [...blobs.values()].map((b) => b.toString("latin1"));
  check(stored.length >= 4 && !stored.some((s) => s.includes("Home insurance") || s.includes("not bold") || s.includes("%PDF")), "the object store holds only ciphertext", `${stored.length} blobs`);
  await db.exec("reset role");
  const rows = await db.query(`select enc_meta from public.doc_files`);
  check(rows.rows.length === 3 && !rows.rows.some((r) => Buffer.from(r.enc_meta, "base64").toString("latin1").includes("insurance")), "the database holds no readable names");

  console.log("Viewing and editing");
  await phone.page.click(".docs-file:has-text('Car title')");
  await phone.page.waitForSelector(".docs-view-img", { timeout: 15000 });
  check(await phone.page.locator(".docs-view-img").evaluate((i) => i.complete && i.naturalWidth === 600), "the image opens, decrypted");
  await shot(phone, "5-viewer");
  check(await noSideScroll(phone), "the viewer fits a phone-width window");
  await phone.page.fill("[data-form=edit] [name=name]", "Car title — Honda");
  const vehicles = await phone.page.locator("[data-form=edit] [name=folder] option", { hasText: "Insurance" }).getAttribute("value");
  await phone.page.selectOption("[data-form=edit] [name=folder]", vehicles);
  await phone.page.fill("[data-form=edit] [name=tags]", "car, title");
  await phone.page.click("[data-form=edit] button[type=submit]");
  await phone.page.waitForFunction(() => window.__toasts.includes("Saved."), null, { timeout: 15000 });
  await phone.page.click("[data-act=close-viewer]");
  await pick(phone, `[data-folder="${vehicles}"]`);
  check(JSON.stringify(await fileNames(phone)) === JSON.stringify(["Car title — Honda"]), "renamed and moved: Insurance shows it");
  await pick(phone, `[data-folder=all]`);
  await phone.page.fill("[data-search]", "car");
  check(JSON.stringify(await fileNames(phone)) === JSON.stringify(["Car title — Honda"]), "search finds it by tag");
  await phone.page.fill("[data-search]", "");
  await phone.page.click(".docs-file:has-text('notes')");
  await phone.page.waitForSelector(".docs-view-text", { timeout: 15000 });
  check((await phone.page.locator(".docs-view-text").innerText()).includes("<b>not bold</b>") && await phone.page.locator(".docs-viewer b, .docs-viewer-body img").count() === 0, "a text file is shown as text, never as markup");
  await phone.page.click("[data-act=close-viewer]");
  await phone.page.click(".docs-file:has-text('Home insurance')");
  await phone.page.waitForSelector(".docs-view-pdf", { timeout: 15000 });
  check((await phone.page.locator(".docs-view-pdf").getAttribute("src")).startsWith("blob:"), "the PDF opens in a frame from a local, decrypted copy");
  await phone.page.click("[data-act=quicklook]");
  const ql = await phone.page.evaluate(() => window.__ql && { sensitive: window.__ql.sensitive, mime: window.__ql.mimeType, name: window.__ql.filename, head: atob(window.__ql.data).slice(0, 5) });
  check(ql?.sensitive === true && ql.mime === "application/pdf" && ql.head === "%PDF-" && ql.name === "Home insurance 2026.pdf", "Open shows the decrypted PDF in Apple's viewer, as a protected copy", JSON.stringify(ql));
  await phone.page.click("[data-act=trash-file]");
  await phone.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Moved to Recently deleted")), null, { timeout: 15000 });
  check(!(await fileNames(phone)).includes("Home insurance 2026"), "deleting takes it out of the list");
  await pick(phone, "[data-folder=trash]");
  check((await fileNames(phone)).includes("Home insurance 2026"), "…into Recently deleted");
  await phone.page.click(".docs-file:has-text('Home insurance')");
  await phone.page.click("[data-act=restore-file]");
  await idle(phone);
  await pick(phone, "[data-folder=all]");
  check((await fileNames(phone)).includes("Home insurance 2026"), "Put back returns it");

  console.log("Folders");
  phone.page.__answers = ["Taxes"];
  await pick(phone, "[data-act=new-folder]");
  await idle(phone);
  check((await folderTabs(phone)).includes("Taxes"), "a new folder can be added");
  await pick(phone, ".docs-sidebar .article-sidebar-tab:has-text('Taxes')");
  phone.page.__answers = [undefined];
  await phone.page.click("[data-act=delete-folder]");
  await idle(phone);
  check(!(await folderTabs(phone)).includes("Taxes"), "…and removed");

  console.log("The lock (Face ID on every open)");
  const prompts = () => phone.page.evaluate(() => window.__lock.prompts);
  const before = await prompts();
  await phone.page.evaluate(() => window.__ui.hide());
  await household(phone);
  await idle(phone);
  check((await prompts()) === before + 1 && (await fileNames(phone)).length > 0, "leaving and coming back asks for Face ID again", `${before} → ${await prompts()}`);
  await phone.page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
  const lockedText = await text(phone);
  check(lockedText.includes("Locked") && !lockedText.includes("Car title") && await phone.page.locator(".docs-file, .docs-thumb img").count() === 0, "the app going to the background locks the page, showing no names", lockedText);
  await phone.page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); window.__lock.cancelNext = true; });
  const promptsBefore = await prompts();
  await phone.page.click("[data-act=unlock]");
  await phone.page.waitForFunction((n) => window.__lock.prompts === n + 1 && !window.__lock.cancelNext, promptsBefore, { timeout: 10000 });
  await phone.page.waitForTimeout(1500); // let anything that would open it finish
  check((await text(phone)).includes("Locked") && await phone.page.locator(".docs-file").count() === 0
    && (await phone.page.evaluate(() => window.__ui._debug.locked)), "cancelling Face ID keeps it locked (the store stays closed)");
  await phone.page.click("[data-act=unlock]");
  await phone.page.waitForSelector(".docs-file", { timeout: 20000 });
  check(true, "Unlock opens it again");
  await phone.page.evaluate(() => window.__ui.hide());
  check((await phone.page.evaluate(() => document.getElementById("documentsRoot").innerHTML)) === "", "after leaving, nothing of the page is left in the hidden markup");
  const p0 = await prompts();
  await phone.page.evaluate(() => { window.__lock.delayMs = 800; });
  await phone.page.evaluate((s) => { window.__ui.show(s, { kind: "household", title: "Household Documents" }); }, GROUP);
  await phone.page.waitForTimeout(100);
  await phone.page.evaluate(() => window.__ui.hide()); // leaves while Face ID is still up
  await phone.page.waitForTimeout(1200);
  await phone.page.evaluate(() => { window.__lock.delayMs = 0; });
  check(await phone.page.evaluate(() => window.__ui._debug.locked), "leaving while Face ID is up doesn't leave Documents open");
  await household(phone);
  await idle(phone);
  check((await prompts()) === p0 + 2 && (await fileNames(phone)).length > 0, "…and the next open asks again", `${p0} → ${await prompts()}`);
  const atRest = await phone.page.evaluate(async () => {
    const req = indexedDB.open("live-documents");
    const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
    const keys = await new Promise((r) => { const q = db.transaction("kv").objectStore("kv").getAllKeys(); q.onsuccess = () => r(q.result); });
    const vaultKey = keys.find((k) => String(k).startsWith("vault:"));
    const box = await new Promise((r) => { const q = db.transaction("kv").objectStore("kv").get(vaultKey); q.onsuccess = () => r(q.result); });
    db.close();
    const wrong = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["decrypt"]);
    const right = await crypto.subtle.importKey("raw", Uint8Array.from(atob(window.__lock.key), (c) => c.charCodeAt(0)), "AES-GCM", false, ["decrypt"]);
    const tryKey = async (k) => { try { await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv, additionalData: new TextEncoder().encode(vaultKey) }, k, box.ct); return true; } catch { return false; } };
    return { found: Boolean(vaultKey), right: await tryKey(right), wrong: await tryKey(wrong) };
  });
  check(atRest.found && atRest.right && !atRest.wrong, "the vault keys on the phone are encrypted with the Face ID key", JSON.stringify(atRest));
  console.log("Scanning (iPhone)");
  await pick(phone, ".docs-sidebar .article-sidebar-tab:has-text('Medical')");
  await phone.page.evaluate(() => { window.__toasts = []; });
  await phone.page.click("[data-act=scan]");
  await phone.page.waitForSelector(".docs-view-pdf", { timeout: 20000 });
  const scanOpts = await phone.page.evaluate(() => window.__scanOpts);
  check(scanOpts.pdf === true && scanOpts.maxPages === 30 && scanOpts.ocr === true, "Scan asks the camera for one PDF of up to 30 pages, with the text", JSON.stringify(scanOpts));
  check((await phone.page.locator(".docs-viewer [name=name]").inputValue()).startsWith("Scan "), "the scan opens straight away, ready to rename");
  await phone.page.click("[data-act=close-viewer]");
  check((await text(phone)).includes("3 pages") && (await fileNames(phone)).some((n) => n.startsWith("Scan ")), "it's listed in the open folder (Medical) with its page count");
  const scanText = await phone.page.evaluate(async (scope) => {
    const d = window.__ui._debug;
    const f = d.ui.files.find((x) => x.name.startsWith("Scan "));
    return f ? d.library.searchText(scope, f.id) : null;
  }, GROUP);
  check(scanText === "LEASE AGREEMENT\n\nPage two\n\nSigned", "the page text is kept, encrypted with the file", String(scanText));
  await pick(phone, "[data-folder=all]");
  await phone.page.fill("[data-search]", "lease agr");
  await phone.page.waitForFunction(() => [...document.querySelectorAll(".docs-file-name")].some((n) => n.textContent.startsWith("Scan ")), null, { timeout: 15000 });
  check(JSON.stringify((await fileNames(phone)).map((n) => n.slice(0, 5))) === JSON.stringify(["Scan "]), "search finds a scan by the text on its pages", (await fileNames(phone)).join(", "));
  check((await phone.page.evaluate(() => document.activeElement?.matches?.("[data-search]"))), "…and the search box keeps its place while results come in");
  await phone.page.fill("[data-search]", "");

  console.log("Marijane");
  await household(wife);
  check((await text(wife)).includes("waiting for the key") && (await text(wife)).includes("verify each other"), "before verifying, Marijane waits and is told to verify", await text(wife));
  await shot(wife, "6-waiting");
  for (const [a, b] of [[phone, USERS.wife], [wife, USERS.luke]]) await a.page.evaluate(async (other) => { await window.__msg.resolveDevices([other]); await window.__msg.markVerified(other); }, b);
  await household(phone); // opening the page hands the key to waiting, trusted devices
  await idle(phone);
  await wife.page.click("[data-act=reload]");
  await wife.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  const herNames = await fileNames(wife);
  check(herNames.includes("Car title — Honda") && herNames.includes("Home insurance 2026"), "after verifying, Marijane sees Luke's documents", herNames.join(", "));
  check((await text(wife)).includes("added by Luke"), "…marked as added by Luke");
  await wife.page.waitForSelector(".docs-thumb img", { timeout: 15000 });
  check(true, "her phone fetches and decrypts the thumbnail from storage (none cached there)");
  await wife.page.click(".docs-file:has-text('Car title')");
  await wife.page.waitForSelector(".docs-view-img", { timeout: 15000 });
  check(await wife.page.locator(".docs-view-img").evaluate((i) => i.complete && i.naturalWidth === 600), "…and can open them");
  await wife.page.click("[data-act=close-viewer]");
  check(!(await text(wife)).includes("hasn't verified"), "no verify note once verified");
  const herPersonal = await wife.page.evaluate(async (scope) => {
    const r = await fetch(`/functions/v1/doc-storage`, { method: "POST", headers: { authorization: "Bearer 22222222-2222-2222-2222-222222222222" }, body: JSON.stringify({ op: "get", items: [{ scope, fileId: "00000000-0000-4000-8000-000000000000", part: "content" }] }) });
    return r.status;
  }, PERSONAL);
  check(herPersonal === 403, "Marijane can't get links to Luke's Personal documents");


  console.log("Passwords in the Safe");
  await household(phone);
  await idle(phone);
  await pick(phone, "[data-folder=passwords]");
  await phone.page.waitForSelector(".pw-panel", { timeout: 15000 });
  await phone.page.waitForFunction(() => !document.querySelector(".pw-panel")?.innerText.includes("Opening passwords"), null, { timeout: 15000 });
  check((await text(phone)).includes("No passwords here yet"), "Passwords opens empty, in the Safe's sidebar");
  await phone.page.click("[data-pw=new]");
  await phone.page.fill("[data-pw-form] [name=title]", "Netflix");
  await phone.page.fill("[data-pw-form] [name=sites]", "netflix.com");
  await phone.page.fill("[data-pw-form] [name=username]", "evans@example.com");
  await phone.page.click("[data-pw=generate]");
  const genPw = await phone.page.inputValue("[data-pw-pass]");
  check(genPw.length === 20 && /[^A-Za-z0-9]/.test(genPw), "Generate makes a 20-character password with symbols", genPw);
  await phone.page.fill("[data-pw-form] [name=totp]", "JBSWY3DPEHPK3PXP");
  await shot(phone, "pw-1-editor");
  check(await noSideScroll(phone), "the editor fits a phone");
  await phone.page.click("[data-pw-form] button[type=submit]");
  await phone.page.waitForSelector("[data-pw-totp]", { timeout: 15000 });
  await phone.page.waitForFunction(() => /^\d{3} \d{3}$/.test(document.querySelector("[data-pw-totp]")?.textContent || ""), null, { timeout: 5000 });
  check(true, "a saved login opens with its live 2FA code");
  check(!(await text(phone)).includes(genPw), "the password is hidden until Show");
  await phone.page.click("[data-pw=reveal]");
  check((await text(phone)).includes(genPw), "…and Show reveals it");
  await phone.page.click("[data-pw-copy=Password]");
  await phone.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Password copied")), null, { timeout: 5000 });
  check(await phone.page.evaluate(() => navigator.clipboard.readText().catch(() => "?")) === genPw, "Copy puts the password on the clipboard (cleared after a minute)");
  await shot(phone, "pw-2-login");
  await phone.page.click("[data-pw=close]");

  await phone.page.click("[data-pw=new]");
  await phone.page.fill("[data-pw-form] [name=title]", "<img src=x onerror=window.__xss=1>Gym");
  await phone.page.fill("[data-pw-form] [name=username]", "luke");
  await phone.page.fill("[data-pw-pass]", "Summer2024!");
  await phone.page.click("[data-pw-form] button[type=submit]");
  await phone.page.waitForSelector(".pw-sheet", { timeout: 15000 });
  await phone.page.click("[data-pw=close]");
  check(!(await phone.page.evaluate(() => window.__xss)) && !(await phone.page.locator(".pw-panel img").count()), "markup in a name is shown as text, never run");
  await phone.page.waitForFunction(() => /Needs attention \(1\)/.test(document.querySelector(".pw-chips")?.innerText || "") && document.querySelector(".pw-panel")?.innerText.includes("Found in a data breach"), null, { timeout: 15000 });
  await phone.page.click("[data-pw-filter=attention]");
  const attn = await phone.page.locator(".pw-panel .docs-list").innerText();
  check(attn.includes("Gym") && attn.includes("Found in a data breach") && !attn.includes("Netflix"), "Needs attention lists the leaked password", attn);
  const hibp = phone.page.__hibp;
  check(hibp.length >= 2 && hibp.every((h) => /\/range\/[0-9A-F]{5}$/.test(h.url) && h.headers["add-padding"] === "true"), "the leak check sends only 5 hash characters, padded", hibp.map((h) => h.url).join(" "));
  check(!hibp.some((h) => h.url.includes("7E8B0A3433F")), "…never the full hash");
  await phone.page.click("[data-pw-filter=all]");

  // Import: an iCloud export and a Chrome export that disagree on Netflix.
  await phone.page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Title,URL,Username,Password,Notes,OTPAuth\r\nHulu,https://hulu.com/,evans@example.com,hulu-pass-12345,,\r\nXcel Energy,https://xcelenergy.com/,evans,xcel-pass-12345,,\r\n"], "Passwords.csv", { type: "text/csv" }));
    dt.items.add(new File(["name,url,username,password,note\nnetflix.com,https://www.netflix.com/,evans@example.com,old-netflix-pw,\nHulu,https://hulu.com/,evans@example.com,hulu-pass-12345,\n"], "Chrome Passwords.csv", { type: "text/csv" }));
    const input = document.querySelector("[data-pw-file]");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await phone.page.waitForSelector("[data-pw=import-go]", { timeout: 15000 });
  const plan = await phone.page.locator(".pw-sheet").innerText();
  check(plan.includes("2 new") && plan.includes("1 updated") && plan.includes("iCloud Passwords") && plan.includes("Chrome"), "Import reads both exports and shows what it will do", plan);
  await shot(phone, "pw-3-import");
  await phone.page.click("[data-pw=import-go]");
  await phone.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Imported 3")), null, { timeout: 20000 });
  check((await phone.page.evaluate(() => window.__toasts.find((t) => t.startsWith("Imported")))).includes("Delete the export file"), "…then reminds you to delete the export");
  const pwNames = await fileNames(phone);
  check(pwNames.length === 4 && pwNames.some((n) => n.includes("Hulu")) && pwNames.some((n) => n.includes("Xcel")), "imported logins join the list, merged with what's there", pwNames.join(", "));
  await phone.page.click(".pw-row:has-text('Netflix')");
  await phone.page.waitForSelector("[data-pw=history]", { timeout: 10000 });
  await phone.page.click("[data-pw=reveal]");
  check((await text(phone)).includes(genPw), "Netflix keeps the password it had; the Chrome one goes to its history");
  check((await text(phone)).includes("Two passwords found on import"), "…and it's flagged to check");
  await phone.page.click("[data-pw=checked]");
  await phone.page.waitForFunction(() => !document.querySelector(".pw-sheet")?.innerText.includes("Two passwords found"), null, { timeout: 15000 });
  check((await text(phone)).includes("Earlier passwords (1)"), "“mark it checked” clears the flag and keeps the history");
  await phone.page.click("[data-pw=close]");
  await shot(phone, "pw-4-list");
  check(await noSideScroll(phone), "the passwords list fits a phone");

  console.log("Passwords: Marijane and the lock");
  await household(wife);
  await idle(wife);
  await pick(wife, "[data-folder=passwords]");
  await wife.page.waitForFunction(() => document.querySelectorAll(".pw-row").length === 4, null, { timeout: 20000 });
  check(true, "Marijane sees the Household passwords");
  await wife.page.click(".pw-row:has-text('Netflix')");
  await wife.page.waitForSelector("[data-pw=reveal]", { timeout: 10000 });
  await wife.page.click("[data-pw=reveal]");
  check((await text(wife)).includes(genPw) && (await text(wife)).includes("Added by Luke"), "…opens Luke's login, marked as added by him");
  await wife.page.click("[data-pw=close]");
  const pwPrompts = await phone.page.evaluate(() => window.__lock.prompts);
  await phone.page.evaluate(() => window.__ui.hide());
  check(!(await phone.page.evaluate(() => document.getElementById("documentsRoot").innerText.includes("Netflix"))), "leaving the page drops the passwords from the screen");
  await household(phone);
  await idle(phone);
  check((await phone.page.evaluate(() => window.__lock.prompts)) === pwPrompts + 1, "coming back asks for Face ID again");
  await pick(phone, "[data-folder=passwords]");
  await phone.page.waitForFunction(() => document.querySelectorAll(".pw-row").length === 4, null, { timeout: 20000 });
  check(true, "…then they're back");
  await phone.page.click(".pw-row:has-text('Xcel')");
  await phone.page.waitForSelector("[data-pw=trash]");
  await phone.page.click("[data-pw=trash]");
  await phone.page.waitForFunction(() => document.querySelectorAll(".pw-row").length === 3, null, { timeout: 15000 });
  await phone.page.click("[data-pw-filter=trash]");
  check((await fileNames(phone)).some((n) => n.includes("Xcel")), "Delete puts a login in Recently deleted");
  await phone.page.click("[data-pw-filter=all]");
  const encRows = await db.query("select enc from public.safe_logins");
  check(encRows.rows.length === 4 && !encRows.rows.some((r) => /Netflix|Hulu|evans/.test(r.enc)), "the server holds only ciphertext");
  await pick(phone, "[data-folder=all]");

  console.log("The Document page: everyday documents, with the Safe inside");
  const E = "[data-everyday]";
  const eNames = (d) => d.page.locator(`${E} .docs-file-name`).allInnerTexts();
  const eTabs = (d) => d.page.locator(`${E} .docs-sidebar .article-sidebar-tab span`).allInnerTexts();
  // The drawer of folders (phone width) in one part of the page: E or the Safe's box.
  // The page redraws once its load finishes, which closes a drawer opened just before:
  // open it and pick again when that happens (a race in the check, not the page).
  const inPick = async (d, part, selector) => {
    for (let i = 0; ; i++) {
      try { await d.page.click(`${part} [data-act=toggle-sidebar]`); await d.page.click(`${part} ${selector}`, { timeout: 5000 }); return; } catch (e) { if (i >= 3) throw e; }
    }
  };
  const eIdle = (d) => d.page.waitForFunction(() => !document.querySelector("[data-everyday] [role=status]"), null, { timeout: 20000 });
  const lukeKey = await phone.page.evaluate(() => window.__lock.key);
  await phone.page.evaluate(() => window.__ui.hide());
  const doc = await device("luke-phone-page", USERS.luke, { native: true, ctx: phone.ctx, page: true, lockKey: lukeKey });
  const docPrompts = () => doc.page.evaluate(() => window.__lock.prompts);
  await household(doc);
  await doc.page.waitForSelector(`${E} .docs-sidebar`, { timeout: 20000 });
  const etabs = await eTabs(doc);
  check(JSON.stringify(etabs) === JSON.stringify(["All documents", "Receipts", "Home", "Vehicles", "New folder", "New document", "New spreadsheet", "Upload a file", "Import a Word file", "Import a CSV file", "Import an Excel file", "Import from Google", "Safe", "Recently deleted"]), "Household opens on everyday documents: Receipts, Home, Vehicles, the Add items (moved from +) and the Safe", etabs.join(", "));
  check(await doc.page.locator(`${E} [data-act=scan]`).count() === 0 && await doc.page.locator(`${E} [data-act=add]`).count() === 0, "no Scan or + button on the page (Scan is in the tools panel; + moved into the sidebar)");
  check(await doc.page.locator(`${E} [data-act=sort]`).count() === 1, "…a sort-and-filter button took the +'s place");
  {
    // Phone: the ☰ stays on top of the open drawer and closes it without picking anything.
    await doc.page.click(`${E} [data-act=toggle-sidebar]`);
    await doc.page.waitForFunction(() => document.querySelector("[data-everyday] #docsSidebar")?.getBoundingClientRect().width > 200);
    const hit = await doc.page.evaluate(() => { const b = document.querySelector("[data-everyday] [data-act=toggle-sidebar]").getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return Boolean(el?.closest("[data-act=toggle-sidebar]")); });
    check(hit, "with the drawer open, the ☰ is still visible and tappable");
    await shot(doc, "9a-drawer-open");
    await doc.page.click(`${E} [data-act=toggle-sidebar]`);
    check(!(await doc.page.locator(`${E} #docsSidebar`).evaluate((el) => el.classList.contains("is-expanded"))), "…and tapping it again closes the drawer");
  }
  check((await docPrompts()) === 0, "…without asking for Face ID");
  await shot(doc, "9-everyday");
  await addFiles(doc, "input");
  await eIdle(doc);
  const enames = await eNames(doc);
  check(enames.includes("Car title") && enames.includes("Home insurance 2026") && enames.includes("notes") && !enames.includes("logo"), "files are added to everyday documents (an SVG still refused)", enames.join(", "));
  check([...blobs.entries()].some(([k, v]) => k.startsWith(`p/${GROUP}/`) && v.toString("latin1").startsWith("%PDF")), "…and stored as they are, under p/ (not encrypted on the device)");
  check((await docPrompts()) === 0, "…still without Face ID");
  await doc.page.click(`${E} .docs-file:has-text('Home insurance')`);
  await doc.page.waitForSelector(`${E} .docs-view-pdf`, { timeout: 15000 });
  await doc.page.evaluate(() => { window.__ql = null; });
  await doc.page.click(`${E} [data-act=quicklook]`);
  const eql = await doc.page.evaluate(() => window.__ql && { sensitive: Boolean(window.__ql.sensitive), head: atob(window.__ql.data).slice(0, 5) });
  check(eql && !eql.sensitive && eql.head === "%PDF-", "Open shows an everyday PDF in Apple's viewer (not as a Safe file)", JSON.stringify(eql));
  await doc.page.click(`${E} [data-act=close-viewer]`);

  // Receipts: filed into everyday Receipts as soon as possible (here, on open).
  await doc.page.evaluate(async (group) => {
    const c = document.createElement("canvas"); c.width = 400; c.height = 600;
    c.getContext("2d").fillRect(10, 10, 100, 30);
    const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
    const page = { bytes: new Uint8Array(await b.arrayBuffer()), type: "image/jpeg" };
    await window.__outbox.queue([page, page], { scope: group, camera: true });
    await window.__outbox.queue([page], { scope: "99999999-9999-4999-8999-999999999999" });
    window.__receipts = [{ id: "rc1", storeName: "Costco", purchaseDate: "2026-11-02", createdAt: new Date(Date.now() + 20000).toISOString(), source: "scan" }];
    window.__ui.hide();
  }, GROUP);
  await household(doc);
  await doc.page.waitForFunction(async () => (await window.__outbox.entries()).length === 1, null, { timeout: 20000 });
  await inPick(doc, E, `.docs-sidebar .article-sidebar-tab:has-text('Receipts')`);
  await doc.page.waitForFunction(() => [...document.querySelectorAll("[data-everyday] .docs-file-name")].some((n) => n.textContent.startsWith("Costco")), null, { timeout: 20000 }).catch(() => {});
  check((await eNames(doc)).includes("Costco · 2026-11-02") && (await doc.page.locator(E).innerText()).includes("2 pages"), "a receipt scanned in Shop lands in everyday Receipts as one PDF, no Face ID", (await eNames(doc)).join(", "));
  check((await doc.page.evaluate(async () => (await window.__outbox.entries()).map((e) => e.scope).join(","))) === "99999999-9999-4999-8999-999999999999", "…and leaves the outbox; another household's stays out");
  check(await doc.page.locator(`${E} [data-act=delete-folder]`).count() === 0, "Receipts can't be removed");

  // A scan in Home (Scan now lives in the tools panel; filed here as it would file it),
  // then search finds it by the text on its pages (the database).
  await doc.page.evaluate(async () => {
    const d = window.__ui._debug;
    const home = d.ui.folders.find((f) => f.name === "Home");
    await d.library.addFile(d.ui.scope, { content: new TextEncoder().encode("%PDF-1.4 scan"), text: "LEASE AGREEMENT\n\nPage two\n\nSigned", folderId: home.id, meta: { name: "Scan Dec 12, 2026", mime: "application/pdf", pages: 3, documentDate: "2026-12-12" } });
  });
  await household(doc);
  await doc.page.waitForSelector(`${E} .docs-sidebar`, { timeout: 20000 });
  await eIdle(doc);
  // Receipts sort by date, newest first, and the menu can change that.
  {
    await doc.page.evaluate(async () => {
      const d = window.__ui._debug;
      const r = d.ui.folders.find((f) => f.kind === "receipts");
      for (const [name, date] of [["Old receipt", "2025-01-05"], ["New receipt", "2026-12-10"]]) await d.library.addFile(d.ui.scope, { content: new TextEncoder().encode("%PDF-1.4"), folderId: r.id, meta: { name, mime: "application/pdf", pages: 1, documentDate: date } });
    });
    await household(doc);
    await doc.page.waitForSelector(`${E} .docs-sidebar`, { timeout: 20000 });
    await eIdle(doc);
    await inPick(doc, E, `.docs-sidebar .article-sidebar-tab:has-text('Receipts')`);
    const rn = await eNames(doc);
    check(rn[0] === "New receipt" && rn[rn.length - 1] === "Old receipt", "Receipts list newest first by date", rn.join(", "));
    await doc.page.click(`${E} [data-act=sort]`);
    await shot(doc, "9b-sort-menu");
    await doc.page.click(`.docs-sort-menu [data-act=sort-by][data-value=date-asc]`);
    const rn2 = await eNames(doc);
    check(rn2[0] === "Old receipt" && rn2[rn2.length - 1] === "New receipt", "…Date, oldest first reverses it", rn2.join(", "));
    check(await doc.page.locator(`${E} .docs-sort-btn.is-on`).count() === 1, "…and the button shows a sort is picked");
    await doc.page.click(`${E} [data-act=sort]`);
    await doc.page.click(`.docs-sort-menu [data-act=sort-by][data-value=date-desc]`);
    await doc.page.click(`${E} [data-act=sort]`);
    await doc.page.click(`.docs-sort-menu [data-act=filter-by][data-value=image]`);
    check((await eNames(doc)).length === 0, "Show › Images hides the PDFs");
    await doc.page.click(`${E} [data-act=sort]`);
    await doc.page.click(`.docs-sort-menu [data-act=filter-by][data-value=all]`);
  }
  await inPick(doc, E, `[data-folder=all]`);
  await doc.page.fill(`${E} [data-search]`, "lease agr");
  await doc.page.waitForFunction(() => [...document.querySelectorAll("[data-everyday] .docs-file-name")].some((n) => n.textContent.startsWith("Scan ")), null, { timeout: 15000 }).catch(() => {});
  check(JSON.stringify((await eNames(doc)).map((n) => n.slice(0, 5))) === JSON.stringify(["Scan "]), "search finds an everyday scan by its page text", (await eNames(doc)).join(", "));
  await doc.page.fill(`${E} [data-search]`, "");
  check((await docPrompts()) === 0, "none of that asked for Face ID");

  // Marijane sees everyday documents at once, no key needed.
  const wifeKey = await wife.page.evaluate(() => window.__lock.key);
  await wife.page.evaluate(() => window.__ui.hide());
  const herDoc = await device("wife-phone-page", USERS.wife, { native: true, ctx: wife.ctx, page: true, lockKey: wifeKey });
  await household(herDoc);
  await herDoc.page.waitForSelector(`${E} .docs-file`, { timeout: 20000 });
  check((await eNames(herDoc)).includes("Home insurance 2026") && (await herDoc.page.locator(E).innerText()).includes("added by Luke"), "Marijane sees Luke's everyday documents at once", (await eNames(herDoc)).join(", "));
  check((await herDoc.page.evaluate(() => window.__lock.prompts)) === 0, "…without Face ID");

  // The Safe: Face ID on opening, its own folders; leaving locks it.
  const safeP0 = await docPrompts();
  await inPick(doc, E, `[data-act=open-safe]`);
  await doc.page.waitForSelector("[data-safe-root] .docs-sidebar", { timeout: 20000 });
  check((await docPrompts()) === safeP0 + 1, "opening the Safe asks for Face ID");
  const stabs = await doc.page.locator("[data-safe-root] .docs-sidebar .article-sidebar-tab span").allInnerTexts();
  check(stabs.includes("IDs & Records") && stabs.includes("Medical") && !stabs.includes("Receipts"), "…and shows the Safe's folders", stabs.join(", "));
  await shot(doc, "10-safe");

  // An older Safe with a Home folder: its documents move out on request.
  doc.page.__answers = ["Home"];
  await inPick(doc, "[data-safe-root]", "[data-act=new-folder]");
  await doc.page.waitForFunction(() => !document.querySelector("[data-safe-root] [role=status]"), null, { timeout: 20000 });
  await addFiles(doc, "input");
  await doc.page.waitForFunction(() => document.querySelector("[data-safe-root] [data-act=move-out]"), null, { timeout: 30000 }).catch(() => {});
  check(await doc.page.locator("[data-safe-root] [data-act=move-out]").count() === 1, "a Safe with documents in Home offers to move them out");
  doc.page.__answers = [undefined];
  await doc.page.evaluate(() => { window.__toasts = []; });
  await doc.page.click("[data-safe-root] [data-act=move-out]");
  await doc.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Moved")), null, { timeout: 30000 }).catch(() => {});
  check((await doc.page.evaluate(() => window.__toasts)).includes("Moved 3 documents out of the Safe."), "…Move them takes them out", (await doc.page.evaluate(() => window.__toasts)).join(" | "));
  const stabs2 = await doc.page.locator("[data-safe-root] .docs-sidebar .article-sidebar-tab span").allInnerTexts();
  check(!stabs2.includes("Home") && await doc.page.locator("[data-safe-root] [data-act=move-out]").count() === 0, "…the Safe's empty Home folder is hidden and the offer is gone", stabs2.join(", "));
  // A document in the Safe: made and edited in the same editor, stored only as ciphertext.
  await doc.page.click("[data-safe-root] [data-act=new-safe-doc]");
  await doc.page.waitForSelector(".wp-root [data-doc] .ProseMirror", { timeout: 30000 });
  await doc.page.click(".wp-root [data-doc] .ProseMirror");
  await doc.page.keyboard.type("Passport renewal notes", { delay: 10 });
  await doc.page.waitForFunction(() => /saved/i.test(document.querySelector(".wp-status")?.textContent || ""), null, { timeout: 15000 });
  await doc.page.click(".wp-root [data-act=close]");
  await doc.page.waitForFunction(() => !document.querySelector(".wp-root"), null, { timeout: 15000 });
  const safeBlobs = [...blobs.entries()].filter(([k]) => k.startsWith(`${GROUP}/`));
  check(safeBlobs.length > 0 && safeBlobs.every(([, v]) => !v.toString("latin1").includes("Passport")), "a Safe document is stored only as ciphertext");
  check(!JSON.stringify((await db.query("select * from public.doc_sversions")).rows).includes("Passport"), "…its version rows carry nothing readable");
  await doc.page.click("[data-safe-root] .docs-file:has-text('Untitled document')");
  await doc.page.waitForSelector(".wp-root [data-doc] .ProseMirror", { timeout: 30000 });
  await doc.page.waitForTimeout(300);
  check((await doc.page.locator(".wp-root [data-doc] .ProseMirror").innerText()).includes("Passport renewal notes"), "…and opens again on the device with its text");
  await doc.page.click(".wp-root [data-act=close]");
  await doc.page.waitForFunction(() => !document.querySelector(".wp-root"), null, { timeout: 15000 });
  await doc.page.click("[data-act=leave-safe]");
  await doc.page.waitForSelector(`${E} .docs-sidebar`, { timeout: 20000 });
  check(await doc.page.evaluate(() => window.__ui._debug.safe._debug.locked), "leaving the Safe locks it");
  await inPick(doc, E, `.docs-sidebar .article-sidebar-tab:has-text('Home')`);
  const homeNames = await eNames(doc);
  check(["Car title", "Home insurance 2026", "notes"].every((n) => homeNames.includes(n)), "…and they're in everyday Home, readable", homeNames.join(", "));
  await doc.page.click(`${E} .docs-file:has-text('notes')`);
  await doc.page.waitForSelector(`${E} .docs-view-text`, { timeout: 15000 });
  check((await doc.page.locator(`${E} .docs-view-text`).innerText()).includes("<b>not bold</b>"), "a moved file opens with its content");
  await doc.page.click(`${E} [data-act=close-viewer]`);

  // The word processor (WORD_PROCESSOR_DESIGN.md): sidebar › New document opens the editor;
  // what's typed is saved to R2 as a Live document and listed; a Word file opens as one.
  await inPick(doc, E, `[data-act=new-doc]`);
  await doc.page.waitForSelector(".wp-root [data-doc] .ProseMirror", { timeout: 30000 });
  check(await doc.page.$eval(".wp-root [data-kbbar]", (el) => !el.hidden), "New document opens the editor, ready to type (phone)");
  await doc.page.click(".wp-root [data-doc] .ProseMirror");
  await doc.page.keyboard.type("Grocery budget for December", { delay: 10 });
  await doc.page.waitForFunction(() => /saved/i.test(document.querySelector(".wp-status")?.textContent || ""), null, { timeout: 15000 });
  await doc.page.click(".wp-root [data-act=close]");
  await doc.page.waitForFunction(() => !document.querySelector(".wp-root"), null, { timeout: 15000 });
  await doc.page.waitForTimeout(500);
  const docRow = await doc.page.locator(`${E} .docs-file:has-text('Untitled document')`).count();
  check(docRow === 1, "the new document is listed");
  const storedDoc = [...blobs.entries()].find(([k, v]) => k.startsWith(`p/${GROUP}/`) && k.endsWith("/content") && v.subarray(0, 4).toString() === "LDOC");
  check(Boolean(storedDoc), "…and stored in R2 as a Live document (p/<scope>/<file>/content)");
  const docVersions = (await db.query("select slot from public.doc_pversions")).rows;
  check(docVersions.length >= 1, "closing keeps a version (doc_pversions row)", JSON.stringify(docVersions));
  await doc.page.click(`${E} .docs-file:has-text('Untitled document')`);
  await doc.page.waitForSelector(".wp-root [data-doc] .ProseMirror", { timeout: 30000 });
  await doc.page.waitForTimeout(300);
  check((await doc.page.locator(".wp-root [data-doc] .ProseMirror").innerText()).includes("Grocery budget for December"), "reopening shows what was typed");
  await doc.page.click(".wp-root [data-act=close]");
  await doc.page.waitForFunction(() => !document.querySelector(".wp-root"), null, { timeout: 15000 });
  {
    const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
    const wordBytes = Buffer.from(await (await Packer.toBlob(new Document({ sections: [{ children: [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("Lease summary")] }), new Paragraph({ children: [new TextRun({ text: "Rent is due on the 1st.", bold: true })] })] }] }))).arrayBuffer());
    await doc.page.click(`${E} [data-act=toggle-sidebar]`);
    const [chooser] = await Promise.all([doc.page.waitForEvent("filechooser"), doc.page.click(`${E} [data-act=add-word]`)]);
    await chooser.setFiles({ name: "Lease summary.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: wordBytes });
    await doc.page.waitForSelector(".wp-root [data-doc] .ProseMirror h1", { timeout: 30000 });
    const t = await doc.page.locator(".wp-root [data-doc] .ProseMirror").innerText();
    check(t.includes("Lease summary") && t.includes("Rent is due"), "a Word file opens as a Live document, headings and text kept");
    check(await doc.page.$eval(".wp-root [data-doc] .ProseMirror", (el) => Boolean(el.querySelector("strong"))), "…with its bold text");
    await doc.page.click(".wp-root [data-act=close]");
    await doc.page.waitForFunction(() => !document.querySelector(".wp-root"), null, { timeout: 15000 });
  }
  await doc.page.setViewportSize({ width: 360, height: 740 });
  check(await noSideScroll(doc), "the Document page fits a 360 px phone");
  await shot(doc, "11-everyday-narrow");
  for (const d of [doc, herDoc]) { check(d.errors.length === 0, `${d.name}: no page errors`, d.errors.join(" | ")); await d.page.close(); }

  console.log("Luke's laptop browser");
  const laptop = await device("luke-browser", USERS.luke, { native: false, width: 1280, host: "localhost" });
  const link = await laptop.page.evaluate(() => window.__msg.startLink({ label: "Laptop" }));
  await phone.page.evaluate((c) => window.__msg.approveLink(c), link);
  await laptop.page.evaluate(() => window.__msg.finishLink());
  await household(laptop);
  check((await text(laptop)).includes("waiting for the key"), "a newly linked browser waits for the key");
  await household(phone);
  await idle(phone);
  await laptop.page.click("[data-act=reload]");
  await laptop.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  check((await fileNames(laptop)).includes("Car title — Honda"), "after the phone opens the page, the browser has the documents");
  check(await laptop.page.locator("[data-act=scan]").count() === 0, "a laptop browser has no Scan button");
  await laptop.page.click(".docs-file:has-text('Car title')");
  await laptop.page.waitForSelector(".docs-view-img", { timeout: 15000 });
  check(await laptop.page.locator("[data-act=quicklook]").count() === 0, "…nor Apple's viewer (Open)");
  await laptop.page.click("[data-act=close-viewer]");
  await laptop.page.evaluate(() => { window.__toasts = []; });
  await addFiles(laptop, "drop");
  check((await fileNames(laptop)).filter((n) => n === "notes").length === 2, "files dropped on the laptop page are added");
  await shot(laptop, "7-laptop");
  await personal(laptop);
  await personal(phone);
  await idle(phone);
  await laptop.page.click("[data-act=reload]").catch(() => {});
  await laptop.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  check((await folderTabs(laptop)).includes("Work"), "Personal reaches Luke's browser too");

  console.log("The passkey lock in the laptop browser");
  const cdp = await laptop.ctx.newCDPSession(laptop.page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
  const dbNames = () => laptop.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith("live-documents")).sort().join(","));
  await household(laptop);
  await idle(laptop);
  await laptop.page.click("[data-act=settings]");
  await laptop.page.waitForSelector("[data-act=passkey-on]", { timeout: 15000 });
  check(true, "a browser with a passkey authenticator is offered the passkey lock");
  // A second tab with Documents open, on the unlocked store.
  const tab2 = await device("luke-browser-tab2", USERS.luke, { native: false, width: 1280, host: "localhost", ctx: laptop.ctx });
  await household(tab2);
  await tab2.page.waitForSelector(".docs-file", { timeout: 20000 });
  await laptop.page.bringToFront(); // a passkey prompt needs the focused tab
  await laptop.page.evaluate(() => { window.__toasts = []; });
  await laptop.page.click("[data-act=passkey-on]");
  await laptop.page.waitForFunction(() => window.__toasts.some((t) => t.includes("locked with a passkey")), null, { timeout: 20000 });
  check((await dbNames()) === "live-documents-pk", "turning it on moves the store to one encrypted with the passkey's key, and deletes the old one (another tab had it open)", await dbNames());
  await tab2.page.waitForFunction(() => window.__ui._debug.locked && !document.querySelector(".docs-file"), null, { timeout: 10000 }).catch(() => {});
  check(await tab2.page.evaluate(() => window.__ui._debug.locked && !document.querySelector(".docs-file")), "…and the other tab lets go of it: it shows the locked screen, no documents");
  check(tab2.errors.length === 0, "…without errors", tab2.errors.join(" | "));
  await tab2.page.close();
  await laptop.page.click("[data-act=close-panel]");
  const credsBefore = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
  await laptop.page.evaluate(() => window.__ui.hide());
  check((await laptop.page.evaluate(() => window.__ui._debug.locked)) === true, "leaving the page locks it in the browser too");
  await household(laptop);
  await laptop.page.waitForSelector(".docs-file", { timeout: 20000 });
  const credsAfter = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
  check(credsBefore.length === 1 && credsAfter[0].signCount > credsBefore[0].signCount, "coming back asks the passkey again, and the documents open", `${credsBefore[0]?.signCount} → ${credsAfter[0]?.signCount}`);
  const atRestPk = await laptop.page.evaluate(async () => {
    const req = indexedDB.open("live-documents-pk");
    const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
    const v = await new Promise((r) => { const q = db.transaction("meta").objectStore("meta").get("wrapKey"); q.onsuccess = () => r(q.result); });
    db.close();
    return v === undefined;
  });
  check(atRestPk, "no key is kept next to the locked store (the passkey holds it)");
  await laptop.page.click("[data-act=settings]");
  await laptop.page.waitForSelector("[data-act=passkey-off]", { timeout: 15000 });
  await laptop.page.evaluate(() => { window.__toasts = []; });
  laptop.page.__answers = [undefined];
  await laptop.page.click("[data-act=passkey-off]");
  await laptop.page.waitForFunction(() => window.__toasts.some((t) => t.includes("passkey lock is off")), null, { timeout: 20000 });
  check((await dbNames()) === "live-documents", "turning it off moves the store back and deletes the locked one", await dbNames());
  await laptop.page.click("[data-act=close-panel]");
  await laptop.page.evaluate(() => window.__ui.hide());
  await household(laptop);
  await laptop.page.waitForSelector(".docs-file", { timeout: 20000 });
  check(true, "…and Documents opens without the passkey");

  console.log("Switching view in the middle of an upload");
  await personal(phone);
  await idle(phone);
  await phone.page.evaluate(() => { window.__toasts = []; });
  await phone.page.evaluate(() => {
    const dt = new DataTransfer();
    for (let i = 1; i <= 4; i++) dt.items.add(new File([new Uint8Array(400000).fill(i)], `private-${i}.txt`, { type: "text/plain" }));
    const input = document.querySelector("[data-file-input]");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await phone.page.waitForFunction(() => /uploading 2 of/.test(document.querySelector("#documentsRoot").innerText), null, { timeout: 20000 });
  await phone.page.evaluate(() => window.__ui.hide()); // as app.js does: leaving the page locks it
  await household(phone); // the view changes while files 2–4 are still going up
  await phone.page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("Added")), null, { timeout: 30000 });
  check((await phone.page.evaluate(() => window.__toasts)).includes("Added 4 documents."), "the upload finishes even though the page locked mid-way", (await phone.page.evaluate(() => window.__toasts)).join(" | "));
  await db.exec("reset role");
  const placed = await db.query(`select f.scope, count(*)::int n from public.doc_files f where f.size > 400000 group by f.scope`);
  const byScope = Object.fromEntries(placed.rows.map((r) => [r.scope, r.n]));
  check(byScope[PERSONAL] === 4 && !byScope[GROUP], "all four files started in Personal stay in Personal", JSON.stringify(byScope));
  await idle(phone);
  check(!(await fileNames(phone)).some((n) => n.startsWith("private-")), "…and none show up in Household");

  console.log("Removing a device and a new code");
  await phone.page.click("[data-act=settings]");
  await phone.page.waitForSelector("[data-remove-device]", { timeout: 15000 });
  phone.page.__answers = [undefined];
  await phone.page.click("[data-remove-device]");
  await phone.page.waitForSelector("[data-recovery-code]", { timeout: 60000 });
  const code2 = await phone.page.locator("[data-recovery-code]").innerText();
  check(code2 !== code, "removing the laptop re-keys and makes a new recovery code");
  check((await phone.page.evaluate(() => window.__signOuts || 0)) === 1, "…and ends the other Live sign-ins (the removed laptop's included)");
  await confirmCode(phone, code2);
  await household(laptop);
  check(/removed|waiting/.test(await text(laptop)) && !(await laptop.page.locator(".docs-sidebar").count()), "the removed laptop can't open Household any more", await text(laptop));
  await household(wife);
  await wife.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  check((await fileNames(wife)).includes("Car title — Honda"), "Marijane follows the new key");

  console.log("Restoring on a new phone");
  const fresh = await device("luke-newphone", USERS.luke, { native: true });
  await fresh.page.evaluate(() => window.__msg.setupPhone({ replaceExisting: true }));
  await personal(fresh);
  await fresh.page.waitForSelector("[data-form=restore]", { state: "attached", timeout: 20000 });
  await fresh.page.click(".msg-details summary");
  await fresh.page.fill("[data-form=restore] [name=code]", code2);
  await fresh.page.click("[data-form=restore] button[type=submit]");
  await fresh.page.waitForSelector("[data-recovery-code]", { timeout: 90000 });
  check(true, "the second code restores Personal on a new phone, which prints a fresh code");
  check((await fresh.page.evaluate(() => window.__signOuts || 0)) >= 1, "…and the restore signs the old devices out of Live");
  const code3 = await fresh.page.locator("[data-recovery-code]").innerText();
  await confirmCode(fresh, code3);
  await fresh.page.waitForSelector(".docs-sidebar", { timeout: 20000 });
  check((await fileNames(fresh)).some((n) => n.startsWith("private-")), "…with Personal's documents back", (await fileNames(fresh)).join(", "));
  check(fresh.errors.length === 0, "luke-newphone: no page errors", fresh.errors.join(" | "));

  console.log("Narrow phones");
  await fresh.page.setViewportSize({ width: 360, height: 740 });
  await household(fresh);
  await idle(fresh);
  check(await noSideScroll(fresh), "the list fits a 360 px phone");
  await fresh.page.click("[data-act=settings]");
  await fresh.page.waitForFunction(() => document.querySelector(".docs-settings") && !document.querySelector(".docs-settings").innerText.includes("Loading…"), null, { timeout: 15000 });
  check((await fresh.page.locator(".docs-settings").innerText()).includes("this device"), "settings list Luke's devices");
  await shot(fresh, "8-settings");
  check(await noSideScroll(fresh), "settings fit a 360 px phone");

  console.log("Losing the Face ID key");
  await fresh.page.evaluate(() => { window.__ui.hide(); window.__lock.key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))); });
  await personal(fresh);
  await fresh.page.waitForSelector("[data-form=restore]", { state: "attached", timeout: 20000 });
  check((await text(fresh)).includes("waiting for the key"), "a phone whose Face ID key was lost starts over safely: it waits, and offers the recovery code");
  check(fresh.errors.length === 0, "…without errors", fresh.errors.join(" | "));

  for (const d of [phone, wife, laptop]) check(d.errors.length === 0, `${d.name}: no page errors`, d.errors.join(" | "));
} catch (e) {
  fail++;
  console.log(`  ✖ ${e.message}`);
} finally {
  await browser.close();
  await vite.close();
  api.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
