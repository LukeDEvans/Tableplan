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
import { ASSISTANT_TOOLS, toolAllowed, requiresConfirmation } from "./assistant-tools.js";
import { scheduleText } from "./assistant-jobs.js";
import { SERVER_READ_GATES } from "./supabase/functions/liv-mcp/server-reads.js";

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
  // Step 3 (2026-12-06): the app-only writes, now in liv-mcp under the same names.
  update_task: "update_task", add_book: "add_book", update_book_status: "update_book_status", remove_from_list: "remove_from_list",
  log_meal: "log_meal", log_checklist_entry: "log_checklist_entry", log_workout: "log_workout", add_workout: "add_workout",
  add_piano_song: "add_piano_song", add_travel_idea: "add_travel_idea", add_trip_itinerary_day: "add_trip_itinerary_day",
  add_trip_expense: "add_trip_expense", generate_packing_list: "generate_packing_list",
  get_weather: "get_weather", web_search: "web_search", read_web_page: "read_web_page",
  search_mail: "search_mail", read_mail_thread: "read_mail_thread", query_transactions: "query_transactions",
});

// A server tool behind an assistant switch (Mail / Finance / Health) — offered and
// run only while it's on (liv-mcp checks again).
const serverGateOpen = (name, access = {}) => !SERVER_READ_GATES[name] || access?.[SERVER_READ_GATES[name]] === true;

const serverList = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS].filter((t) => !NOT_FOR_LIV.has(t.name));
export const SERVER_TOOL_NAMES = Object.freeze(new Set(serverList.map((t) => t.name)));
const SERVER_DESTRUCTIVE = new Set(serverList.filter((t) => t.annotations?.destructiveHint).map((t) => t.name));
const SERVER_READ = new Set(serverList.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));

// Writes that always land in the household's shared data.
const HOUSEHOLD_ONLY_WRITES = new Set(["add_shopping_items", "set_meal", "add_trip", "add_travel_idea", "add_trip_itinerary_day", "add_trip_expense", "generate_packing_list"]);
// Writes whose `view` decides; value = the view used when none is given.
const VIEW_WRITES = Object.freeze({
  add_event: "personal", update_event: "personal", add_task: "personal", complete_task: "personal",
  add_watch_item: "household", set_watch_status: "household",
  update_task: "personal", add_book: "personal", update_book_status: "personal",
  change_tasks: "personal", add_recurring_task: "personal", update_recurring_task: "personal",
});

// Task changes (never deleting — that always asks). The owner, 2026-12-22: Liv may make any
// of them without asking, on his own and the shared list. `access.tasks` says how:
//   "free"   no asking (the app owner's own chats and jobs)
//   "ask"    every one waits as an Approve card (the nightly check-in: Liv's own ideas)
//   default  decision 18's rule: his own right away, the household's shared list asks
export const TASK_WRITES = Object.freeze(new Set(["add_task", "complete_task", "update_task", "change_tasks", "add_recurring_task", "update_recurring_task"]));

// Always asked first: a standing job runs on its own later (#28), so the person
// approves the job itself — what it does and when.
const ALWAYS_CONFIRM = new Set(["create_job"]);

// Decision 18 for a server tool call.
export function serverNeedsConfirm(name, input = {}, { tasks = "" } = {}) {
  if (ALWAYS_CONFIRM.has(name) || SERVER_DESTRUCTIVE.has(name)) return true;
  if (TASK_WRITES.has(name) && (tasks === "free" || tasks === "ask")) return tasks === "ask";
  // One shared task among several is enough to ask.
  if (name === "change_tasks" && (Array.isArray(input?.changes) ? input.changes : []).some((c) => c?.view === "household")) return true;
  if (HOUSEHOLD_ONLY_WRITES.has(name)) return true;
  if (name in VIEW_WRITES) return (input?.view || VIEW_WRITES[name]) === "household";
  return false;
}

// Decision 18 for the app's own tools (chats not in agent mode — everyone but the
// owner today): the same rule as the server's. A tool the server covers follows its
// server twin; the trip tools always change the household's shared trips. `view` is
// the view on screen — the app's event, task and Watch tools write to it.
const CLIENT_HOUSEHOLD_WRITES = new Set(["add_travel_idea", "add_trip_itinerary_day", "add_trip_expense", "generate_packing_list"]);
const CLIENT_TWIN = Object.freeze({});
export function clientNeedsConfirm(name, input = {}, { view = "personal" } = {}) {
  if (requiresConfirmation(name) || CLIENT_HOUSEHOLD_WRITES.has(name)) return true;
  const twin = COVERED_BY_SERVER[name] || CLIENT_TWIN[name];
  if (!twin || !SERVER_TOOL_NAMES.has(twin) || SERVER_READ.has(twin)) return false;
  return serverNeedsConfirm(twin, { ...input, view: input?.view || view });
}

// What the confirm card asks for a shared Household change.
export function householdConfirmQuestion(name, input = {}) {
  const t = String(input?.title || input?.item || input?.name || input?.recipe || "").trim();
  const what = {
    add_grocery_item: `Add "${t}" to the household's shopping list?`,
    remove_grocery_item: `Take "${t}" off the household's shopping list?`,
    set_meal: "Change the household's meal plan?",
    add_trip: `Add the trip "${t}" to the household's trips?`,
    add_travel_idea: `Add "${t}" to the household's travel ideas?`,
    add_trip_itinerary_day: "Change the household's trip itinerary?",
    add_trip_expense: "Add an expense to the household's trip?",
    generate_packing_list: "Make a packing list on the household's trip?",
    add_event: `Add "${t}" to the household calendar?`,
    update_event: `Change "${t}" on the household calendar?`,
    add_task: `Add the household task "${t}"?`,
    update_task: `Change the household task "${t}"?`,
    complete_task: `Tick off the household task "${t}"?`,
    add_to_watchlist: `Add "${t}" to the household's Watch list?`,
    mark_watched: `Mark "${t}" watched on the household's Watch list?`,
  }[name];
  return what || "Change the household's shared items?";
}

// "server" | "confirm" | "device" | "unknown". `access` is the Mail / Finance /
// Health switches; a gated device tool that's switched off is "unknown".
export function classifyTool(name, input = {}, access = {}) {
  if (SERVER_TOOL_NAMES.has(name)) {
    if (!serverGateOpen(name, access)) return "unknown";
    return serverNeedsConfirm(name, input, { tasks: access.tasks }) ? "confirm" : "server";
  }
  if (DEVICE_TOOL_NAMES.has(name) && toolAllowed(name, access)) return "device";
  return "unknown";
}

export const DEVICE_TOOL_NAMES = Object.freeze(new Set(ASSISTANT_TOOLS.map((t) => t.name).filter((n) => !(n in COVERED_BY_SERVER))));

export function isServerReadTool(name) { return SERVER_READ.has(name); }

// The tool specs the model sees in agent mode (neutral JSON Schema shape).
export function agentToolSpecs(access = {}) {
  const server = serverList.filter((t) => serverGateOpen(t.name, access)).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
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
    case "add_travel_idea": return `Add the travel idea "${String(input.destination || "").trim()}" to Explore?`;
    case "add_trip_itinerary_day": return `Add ${input.date || "a day"} to the trip "${String(input.trip_name || "").trim()}"?`;
    case "add_trip_expense": return `Log $${Number(input.amount || 0).toFixed(2)} on the trip "${String(input.trip_name || "").trim()}"?`;
    case "generate_packing_list": return `Add ${Array.isArray(input.items) ? input.items.length : "these"} items to "${String(input.trip_name || "").trim()}"'s packing list?`;
    case "update_task": return `Change the task "${t}"${shared}?`;
    case "add_book": return `Add "${t}" to the reading list${shared}?`;
    case "update_book_status": return `Mark "${t}" ${input.status === "read" ? "read" : input.status === "reading" ? "reading" : "want to read"}${shared}?`;
    case "remove_from_list": return `Remove "${t}" from the ${input.list === "reading" ? "reading" : "Watch"} list?`;
    case "add_event": return `Add "${t}"${when} to the calendar${shared}?`;
    case "update_event": return `Change "${t}" on the calendar${shared}?`;
    case "delete_event": return `Delete the calendar event "${t}"?`;
    case "add_task": return `Add the task "${t}"${shared}?`;
    case "complete_task": return `Mark "${t}" ${input.done === false ? "not done" : "done"}${shared}?`;
    case "delete_task": return `Delete the task "${t}"?`;
    case "change_tasks": {
      const list = Array.isArray(input.changes) ? input.changes : [];
      const words = { add: "add", complete: "tick off", update: "change", update_recurring: "change" };
      return `Make ${list.length === 1 ? "this task change" : `these ${list.length} task changes`}${shared}: ${list.slice(0, 6).map((c) => `${words[c?.op] || "change"} "${String(c?.title || "").trim()}"`).join(", ")}${list.length > 6 ? "…" : ""}?`;
    }
    case "add_recurring_task": return `Repeat "${t}" every ${(Array.isArray(input.days) ? input.days : []).join(", ") || "week"}${shared}?`;
    case "update_recurring_task": return `Change the repeating task "${t}"${Array.isArray(input.days) && input.days.length ? ` to every ${input.days.join(", ")}` : ""}${shared}?`;
    case "delete_recurring_task": return `Stop "${t}" repeating?`;
    case "add_watch_item": return `Add "${t}" to the Watch list${shared}?`;
    case "set_watch_status": return `Mark "${t}" ${input.status === "want" ? "as want to watch" : "watched"}${shared}?`;
    case "remove_watch_item": return `Remove "${t}" from the Watch list?`;
    case "create_job": return `Set up the standing job "${t}" — ${input.calendar ? `when ${input.calendar} changes` : scheduleText({ days: input.days, time: input.time })}: ${String(input.instruction || "").slice(0, 200)}?`;
    case "delete_job": return "Delete this standing job?";
    default: return `Allow "${name}"?`;
  }
}
