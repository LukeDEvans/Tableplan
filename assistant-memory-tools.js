// assistant-memory-tools.js — the specs of Liv's memory tools (step 4),
// kept apart from assistant-memory.js so the gateway bundle and app.js's main
// chunk need no crypto (libsodium loads only when memory is unlocked). What goes in
// front of Liv, and what recall_memory finds, is in assistant-memory-recall.js.

// The device tools Liv uses for memory ("remember that…", "forget that…").
export const MEMORY_TOOLS = Object.freeze([
  {
    name: "remember",
    description: "Save a lasting fact for future chats when the person asks you to remember something (\"remember that Jamie is allergic to shellfish\", \"remember I'm off on Fridays\"). about: \"me\" for a fact about the person (private to them), \"household\" for a fact the whole household shares (only the household's admin can save those). area: finance, mail or health when the fact comes from one of those (it's then only recalled while that switch is on). One short sentence in the third person. For something they mean to do and could forget (\"I need to call the vet\"), use kind \"loose_end\" (with due when they give a day) instead of a task, unless they ask for a task.",
    input_schema: { type: "object", properties: {
      fact: { type: "string", description: "e.g. \"The person prefers weeknight dinners under 40 minutes.\"" },
      about: { type: "string", enum: ["me", "household"] },
      area: { type: "string", enum: ["finance", "mail", "health"] },
      topic: { type: "string", description: "One or two words to file it under, e.g. food, work, kids, travel, home. Reuse a topic already listed when it fits." },
      core: { type: "boolean", description: "True only for the few facts that matter in almost any chat (who they are, family, work, a hard dietary limit)." },
      kind: { type: "string", enum: ["fact", "loose_end"] },
      due: { type: "string", description: "For a loose end: the day it's for, YYYY-MM-DD." } }, required: ["fact", "about"] },
  },
  {
    name: "recall_memory",
    description: "Look through your notes about the person and past chats with them: a topic listed under WHAT YOU REMEMBER, a person, a place, or words from something they told you or you talked about before (\"what did we decide about Duluth\", \"when did we last talk about the car\"). Use it before saying you don't know or don't remember something about them.",
    input_schema: { type: "object", properties: { about: { type: "string", description: "The topic or a few words." }, history: { type: "boolean", description: "Also search past chats. Default true." } }, required: ["about"] },
  },
  {
    name: "forget",
    description: "Forget a saved fact when the person asks (\"forget that\", \"forget what I said about the job\"). Describe the fact in a few words; the closest match is deleted.",
    input_schema: { type: "object", properties: { about: { type: "string", description: "Words from the fact to forget." } }, required: ["about"] },
  },
]);

// #22: which facts may be recalled given the person's assistant switches.
export function recallable(facts, access = {}) {
  return facts.filter((f) => !f.area || access[f.area] === true);
}
