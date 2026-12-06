// assistant-device-tools.js — Liv controlling the app itself (AI_ASSISTANT_DESIGN.md
// decision 6: "full control: navigation, Listen/Watch playback, alarms and timers")
// and the on-phone quick commands (decision #35: exact simple commands run
// instantly and free, offline and after the cap; anything uncertain goes to Liv).
//
// Device tools run in the app (assistant-tool-layer.js classifies anything not on
// the server as "device"). This module holds their specs and the pure parsing;
// app.js applies them through the page openers, the playback controls and the
// Clock (AlarmKit on the iPhone).

export const PAGES = Object.freeze({
  home: "Home", calendar: "Calendar", tasks: "Tasks", meal_plan: "Meal Plan", recipes: "Recipes",
  shop: "Shop", finance: "Finance", news: "News", scores: "Scores", weather: "Weather",
  watch: "Watch", listen: "Listen", explore: "Explore", document: "Document", photos: "Photos",
  mail: "Mail", contacts: "Contacts", exercise: "Exercise", leisure: "Leisure",
});

const PAGE_WORDS = {
  home: ["home", "landing", "start"], calendar: ["calendar", "schedule", "agenda"], tasks: ["tasks", "to do", "todo", "to-do"],
  meal_plan: ["meal plan", "meals", "menu"], recipes: ["recipes", "recipe box", "recipe book"], shop: ["shop", "shopping list", "grocery list", "groceries", "list"],
  finance: ["finance", "money", "transactions", "budget", "receipts"], news: ["news", "articles", "the paper"], scores: ["scores", "sports"],
  weather: ["weather", "forecast"], watch: ["watch", "watchlist", "watch list", "movies", "tv"], listen: ["listen", "podcasts", "music", "radio", "audiobooks"],
  explore: ["explore", "trips", "travel"], document: ["document", "documents", "files", "safe"], photos: ["photos", "pictures"],
  mail: ["mail", "email", "inbox"], contacts: ["contacts", "people"], exercise: ["exercise", "workouts"], leisure: ["leisure", "dutch", "hobbies"],
};

export const PLAYBACK_ACTIONS = Object.freeze(["play", "pause", "toggle", "skip_forward", "skip_back"]);

export const DEVICE_TOOLS = Object.freeze([
  {
    name: "open_page",
    description: "Open a page of the app for the person (\"open my receipts\" → finance). Closes the chat so they can see it.",
    input_schema: { type: "object", properties: { page: { type: "string", enum: Object.keys(PAGES) } }, required: ["page"] },
  },
  {
    name: "playback",
    description: "Control what's playing in Listen (podcast, audiobook, article read aloud, radio): play, pause, toggle, skip_forward (30 s) or skip_back (15 s).",
    input_schema: { type: "object", properties: { action: { type: "string", enum: [...PLAYBACK_ACTIONS] } }, required: ["action"] },
  },
  {
    name: "set_timer",
    description: "Start a timer on the phone (it rings even when the phone is locked, on the iPhone).",
    input_schema: { type: "object", properties: {
      minutes: { type: "number", minimum: 0, maximum: 1440 }, seconds: { type: "number", minimum: 0, maximum: 3600 },
      label: { type: "string", description: "e.g. \"Pasta\"." } }, required: [] },
  },
  {
    name: "set_alarm",
    description: "Set an alarm on the phone for a time (24-hour HH:MM), optionally repeating on weekdays (0 = Sunday … 6 = Saturday).",
    input_schema: { type: "object", properties: {
      time: { type: "string", pattern: "^([01]?\\d|2[0-3]):[0-5]\\d$" }, label: { type: "string" },
      weekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } } }, required: ["time"] },
  },
]);

export function pageFor(words) {
  const q = String(words || "").toLowerCase().replace(/^(my|the)\s+/, "").trim();
  if (q in PAGES) return q;
  for (const [page, list] of Object.entries(PAGE_WORDS)) if (list.includes(q)) return page;
  return null;
}

// "10 minutes", "1 hour 30 minutes", "90 seconds", "1h30", "5 min" → seconds (or 0).
export function durationSeconds(text) {
  const s = String(text || "").toLowerCase();
  let total = 0;
  let hit = false;
  for (const [, n, unit] of s.matchAll(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g)) {
    hit = true;
    const v = Number(n);
    total += unit.startsWith("h") ? v * 3600 : unit.startsWith("m") ? v * 60 : v;
  }
  const compact = /\b(\d+)h(\d+)\b/.exec(s);
  if (!hit && compact) { hit = true; total = Number(compact[1]) * 3600 + Number(compact[2]) * 60; }
  return hit ? Math.round(total) : 0;
}

// "7", "7am", "7:30 pm", "19:15" → "HH:MM" (or null). A bare hour is taken as given (7 → 07:00).
export function alarmTime(text) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(String(text || "").toLowerCase().trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const ap = m[3]?.[0];
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

// ── Quick commands (#35) ─────────────────────────────────────────────────────────
// Exact shapes only; anything else → null and the request goes to Liv as usual.
// Returns { tool, input } with the same tool names Liv uses, so the app runs one path.
export function parseQuickCommand(text) {
  const t = String(text || "").trim().replace(/[.!?]+$/, "").replace(/^(hey liv,?|liv,?|please)\s+/i, "").replace(/\s+please$/i, "");
  const low = t.toLowerCase();
  if (!low || low.length > 80) return null;

  let m = /^(?:set (?:a )?|start (?:a )?)?timer(?: for)? (.+?)(?: (?:for|called|named) (.+))?$/.exec(low)
    || /^(?:set (?:a |an )?)?(.+?) timer(?: (?:for|called) (.+))?$/.exec(low);
  if (m) {
    const secs = durationSeconds(m[1]);
    if (secs > 0 && secs <= 24 * 3600) return { tool: "set_timer", input: { seconds: secs, ...(m[2] ? { label: cap(m[2]) } : {}) } };
  }

  m = /^(?:set (?:an )?)?alarm (?:for |at )?(.+?)(?: (?:called|for) (.+))?$/.exec(low) || /^wake me (?:up )?at (.+)$/.exec(low);
  if (m) {
    const time = alarmTime(m[1]);
    if (time) return { tool: "set_alarm", input: { time, ...(m[2] ? { label: cap(m[2]) } : {}) } };
  }

  m = /^(?:open|show(?: me)?|go to)\s+(.+)$/.exec(low);
  if (m) {
    const page = pageFor(m[1]);
    if (page) return { tool: "open_page", input: { page } };
  }

  if (/^(?:pause|stop)(?: (?:it|the podcast|playback|the audio))?$/.test(low)) return { tool: "playback", input: { action: "pause" } };
  if (/^(?:play|resume|keep playing|continue)(?: (?:it|the podcast|playback))?$/.test(low)) return { tool: "playback", input: { action: "play" } };
  if (/^(?:skip ahead|skip forward|forward|skip)$/.test(low)) return { tool: "playback", input: { action: "skip_forward" } };
  if (/^(?:go back|skip back|back up|rewind)$/.test(low)) return { tool: "playback", input: { action: "skip_back" } };

  m = /^add (.+?) to (?:the |my )?(?:shopping |grocery )?list$/.exec(low);
  if (m) {
    const items = m[1].split(/\s*(?:,|\band\b)\s*/).map((x) => x.trim()).filter(Boolean);
    if (items.length && items.length <= 10 && items.every((x) => x.length <= 40)) return { tool: "add_shopping_items", input: { items } };
  }
  return null;
}

function cap(s) { const x = String(s || "").trim(); return x ? x[0].toUpperCase() + x.slice(1) : x; }

// The short reply shown for a quick command (Liv's voice, no model call).
export function quickReply(tool, input, resultText) {
  return String(resultText || "").trim() || "Done.";
}
