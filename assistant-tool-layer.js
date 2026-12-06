// assistant-tool-layer.js — which of Liv's tools run where (AI_ASSISTANT_DESIGN.md
// build step 2: "the server-side tools (liv-mcp) become the only tools").
//
//   server   liv-mcp's read and write tools, run by the gateway as the signed-in
//            person (supabase/functions/liv-mcp; logged in assistant_changes under
//            LIV_APP_KEY_ID so Undo and Activity see them)
//   confirm  a server tool that needs the person's OK first (decision 18:
//            deleting anything, and changing shared Household items — the shared
//            calendar, meal plan, shopping list, trips, Household tasks and Watch
//            list). The app shows Approve / Edit, then runs it through liv-mcp.
//   device   tools only the app can run today (the old client registry,
//            assistant-tools.js, minus what liv-mcp now covers): things on the
//            phone and the areas liv-mcp doesn't reach yet (books, workouts, mail,
//            Finance, contacts, weather, web). Step 3 moves these server-side one
//            by one; each move is just a line here.
//
// Pure data + small pure helpers; shared by the gateway bundle and the client.

import { TOOLS as MCP_READ_TOOLS } from "./supabase/functions/liv-mcp/tools.js";
import { WRITE_TOOLS as MCP_WRITE_TOOLS } from "./supabase/functions/liv-mcp/write-tools.js";
import { ASSISTANT_TOOLS, toolAllowed } from "./assistant-tools.js";
import { scheduleText } from "./assistant-jobs.js";

// assistant_changes.key_id for changes Liv made inside the app (not a connector key).
export const LIV_APP_KEY_ID = "00000000-0000-4000-8000-0000000011a0";

// liv-mcp tools Liv in the app doesn't get: diagnostics and the coding log.
// post_status is Duet's way to post cards into Liv's chat (#30); Liv doesn't need it.
const NOT_FOR_LIV = new Set(["liv_health", "list_improvements", "mark_improvement_done", "post_status"]);

// Old client tools that liv-mcp now covers (the client copy is no longer offered
// in agent mode). Value = the liv-mcp tool that replaces it.
export const COVERED_BY_SERVER = Object.freeze({
  add_task: "add_task", complete_task: "complete_task", delete_task: "delete_task",
  add_grocery_item: "add_shopping_items", remove_grocery_item: "remove_shopping_items",
  set_meal: "set_meal", add_to_watchlist: "add_watch_item", mark_watched: "set_watch_status",
  add_event: "add_event", update_event: "update_event", delete_event: "delete_event",
  search_recipes: "search_recipes", get_recipe: "get_recipe", add_trip: "add_trip",
  get_calendar_range: "get_calendar_range", list_tasks: "list_tasks", search: "search",
  log_improvement: "log_improvement", find_contact: "find_contact",
  ask_household: "ask_household", answer_household_question: "answer_household_question",
  create_job: "create_job", list_jobs: "list_jobs", update_job: "update_job", delete_job: "delete_job",
});

const serverList = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS].filter((t) => !NOT_FOR_LIV.has(t.name));
export const SERVER_TOOL_NAMES = Object.freeze(new Set(serverList.map((t) => t.name)));
const SERVER_DESTRUCTIVE = new Set(serverList.filter((t) => t.annotations?.destructiveHint).map((t) => t.name));
const SERVER_READ = new Set(serverList.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));

// Writes that always land in the household's shared data.
const HOUSEHOLD_ONLY_WRITES = new Set(["add_shopping_items", "set_meal", "add_trip"]);
// Writes whose `view` decides; value = the view used when none is given.
const VIEW_WRITES = Object.freeze({
  add_event: "personal", update_event: "personal", add_task: "personal", complete_task: "personal",
  add_watch_item: "household", set_watch_status: "household",
});

// Always asked first: a standing job runs on its own later (#28), so the person
// approves the job itself — what it does and when.
const ALWAYS_CONFIRM = new Set(["create_job"]);

// Decision 18 for a server tool call.
export function serverNeedsConfirm(name, input = {}) {
  if (ALWAYS_CONFIRM.has(name) || SERVER_DESTRUCTIVE.has(name)) return true;
  if (HOUSEHOLD_ONLY_WRITES.has(name)) return true;
  if (name in VIEW_WRITES) return (input?.view || VIEW_WRITES[name]) === "household";
  return false;
}

// "server" | "confirm" | "device" | "unknown". `access` is the Mail / Finance /
// Health switches; a gated device tool that's switched off is "unknown".
export function classifyTool(name, input = {}, access = {}) {
  if (SERVER_TOOL_NAMES.has(name)) return serverNeedsConfirm(name, input) ? "confirm" : "server";
  if (DEVICE_TOOL_NAMES.has(name) && toolAllowed(name, access)) return "device";
  return "unknown";
}

export const DEVICE_TOOL_NAMES = Object.freeze(new Set(ASSISTANT_TOOLS.map((t) => t.name).filter((n) => !(n in COVERED_BY_SERVER))));

export function isServerReadTool(name) { return SERVER_READ.has(name); }

// The tool specs the model sees in agent mode (neutral JSON Schema shape).
export function agentToolSpecs(access = {}) {
  const server = serverList.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const device = ASSISTANT_TOOLS
    .filter((t) => DEVICE_TOOL_NAMES.has(t.name) && toolAllowed(t.name, access))
    .map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  return [...server, ...device];
}

// A short line for the chat when a server tool ran ("Added milk to the list").
export function toolRanLine(name, text) {
  const first = String(text || "").split("\n")[0].trim();
  if (SERVER_READ.has(name)) return null; // reads stay quiet, as before
  return first.length > 160 ? `${first.slice(0, 157)}…` : first;
}

// The question on the Approve card for a server tool that needs an OK (decision 18).
export function confirmQuestion(name, input = {}) {
  const t = String(input.title || input.name || "").trim();
  const items = Array.isArray(input.items) ? input.items.filter(Boolean).join(", ") : "";
  const when = input.date ? ` on ${input.date}` : "";
  const shared = (input.view || VIEW_WRITES[name]) === "household" ? " (shared with your household)" : "";
  switch (name) {
    case "add_shopping_items": return `Add ${items || "these"} to the shopping list?`;
    case "remove_shopping_items": return `Remove ${items || "these"} from the shopping list?`;
    case "set_meal": return `Put ${input.recipe || input.text || input.special || "this"} on the meal plan for ${input.meal || "the meal"}${when}?`;
    case "clear_meal": return `Clear ${input.meal || "the meal"}${when} on the meal plan?`;
    case "add_trip": return `Add the trip "${t}" to Explore?`;
    case "add_event": return `Add "${t}"${when} to the calendar${shared}?`;
    case "update_event": return `Change "${t}" on the calendar${shared}?`;
    case "delete_event": return `Delete the calendar event "${t}"?`;
    case "add_task": return `Add the task "${t}"${shared}?`;
    case "complete_task": return `Mark "${t}" ${input.done === false ? "not done" : "done"}${shared}?`;
    case "delete_task": return `Delete the task "${t}"?`;
    case "add_watch_item": return `Add "${t}" to the Watch list${shared}?`;
    case "set_watch_status": return `Mark "${t}" ${input.status === "want" ? "as want to watch" : "watched"}${shared}?`;
    case "remove_watch_item": return `Remove "${t}" from the Watch list?`;
    case "create_job": return `Set up the standing job "${t}" — ${input.calendar ? `when ${input.calendar} changes` : scheduleText({ days: input.days, time: input.time })}: ${String(input.instruction || "").slice(0, 200)}?`;
    case "delete_job": return "Delete this standing job?";
    default: return `Allow "${name}"?`;
  }
}
