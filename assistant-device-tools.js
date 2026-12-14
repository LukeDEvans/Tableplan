// assistant-device-tools.js — Liv controlling the app itself (AI_ASSISTANT_DESIGN.md
// decision 6: "full control: navigation, Listen/Watch playback, alarms and timers")
// and the on-phone quick commands (decision #35: exact simple commands run
// instantly and free, offline and after the cap; anything uncertain goes to Liv).
//
// Device tools run in the app (assistant-tool-layer.js classifies anything not on
// the server as "device"). This module holds their specs and the pure parsing;
// app.js applies them through the page openers, the playback controls and the
// Clock (AlarmKit on the iPhone).

import { BROWSE_TOOLS } from "./browser-agent.js";

export const PAGES = Object.freeze({
  home: "Home", calendar: "Calendar", tasks: "Tasks", meal_plan: "Meal Plan", recipes: "Recipes",
  shop: "Shop", finance: "Finance", news: "News", scores: "Scores", weather: "Weather",
  watch: "Watch", listen: "Listen", explore: "Explore", document: "Document", photos: "Photos",
  mail: "Mail", contacts: "Contacts", exercise: "Health", leisure: "Leisure",
});

const PAGE_WORDS = {
  home: ["home", "landing", "start"], calendar: ["calendar", "schedule", "agenda"], tasks: ["tasks", "to do", "todo", "to-do"],
  meal_plan: ["meal plan", "meals", "menu"], recipes: ["recipes", "recipe box", "recipe book"], shop: ["shop", "shopping list", "grocery list", "groceries", "list"],
  finance: ["finance", "money", "transactions", "budget", "receipts"], news: ["news", "articles", "the paper"], scores: ["scores", "sports"],
  weather: ["weather", "forecast"], watch: ["watch", "watchlist", "watch list", "movies", "tv"], listen: ["listen", "podcasts", "music", "radio", "audiobooks"],
  explore: ["explore", "trips", "travel"], document: ["document", "documents", "files", "safe"], photos: ["photos", "pictures"],
  mail: ["mail", "email", "inbox"], contacts: ["contacts", "people"], exercise: ["health", "exercise", "workouts", "nutrition", "daily dozen", "food log"], leisure: ["leisure", "dutch", "hobbies"],
};

// Home (HOME_DESIGN.md): Home Assistant, reached from the phone. The actions are
// home-assistant.js's HOME_ACTIONS (kept in step by test/home-assistant.test.js).
export const HOME_TOOL_ACTIONS = Object.freeze(["turn_on", "turn_off", "toggle", "set_brightness", "set_temperature", "open", "close", "stop", "lock", "unlock", "activate", "arm", "disarm"]);

export const PLAYBACK_ACTIONS = Object.freeze(["play", "pause", "toggle", "skip_forward", "skip_back", "next"]);

export const DEVICE_TOOLS = Object.freeze([
  {
    name: "open_page",
    description: "Open a page of the app for the person (\"open my receipts\" → finance). Closes the chat so they can see it.",
    input_schema: { type: "object", properties: { page: { type: "string", enum: Object.keys(PAGES) } }, required: ["page"] },
  },
  {
    name: "playback",
    description: "Control what's playing in Listen (podcast, audiobook, article read aloud, radio, music): play, pause, toggle, skip_forward (30 s), skip_back (15 s), or next — the next episode / article in Up Next (or the album's next song); the one left goes to the back of Up Next, not marked played.",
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
    name: "home_status",
    description: "What's on, open, locked or how warm it is at home (Home Assistant). Give a room, a device or a kind of device (lights, locks, thermostat…) to narrow it; nothing gives the whole house.",
    input_schema: { type: "object", properties: {
      room: { type: "string", description: "A room, e.g. \"Kitchen\"." },
      device: { type: "string", description: "A device by name, e.g. \"front door\" or \"living room lamp\"." },
      kind: { type: "string", description: "lights, switches, fans, blinds, garage, locks, thermostat, tv, scenes, alarm, temperature, doors, motion." } }, required: [] },
  },
  {
    name: "home_control",
    description: "Control devices at home through Home Assistant: lights, switches, fans, blinds, garage doors, locks, the thermostat, the TV, scenes and the alarm. Name a device, or a room and/or a kind (\"kitchen\" + \"lights\") to act on several. set_brightness takes 0–100; set_temperature takes degrees. Unlocking, opening a garage or gate and disarming the alarm show the person a confirm first — call it anyway when asked.",
    input_schema: { type: "object", properties: {
      action: { type: "string", enum: [...HOME_TOOL_ACTIONS] },
      device: { type: "string" }, room: { type: "string" }, kind: { type: "string" },
      value: { type: "number", description: "Brightness percent or temperature." } }, required: ["action"] },
  },
  {
    name: "set_alarm",
    description: "Set an alarm on the phone for a time (24-hour HH:MM), optionally repeating on weekdays (0 = Sunday … 6 = Saturday).",
    input_schema: { type: "object", properties: {
      time: { type: "string", pattern: "^([01]?\\d|2[0-3]):[0-5]\\d$" }, label: { type: "string" },
      weekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } } }, required: ["time"] },
  },
  // Liv using her own browser on the phone (BROWSER_DESIGN §12, step 6; browser-agent.js).
  ...BROWSE_TOOLS,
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
  if (/^(?:next|next (?:episode|one|item|article|song|track)|play the next (?:episode|one|item|article|song|track)|skip (?:this|this one|this episode|to the next(?: one| episode)?))$/.test(low)) return { tool: "playback", input: { action: "next" } };
  if (/^(?:skip ahead|skip forward|forward|skip)$/.test(low)) return { tool: "playback", input: { action: "skip_forward" } };
  if (/^(?:go back|skip back|back up|rewind)$/.test(low)) return { tool: "playback", input: { action: "skip_back" } };

  // Home (HOME_DESIGN.md): "turn off the kitchen lights", "lock the front door",
  // "dim the lamp to 30%". Which device that is gets worked out against the house.
  m = /^(?:turn|switch) (on|off) (?:the |all the )?(.+)$/.exec(low) || /^(?:turn|switch) (?:the |all the )?(.+?) (on|off)$/.exec(low);
  if (m) {
    const [onOff, what] = m[1] === "on" || m[1] === "off" ? [m[1], m[2]] : [m[2], m[1]];
    if (what && what.length <= 40) return { tool: "home_control", input: { action: onOff === "on" ? "turn_on" : "turn_off", device: what } };
  }
  m = /^(lock|unlock) (?:the )?(.+)$/.exec(low);
  if (m && m[2].length <= 40) return { tool: "home_control", input: { action: m[1], device: m[2] } };
  m = /^(?:dim|set|turn) (?:the )?(.+?) (?:to|at) (\d{1,3})\s*(?:%|percent)$/.exec(low);
  if (m && Number(m[2]) <= 100) return { tool: "home_control", input: { action: "set_brightness", device: m[1], value: Number(m[2]) } };
  m = /^set (?:the )?(?:thermostat|heat|temperature|heating) (?:to )?(\d{2})(?:°| degrees)?$/.exec(low);
  if (m) return { tool: "home_control", input: { action: "set_temperature", kind: "thermostat", value: Number(m[1]) } };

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
