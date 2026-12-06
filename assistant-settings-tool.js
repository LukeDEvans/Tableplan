// assistant-settings-tool.js — Liv changing the person's own settings
// (AI_ASSISTANT_DESIGN.md decision #34: "a tool to change the person's own
// settings right away … with undo"). The `change_setting` device tool: the app
// validates here, applies through its normal setters, and offers Undo.
//
// v1 covers the settings that are each person's own and safe to flip by voice:
// display mode, theme, layout and Liv's tone. Owner-only settings (households,
// the budget) are never here — the model is told to send the person to Settings.

import { THEME_MODES, CONTROLS_PLACES, THEMES, THEME_CHOICES } from "./theme.js";
import { LIV_TONES } from "./assistant-settings-ui.js";

export const CHANGEABLE_SETTINGS = Object.freeze({
  mode: { label: "Display mode", values: THEME_MODES, words: { light: "Light", dark: "Dark", auto: "Auto (follows the phone)" } },
  theme: { label: "Theme", values: THEME_CHOICES, words: Object.fromEntries(THEME_CHOICES.map((k) => [k, THEMES[k]?.label || (k === "seasonal" ? "Seasonal" : k)])) },
  layout: { label: "Layout", values: CONTROLS_PLACES, words: { top: "Top-down", bottom: "Bottom-up" } },
  tone: { label: "Liv's tone", values: LIV_TONES.map(([k]) => k), words: Object.fromEntries(LIV_TONES) },
});

const ALIASES = {
  mode: { "dark mode": "dark", night: "dark", "light mode": "light", day: "light", automatic: "auto", system: "auto" },
  layout: { "top-down": "top", topdown: "top", "bottom-up": "bottom", bottomup: "bottom", flipped: "bottom", original: "top" },
  tone: { "warm and chatty": "chatty", chatty: "chatty", concise: "concise", brief: "concise", irish: "irish", dry: "dry" },
};

// → { ok: true, setting, value, label, word } or { ok: false, message }.
export function resolveSettingChange(setting, value) {
  const s = String(setting || "").toLowerCase().trim();
  const spec = CHANGEABLE_SETTINGS[s];
  if (!spec) return { ok: false, message: `Liv can change: ${Object.values(CHANGEABLE_SETTINGS).map((x) => x.label).join(", ")}. Other settings are in Settings.` };
  const raw = String(value || "").toLowerCase().trim();
  let v = spec.values.includes(raw) ? raw : ALIASES[s]?.[raw];
  if (!v && s === "theme") v = THEME_CHOICES.find((k) => (THEMES[k]?.label || "").toLowerCase() === raw) || null;
  if (!v || !spec.values.includes(v)) return { ok: false, message: `${spec.label} can be: ${spec.values.map((k) => spec.words[k] || k).join(", ")}.` };
  return { ok: true, setting: s, value: v, label: spec.label, word: spec.words[v] || v };
}

export const CHANGE_SETTING_TOOL = Object.freeze({
  name: "change_setting",
  description: "Change one of the person's own settings right away (it can be undone from the chat): mode (light, dark, auto), theme (classic, household, halloween, thanksgiving, christmas, seasonal, urbangreens, or a team: vikings, wolves, wild, twins, gophers, ajax, mnufc), layout (top = Top-down, bottom = Bottom-up) or tone (chatty, concise, irish, dry). For anything else, use app_guide and tell them where it is in Settings.",
  input_schema: {
    type: "object",
    properties: {
      setting: { type: "string", enum: Object.keys(CHANGEABLE_SETTINGS) },
      value: { type: "string", description: "The new value, e.g. \"dark\", \"christmas\", \"bottom\", \"dry\"." },
    },
    required: ["setting", "value"],
  },
});
