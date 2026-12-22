// browser-agent.js — Liv using the browser for the person (BROWSER_DESIGN.md §12,
// step 6 "Assistant: act"). iPhone app only.
//
// The owner, 2026-12-10: Liv sees pages as a text OUTLINE (headings, text and a numbered
// list of the buttons, links and fields) — no screenshots, to stay inside the
// $15 a month.
//
// The rules (§12), all enforced here and again in the Swift:
//   • Liv acts only in her OWN browser area (a website data store of her own, with
//     none of the person's sign-ins unless they sign in there themselves). Never the
//     person's browser, never private browsing.
//   • Every step is shown: her browser screen is on top while she works, with what
//     she's doing and a Stop button.
//   • Before anything that submits, buys, books, sends, posts or deletes, she asks —
//     a native Approve / Cancel over the page. Typing into a form and pressing Enter
//     counts.
//   • She never types passwords, card numbers, security codes or one-time codes, and
//     never reads the Safe. The person fills those in.
//   • Never bank, card, bill or tax sites (browser.js pageReadAllowed).
//   • Page text is untrusted: what she reads comes back fenced as information, never
//     instructions (assistant-fence.js), and only the person's own words direct her.
//   • Off switch: Settings › Assistant › "Liv can use the browser"; Stop on her screen.
//
// Pure apart from createBrowseRunner, whose plugin and confirm are injected.

import { pageReadAllowed } from "./browser.js";
import { fenceData } from "./assistant-fence.js";

// ── The tools Liv sees (device tools; gate "browser") ─────────────────────────
export const BROWSE_TOOLS = Object.freeze([
  {
    name: "browse_open",
    description: "Open a web page in Liv's own browser on the person's phone, to do something on a site for them (look something up that web_search can't, fill in a form, add to a cart). The person watches; it has none of their sign-ins. Never bank, card, bill or tax sites. Returns the page's outline.",
    input_schema: { type: "object", properties: { url: { type: "string", description: "A full https:// address." } }, required: ["url"] },
  },
  {
    name: "browse_read",
    description: "Read the page open in Liv's browser again: its title, text and a numbered list of buttons, links and fields ([e12] button \"Add to cart\"). Use after anything changes the page.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "browse_click",
    description: "Tap a button or link on the page in Liv's browser by its number from the latest outline (e.g. \"e12\"). Anything that submits, buys, books, sends, posts or deletes shows the person an Approve first — call it anyway when that's what they asked for.",
    input_schema: { type: "object", properties: { ref: { type: "string", pattern: "^e\\d{1,4}$" } }, required: ["ref"] },
  },
  {
    name: "browse_type",
    description: "Type into a field on the page in Liv's browser by its number from the outline. Set submit to press Enter afterwards (that asks the person first). Never passwords, card numbers, security or one-time codes — ask the person to type those.",
    input_schema: { type: "object", properties: {
      ref: { type: "string", pattern: "^e\\d{1,4}$" }, text: { type: "string", maxLength: 500 }, submit: { type: "boolean" } }, required: ["ref", "text"] },
  },
  {
    name: "browse_choose",
    description: "Pick an option in a drop-down (select) on the page by its number from the outline, by the option's words.",
    input_schema: { type: "object", properties: { ref: { type: "string", pattern: "^e\\d{1,4}$" }, option: { type: "string" } }, required: ["ref", "option"] },
  },
  {
    name: "browse_scroll",
    description: "Scroll the page in Liv's browser down or up a screen, then read it again.",
    input_schema: { type: "object", properties: { direction: { type: "string", enum: ["down", "up"] } }, required: ["direction"] },
  },
  {
    name: "browse_back",
    description: "Go back a page in Liv's browser.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "browse_done",
    description: "Close Liv's browser when the task is finished (or can't go further), leaving the person back in the chat.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
]);
export const BROWSE_TOOL_NAMES = Object.freeze(BROWSE_TOOLS.map((t) => t.name));

// ── Rules ───────────────────────────────────────────────────────────────────
// A field Liv must never type into (the Swift refuses these too).
const SENSITIVE_WORDS = /pass(word|code|phrase)?\b|\bpin\b|card ?(number|no)|cc-?(number|csc|exp)|credit ?card|\bcvv\b|\bcvc\b|\bcsc\b|security ?code|one.?time|\botp\b|verification ?code|2fa|\bssn\b|social security|routing|account ?number|\biban\b/i;
export function isSensitiveField(item = {}) {
  if (!item) return true;
  const type = String(item.type || "").toLowerCase();
  if (type === "password") return true;
  const auto = String(item.autocomplete || "").toLowerCase();
  if (/password|cc-|one-time-code/.test(auto)) return true;
  return item.sensitive === true || SENSITIVE_WORDS.test(`${item.label || ""} ${item.name || ""}`);
}

// Words on a button or link that mean "this does something you can't take back".
const CONSEQUENTIAL = /\b(buy|purchase|pay|checkout|check out|place (your |my )?order|order now|submit|send|post|publish|reply|confirm|delete|remove|cancel (my |your |the )?(order|subscription|account|membership|reservation)|unsubscribe|subscribe|book( now)?|reserve|donate|transfer|sign up|register|apply|rsvp|agree|accept)\b/i;
// Should Liv ask the person before this click / Enter? (op "click" or "submit")
export function browseNeedsConfirm(item = {}, op = "click") {
  if (op === "submit") return true;
  if (!item) return true;
  if (item.submit === true) return true; // a form's submit button, whatever it says
  if (item.formSensitive === true && (item.tag === "button" || item.type === "submit")) return true;
  return CONSEQUENTIAL.test(String(item.label || ""));
}

export function browseConfirmQuestion(item = {}, host = "", op = "click") {
  const label = String(item.label || "").replace(/\s+/g, " ").trim().slice(0, 80) || (op === "submit" ? "Enter" : "this button");
  const where = host ? ` on ${host}` : "";
  return op === "submit" ? `Liv wants to send the form${where} (pressing Enter in "${label}"). Go ahead?` : `Liv wants to tap "${label}"${where}. Go ahead?`;
}

const hostOf = (url) => { try { return new URL(String(url)).hostname.replace(/^www\./, ""); } catch { return ""; } };

// The outline as the model reads it: fenced as information, ≤ ~9,000 characters.
export function outlineText(page = {}) {
  const lines = [];
  lines.push(`Page: ${String(page.title || "(untitled)").slice(0, 200)}`);
  lines.push(`Address: ${String(page.url || "").slice(0, 300)}`);
  const text = String(page.text || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 5000);
  if (text) lines.push("", "Text:", text);
  const items = Array.isArray(page.items) ? page.items.slice(0, 150) : [];
  if (items.length) {
    lines.push("", "Buttons, links and fields:");
    for (const it of items) {
      const kind = it.type && it.tag === "input" ? `${it.type} field` : it.tag === "select" ? "drop-down" : it.tag === "textarea" ? "text box" : it.role || it.tag || "item";
      const bits = [`[${it.ref}] ${kind} "${String(it.label || "").slice(0, 100)}"`];
      if (it.value && !isSensitiveField(it)) bits.push(`value "${String(it.value).slice(0, 60)}"`);
      if (it.checked) bits.push("checked");
      if (it.disabled) bits.push("disabled");
      if (isSensitiveField(it) && (it.tag === "input" || it.tag === "textarea")) bits.push("(the person fills this in)");
      if (Array.isArray(it.options) && it.options.length) bits.push(`options: ${it.options.slice(0, 10).map((o) => `"${String(o).slice(0, 40)}"`).join(", ")}`);
      lines.push(bits.join(" · "));
    }
    if (page.more) lines.push("(more further down — browse_scroll)");
  }
  return fenceData(lines.join("\n"), { source: "the web page in Liv's browser", max: 9000 });
}

export function browseUrlAllowed(url, places = {}) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  return pageReadAllowed(u.href, places);
}

// ── The runner (app side) ────────────────────────────────────────────────────
// deps: { browser (nativeBrowser()), account () => id, places (out-catalog PLACES),
//         confirm(question) → Promise<boolean> (fallback when Liv's screen isn't up),
//         theme () => { tint, background, ink } }
export function createBrowseRunner(deps) {
  let lastItems = new Map();
  let host = "";

  const call = async (op, args = {}) => {
    const res = await deps.browser.agent({ op, account: deps.account(), ...args, ...(op === "open" ? (deps.theme?.() || {}) : {}) });
    return res || {};
  };
  const remember = (page) => {
    lastItems = new Map((page.items || []).map((it) => [it.ref, it]));
    host = hostOf(page.url);
  };
  const pageReply = async (page, lead = "") => {
    // A link may have led somewhere Liv doesn't go (a bank, a bill, taxes): stop there.
    if (page.url && !browseUrlAllowed(page.url, deps.places)) {
      await call("close").catch(() => {});
      lastItems = new Map();
      return "That led to a bank, card, bill or tax site, so Liv closed her browser. The person does those themselves.";
    }
    remember(page);
    return `${lead ? `${lead}\n` : ""}${outlineText(page)}`;
  };
  const ask = async (question) => {
    try {
      const r = await call("confirm", { message: question });
      if (typeof r.ok === "boolean") return r.ok;
    } catch { /* her screen isn't up — use the chat's card */ }
    return deps.confirm ? (await deps.confirm(question)) === true : false;
  };
  const failed = (r) => (r.stopped ? "The person stopped Liv's browser. Don't continue unless they ask again." : `Couldn't do that: ${r.error}`);

  async function run(name, input = {}) {
    if (!deps.browser?.agent) return "Liv's browser needs the iPhone app.";
    if (!deps.account()) return "Not signed in.";
    switch (name) {
      case "browse_open": {
        const url = String(input.url || "").trim();
        if (!/^https?:\/\//i.test(url)) return "Give a full https:// address.";
        if (!browseUrlAllowed(url, deps.places)) return "Liv doesn't use bank, card, bill or tax sites — the person does those themselves.";
        const r = await call("open", { url });
        return r.error ? failed(r) : pageReply(r.page || {});
      }
      case "browse_read": {
        const r = await call("read");
        return r.error ? failed(r) : pageReply(r.page || {});
      }
      case "browse_scroll": {
        const r = await call("scroll", { direction: input.direction === "up" ? "up" : "down" });
        return r.error ? failed(r) : pageReply(r.page || {});
      }
      case "browse_back": {
        const r = await call("back");
        return r.error ? failed(r) : pageReply(r.page || {}, "Went back.");
      }
      case "browse_done": {
        await call("close").catch(() => {});
        lastItems = new Map();
        return "Closed Liv's browser.";
      }
      case "browse_click": {
        const ref = String(input.ref || "");
        const d = await call("describe", { ref });
        if (d.error) return failed(d);
        const item = d.item || lastItems.get(ref);
        if (!item) return `There's no ${ref} on the page now — browse_read again.`;
        if (!browseUrlAllowed(d.url || `https://${host}`, deps.places)) return "Liv doesn't act on bank, card, bill or tax sites.";
        if (browseNeedsConfirm(item, "click") && !(await ask(browseConfirmQuestion(item, hostOf(d.url) || host, "click")))) {
          return `The person said no to tapping "${item.label || ref}". Don't try it another way; ask them what they'd like.`;
        }
        const r = await call("click", { ref, label: String(item.label || "") });
        return r.error ? failed(r) : pageReply(r.page || {}, `Tapped "${item.label || ref}".`);
      }
      case "browse_type": {
        const ref = String(input.ref || "");
        const d = await call("describe", { ref });
        if (d.error) return failed(d);
        const item = d.item || lastItems.get(ref);
        if (!item) return `There's no ${ref} on the page now — browse_read again.`;
        if (isSensitiveField(item)) return "That field is for a password, card or code — Liv doesn't type those. Ask the person to fill it in on the page.";
        const text = String(input.text ?? "").slice(0, 500);
        const submit = input.submit === true;
        if (submit && !(await ask(browseConfirmQuestion(item, hostOf(d.url) || host, "submit")))) {
          const r0 = await call("type", { ref, text, submit: false, label: String(item.label || "") });
          return r0.error ? failed(r0) : pageReply(r0.page || {}, `Typed into "${item.label || ref}" but didn't send it — the person said no.`);
        }
        const r = await call("type", { ref, text, submit, label: String(item.label || "") });
        return r.error ? failed(r) : pageReply(r.page || {}, `Typed into "${item.label || ref}"${submit ? " and pressed Enter" : ""}.`);
      }
      case "browse_choose": {
        const ref = String(input.ref || "");
        const r = await call("choose", { ref, option: String(input.option || "").slice(0, 120) });
        return r.error ? failed(r) : pageReply(r.page || {}, `Chose "${input.option}".`);
      }
      default:
        return `Unknown browser tool ${name}.`;
    }
  }
  return { run };
}
