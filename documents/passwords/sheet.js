// documents/passwords/sheet.js — small sheets for Passwords' export and import, in
// place of window.prompt, which showed the backup passphrase as it was typed (ISSUES
// 2026-11-22). Built on the app's std-form-dialog window; nothing here is stored.

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

// Opens a dialog with `body` HTML; `wire(dialog, done)` hooks it up; resolves with
// whatever `done(value)` is called with (null when closed).
function openSheet(title, body, actions, wire) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "recipe-dialog std-form-dialog pw-sheet";
    dialog.innerHTML = `<form class="recipe-form" method="dialog">
        <div class="recipe-form-head"><h2>${esc(title)}</h2>
          <button class="icon-btn" type="button" data-pw-sheet-close aria-label="Close">${CLOSE_SVG}</button></div>
        <div class="recipe-form-body">${body}</div>
        <div class="dialog-actions">${actions}</div>
      </form>`;
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      // Clear any typed secret before the node goes.
      dialog.querySelectorAll("input").forEach((i) => { i.value = ""; });
      try { dialog.close(); } catch { /* already closed */ }
      dialog.remove();
      resolve(value);
    };
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); done(null); });
    dialog.querySelector("[data-pw-sheet-close]").addEventListener("click", () => done(null));
    document.body.appendChild(dialog);
    wire(dialog, done);
    dialog.showModal();
  });
}

// → "backup" | "csv" | null
export function askExportKind() {
  return openSheet("Export passwords",
    `<p class="fin-hint">An encrypted backup needs a passphrase to open. A CSV opens in Apple Passwords or another app, but holds every password in plain text.</p>`,
    `<button class="secondary-btn" type="button" data-pw-kind-pick="csv">CSV (not encrypted)</button>
     <button class="primary-btn" type="button" data-pw-kind-pick="backup" style="margin-left:auto">Encrypted backup</button>`,
    (dialog, done) => dialog.querySelectorAll("[data-pw-kind-pick]").forEach((b) => b.addEventListener("click", () => done(b.dataset.pwKindPick))));
}

// → the passphrase, or null. `confirm`: ask twice and check they match.
export function askPassphrase({ title, label = "Passphrase", confirm = false, minLength = 0, actionLabel = "OK" } = {}) {
  return openSheet(title,
    `<input type="password" class="plan-title-input" data-pw-pass placeholder="${esc(label)}" autocomplete="new-password" autocapitalize="off" spellcheck="false" />
     ${confirm ? `<input type="password" class="plan-title-input" data-pw-pass2 placeholder="Type it again" autocomplete="new-password" autocapitalize="off" spellcheck="false" />` : ""}
     <p class="fin-hint" data-pw-sheet-error role="alert" hidden></p>`,
    `<button class="primary-btn" type="submit" data-pw-sheet-ok style="margin-left:auto">${esc(actionLabel)}</button>`,
    (dialog, done) => {
      const a = dialog.querySelector("[data-pw-pass]");
      const b = dialog.querySelector("[data-pw-pass2]");
      const err = dialog.querySelector("[data-pw-sheet-error]");
      const fail = (msg) => { err.textContent = msg; err.hidden = false; };
      dialog.querySelector("form").addEventListener("submit", (e) => {
        e.preventDefault();
        const pass = a.value;
        if (!pass) return fail("Type a passphrase.");
        if (pass.length < minLength) return fail(`At least ${minLength} characters.`);
        if (b && b.value !== pass) return fail("The passphrases don't match.");
        done(pass);
      });
      setTimeout(() => a.focus(), 0);
    });
}
