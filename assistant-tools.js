// assistant-tools.js — the ONE typed tool registry for the Live assistant
// (ARCHITECTURE.md §9: the AI acts only through bounded, validated tools).
//
// Shared by the chat function (netlify/functions/chat.js, which sends the API
// specs to Claude) and the client (app.js, which applies each call to `state`
// and decides what needs confirmation / can be undone). Pure data + tiny pure
// helpers — no DOM, no network, no state access.
//
// Per-tool metadata (stripped before the specs go to the API):
//   access: "read"  — looks something up; never mutates state
//           "write" — mutates state through the client applier (default)
//           "log"   — adds to Liv's improvement log (a server table); no undo
//   risk:   "destructive" — removes data; the client asks the owner to confirm first
//   gate:   "mail" | "finance" — only offered when the owner has opted that domain
//           in (both are OFF by default; see assistantAccess below)

// The model the old Netlify chat function (the fallback) runs on; it also honours
// the ASSISTANT_CHAT_MODEL env var. The model gateway (assistant-gateway.js)
// picks its own per request.
import { CHANGE_SETTING_TOOL } from "./assistant-settings-tool.js";
import { DEVICE_TOOLS } from "./assistant-device-tools.js";
import { MEMORY_TOOLS } from "./assistant-memory-tools.js";

export const ASSISTANT_CHAT_MODEL = "claude-sonnet-5-5";

const BASE_TOOLS = [
  {
    name: "add_task",
    description: "Add a task to the person's do-planner for a specific day or the backlog.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Task title" },
        day_id: {
          type: "string",
          description: "Day ID: saturday, sunday, monday, tuesday, wednesday, thursday, friday (the week runs Saturday–Friday), or backlog",
          default: "backlog"
        }
      },
      required: ["title"]
    }
  },
  {
    name: "complete_task",
    description: "Mark a task as done by matching its title.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Task title (partial match is fine)" }
      },
      required: ["title"]
    }
  },
  {
    name: "add_grocery_item",
    description: "Add an item to the person's grocery list.",
    input_schema: {
      type: "object",
      properties: {
        item: { type: "string", description: "Item name" }
      },
      required: ["item"]
    }
  },
  {
    name: "remove_grocery_item",
    description: "Remove an item from the person's grocery list.",
    input_schema: {
      type: "object",
      properties: {
        item: { type: "string", description: "Item name to remove" }
      },
      required: ["item"]
    }
  },
  {
    name: "set_meal",
    description: "Add a recipe or meal to a day in the meal plan.",
    input_schema: {
      type: "object",
      properties: {
        recipe_name: { type: "string", description: "Recipe or meal name" },
        day_id: {
          type: "string",
          description: "Day ID: saturday, sunday, monday, tuesday, wednesday, thursday, or friday (the week runs Saturday–Friday)"
        },
        meal_type: { type: "string", enum: ["breakfast", "lunch", "dinner"] }
      },
      required: ["recipe_name", "day_id", "meal_type"]
    }
  },
  {
    name: "add_to_watchlist",
    description: "Add a movie or TV show to the person's watchlist.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        type: { type: "string", enum: ["movie", "tv"] }
      },
      required: ["title", "type"]
    }
  },
  {
    name: "add_book",
    description: "Add a book to the person's reading list.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        authors: { type: "array", items: { type: "string" }, description: "Author names (use [] if unknown)" }
      },
      required: ["title"]
    }
  },
  {
    name: "mark_watched",
    description: "Mark a movie or TV show as watched.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title to match (partial match is fine)" }
      },
      required: ["title"]
    }
  },
  {
    name: "update_book_status",
    description: "Update the reading status of a book.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Book title to match" },
        status: { type: "string", enum: ["want", "reading", "read"], description: "New status" }
      },
      required: ["title", "status"]
    }
  },
  {
    name: "log_meal",
    description: "Log a meal or food item that the person actually ate (food log, not meal plan).",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Food or meal name" },
        meal_type: { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] },
        date: { type: "string", description: "ISO date YYYY-MM-DD, defaults to today" }
      },
      required: ["name", "meal_type"]
    }
  },
  {
    name: "log_checklist_entry",
    description: "Log a daily dozen serving for the person — e.g. 'I had a serving of berries' or 'I drank 2 glasses of water'.",
    input_schema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Daily dozen category name (e.g. Berries, Beans, Greens, Water, Exercise)" },
        servings: { type: "number", description: "Number of servings completed (default 1)" },
        date: { type: "string", description: "ISO date YYYY-MM-DD, defaults to today" }
      },
      required: ["category"]
    }
  },
  {
    name: "add_event",
    description: "Add a personal calendar event to the person's schedule.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Event title" },
        date: { type: "string", description: "ISO date YYYY-MM-DD" },
        start_time: { type: "string", description: "Start time HH:MM (24h), omit for all-day event" },
        end_time: { type: "string", description: "End time HH:MM (24h), optional" },
        notes: { type: "string", description: "Optional notes" }
      },
      required: ["title", "date"]
    }
  },
  {
    name: "log_workout",
    description: "Log a completed workout session for the person. Match the workout by name from their library. For timed workouts (runs, rides, walks) provide duration in minutes and optionally distance. For reps-based workouts provide sets and reps.",
    input_schema: {
      type: "object",
      properties: {
        workout_name: {
          type: "string",
          description: "Name of the workout from the person's library (partial match is fine)"
        },
        date: {
          type: "string",
          description: "ISO date YYYY-MM-DD, defaults to today"
        },
        duration_minutes: {
          type: "number",
          description: "Total duration in minutes (for timed workouts like runs, rides, walks)"
        },
        distance: {
          type: "number",
          description: "Distance covered (for timed workouts)"
        },
        distance_unit: {
          type: "string",
          enum: ["km", "mi"],
          description: "Unit for distance (default km)"
        },
        notes: {
          type: "string",
          description: "Any notes about the session"
        }
      },
      required: ["workout_name"]
    }
  },
  {
    name: "update_task",
    description: "Rename a task, move it to a different day, or mark it as not done. Match by title (partial match is fine).",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Current task title to find (partial match)" },
        new_title: { type: "string", description: "New title (omit to keep current)" },
        day_id: { type: "string", description: "Move to this day: saturday, sunday, monday, tuesday, wednesday, thursday, friday, or backlog (omit to keep current day)" },
        done: { type: "boolean", description: "Set done status (omit to leave unchanged)" }
      },
      required: ["title"]
    }
  },
  {
    name: "delete_task",
    description: "Permanently delete a task. Match by title (partial match is fine). Only deletes tasks from the current week's plan and backlog — not recurring task rules.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Task title to find and delete (partial match)" }
      },
      required: ["title"]
    }
  },
  {
    name: "update_event",
    description: "Edit a personal calendar event the person added (title, date, time, or notes). Only works on events added through the app — not synced external calendar events.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Current event title to find (partial match)" },
        new_title: { type: "string", description: "New title (omit to keep current)" },
        date: { type: "string", description: "New date YYYY-MM-DD (omit to keep current)" },
        start_time: { type: "string", description: "New start time HH:MM (omit to keep current)" },
        end_time: { type: "string", description: "New end time HH:MM (omit to keep current)" },
        notes: { type: "string", description: "New notes (omit to keep current)" }
      },
      required: ["title"]
    }
  },
  {
    name: "delete_event",
    description: "Delete a personal calendar event the person added. Only works on events added through the app — not synced external calendar events.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Event title to find and delete (partial match)" }
      },
      required: ["title"]
    }
  },
  {
    name: "remove_from_list",
    description: "Remove a movie, TV show, or book from the person's watchlist or reading list.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title to remove (partial match)" },
        list: { type: "string", enum: ["watchlist", "reading"], description: "Which list to remove from" }
      },
      required: ["title", "list"]
    }
  },
  {
    name: "search_recipes",
    description: "Search the person's recipe collection. Use this when asked what they can cook, what recipes they have with a certain ingredient, or what falls under a tag. Returns matching recipe names, tags, servings, and their ingredient lists.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Free-text search across recipe name, tags, and ingredient names. Leave empty to list all recipes."
        },
        tag: {
          type: "string",
          description: "Filter to recipes that have this exact tag (optional)."
        },
        ingredient: {
          type: "string",
          description: "Filter to recipes that contain this ingredient (optional, partial match)."
        },
        limit: {
          type: "number",
          description: "Maximum results to return (default 10, max 30; with names_only, default and max 200)."
        },
        names_only: {
          type: "boolean",
          description: "Return just names, tags and servings — no ingredients. Use this once to browse the whole collection (e.g. for meal planning) instead of many narrow searches; then get_recipe for the few you pick."
        }
      },
      required: []
    }
  },
  {
    name: "get_recipe",
    description: "Get full details for a specific recipe by name: ingredients with amounts and prep, step-by-step instructions, servings, tags, and nutrition estimate if available. Use this when the person asks about a specific recipe he has saved.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Recipe name to look up (partial match is fine)."
        }
      },
      required: ["name"]
    }
  },
  {
    name: "add_travel_idea",
    description: "Save a destination as a travel idea in the person's bucket list.",
    input_schema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "Destination name, e.g. 'Japan' or 'Patagonia, Argentina'" },
        description: { type: "string", description: "Why it's appealing, best time to visit, things to do, etc." }
      },
      required: ["destination"]
    }
  },
  {
    name: "add_trip",
    description: "Create a new trip in the person's travel planner.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Trip name, e.g. 'Japan Spring 2027'" },
        destination: { type: "string", description: "Destination(s), e.g. 'Tokyo, Kyoto, Osaka'" },
        status: { type: "string", enum: ["idea", "planning", "booked"], default: "planning" },
        start_date: { type: "string", description: "Start date as YYYY-MM-DD" },
        end_date: { type: "string", description: "End date as YYYY-MM-DD" },
        party: {
          type: "array",
          items: { type: "string" },
          description: "Who is going, by name (or Friends, Family)"
        }
      },
      required: ["name"]
    }
  },
  {
    name: "add_trip_itinerary_day",
    description: "Add a day to an existing trip's itinerary.",
    input_schema: {
      type: "object",
      properties: {
        trip_name: { type: "string", description: "Name of the trip (partial match)" },
        date: { type: "string", description: "Date as YYYY-MM-DD" },
        location: { type: "string", description: "City or area for that day" },
        activities: {
          type: "array",
          description: "List of activities for the day",
          items: {
            type: "object",
            properties: {
              time: { type: "string", description: "e.g. '9:00 AM'" },
              title: { type: "string", description: "Activity name" },
              type: { type: "string", enum: ["activity", "meal", "accommodation", "transport", "rest"], default: "activity" },
              notes: { type: "string" }
            },
            required: ["title"]
          }
        }
      },
      required: ["trip_name", "date"]
    }
  },
  {
    name: "add_trip_expense",
    description: "Log an expense to a trip's budget tracker.",
    input_schema: {
      type: "object",
      properties: {
        trip_name: { type: "string", description: "Name of the trip (partial match)" },
        description: { type: "string", description: "What was spent on" },
        amount: { type: "number", description: "Amount in trip's currency" },
        category: { type: "string", enum: ["flights", "accommodation", "food", "activities", "transport", "other"] },
        date: { type: "string", description: "Date as YYYY-MM-DD, defaults to today" }
      },
      required: ["trip_name", "description", "amount", "category"]
    }
  },
  {
    name: "generate_packing_list",
    description: "Generate a packing list for a trip and add it to the trip's packing tab.",
    input_schema: {
      type: "object",
      properties: {
        trip_name: { type: "string", description: "Name of the trip (partial match)" },
        items: {
          type: "array",
          description: "Packing items to add",
          items: {
            type: "object",
            properties: {
              item: { type: "string", description: "Item name, e.g. 'Passport'" },
              category: { type: "string", enum: ["documents", "clothing", "electronics", "health", "toiletries", "other"] }
            },
            required: ["item", "category"]
          }
        }
      },
      required: ["trip_name", "items"]
    }
  }
];

// Tools added with the cross-domain assistant (lookups + memory upkeep).
const EXTRA_TOOLS = [
  {
    name: "add_workout",
    description: "Add a new workout or exercise to the person's exercise library (to log a session of an existing one, use log_workout).",
    input_schema: {
      type: "object",
      properties: { title: { type: "string", description: "Workout or exercise name" } },
      required: ["title"]
    }
  },
  {
    name: "add_piano_song",
    description: "Add a song to the person's piano practice list.",
    input_schema: {
      type: "object",
      properties: { title: { type: "string", description: "Song title" } },
      required: ["title"]
    }
  },
  {
    name: "get_calendar_range",
    description: "List the person's calendar events (their own events plus synced calendars) between two dates, inclusive. Use for questions like \"what's on next week?\" or \"am I free Saturday?\".",
    input_schema: {
      type: "object",
      properties: {
        start_date: { type: "string", description: "First day, YYYY-MM-DD" },
        end_date: { type: "string", description: "Last day, YYYY-MM-DD (at most 62 days after start_date)" }
      },
      required: ["start_date", "end_date"]
    }
  },
  {
    name: "list_tasks",
    description: "List the person's tasks: this week's day-by-day tasks and/or the backlog.",
    input_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["this_week", "backlog", "all"], description: "Which tasks (default all)" },
        include_done: { type: "boolean", description: "Include completed tasks (default false)" }
      },
      required: []
    }
  },
  {
    name: "find_contact",
    description: "Look up people in the person's contacts by name, group, email, or phone. Returns phone numbers, emails, birthdays, addresses, groups, and notes.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name, group, email, or phone fragment" }
      },
      required: ["query"]
    }
  },
  {
    name: "ask_household",
    description: "Ask another member of the household a question — e.g. \"Ask Jamie if Wednesday's dinner swap works\". It appears as a card in their Liv chat with quick answers and a notification; their answer comes back to this chat. Household matters only.",
    input_schema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Who to ask: their name as the household knows it." },
        question: { type: "string", description: "The question, written to them." },
        answers: { type: "array", items: { type: "string" }, description: "2–4 quick answers (default Yes / No)." }
      },
      required: ["to", "question"]
    }
  },
  {
    name: "answer_household_question",
    description: "Answer a question someone in the household asked through Liv (a card in this chat; its note gives the question_id).",
    input_schema: {
      type: "object",
      properties: {
        question_id: { type: "string" },
        answer: { type: "string" }
      },
      required: ["question_id", "answer"]
    }
  },
  {
    name: "create_job",
    description: "Set up a standing job: something Liv does on a schedule (days + time, e.g. \"Fridays at noon, build the shop list from next week's meal plan\") or when a subscribed calendar changes (calendar, e.g. \"when Jamie Work changes, check planned dinners\"). Runs on the server while the person may be away; anything needing their OK waits as an Approve card. The person approves the job first.",
    input_schema: {
      type: "object",
      properties: {
        calendar: { type: "string", description: "For a job that runs when a calendar changes: its name." },
        view: { type: "string", enum: ["household", "personal", "business"] },
        title: { type: "string", description: "A short name." },
        instruction: { type: "string", description: "What to do each time, in full." },
        days: { type: "array", items: { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] } },
        time: { type: "string", description: "HH:MM, 24-hour, the person's time zone." }
      },
      required: ["title", "instruction"]
    }
  },
  {
    name: "list_jobs",
    description: "The person's standing jobs with ids, schedules, next runs and how the last run went.",
    input_schema: { type: "object", properties: {} }
  },
  {
    name: "update_job",
    description: "Pause, resume, rename, or change the instruction or schedule of a standing job (id from list_jobs).",
    input_schema: {
      type: "object",
      properties: {
        job_id: { type: "string" }, paused: { type: "boolean" }, title: { type: "string" }, instruction: { type: "string" },
        days: { type: "array", items: { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] } },
        time: { type: "string" }
      },
      required: ["job_id"]
    }
  },
  {
    name: "delete_job",
    description: "Delete a standing job (id from list_jobs).",
    input_schema: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] }
  },
  {
    name: "search",
    description: "Find anything in Liv by name or words in it, across all of the person's views: recipes (incl. ingredients), tasks, calendar events, trips and trip ideas, Watch lists, saved articles, podcasts, the shopping list and contacts. Returns ranked results with kind, view, date and id. Use it first when the person names something without saying where it is.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find (partial words work)" },
        types: { type: "array", items: { type: "string", enum: ["recipe", "task", "event", "trip", "trip_idea", "watch", "article", "podcast", "shop", "contact"] }, description: "Only these kinds (optional)" },
      },
      required: ["query"]
    }
  },
  {
    name: "get_weather",
    description: "Current conditions and the next few days' forecast for the person's active weather location.",
    input_schema: { type: "object", properties: {}, required: [] }
  },
  {
    name: "query_transactions",
    description: "Search and total the person's bank and manual transactions. Use for spending questions (\"how much did I spend on restaurants last month?\", \"when did Netflix last charge me?\"). Spending is returned as positive numbers.",
    input_schema: {
      type: "object",
      properties: {
        start_date: { type: "string", description: "YYYY-MM-DD (default 30 days ago)" },
        end_date: { type: "string", description: "YYYY-MM-DD (default today)" },
        category: { type: "string", description: "Budget category name to filter by (partial match)" },
        merchant: { type: "string", description: "Merchant / description text to filter by (partial match)" },
        kind: { type: "string", enum: ["spending", "income", "all"], description: "Default spending" },
        group_by: { type: "string", enum: ["category", "merchant", "none"], description: "Totals grouping (default category)" },
        limit: { type: "number", description: "Max individual transactions to list (default 15, max 50)" }
      },
      required: []
    }
  },
  {
    name: "search_mail",
    description: "Search the person's Gmail with Gmail search syntax (e.g. \"from:delta.com newer_than:30d\", \"subject:invoice\"). Returns sender, subject, date, snippet, and thread_id for each conversation.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query" },
        max_results: { type: "number", description: "Default 8, max 15" }
      },
      required: ["query"]
    }
  },
  {
    name: "log_improvement",
    description: "Add an entry to Liv's improvement log, which coding assistants read to improve the app and Liv herself. Call it on your own when something clearly went wrong — a tool you needed doesn't exist, a lookup failed or returned the wrong thing, you misread the data, or the person corrected you — and whenever the person asks you to note an idea or problem. Describe the problem and the fix in a sentence or two; never paste private details (amounts, messages, addresses) or the conversation. Don't log the same thing twice in a conversation. Tell the person in a few words that you noted it.",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["bug", "feature", "instructions", "eval"], description: "bug: the app did something wrong · feature: a missing tool or ability · instructions: how Liv should behave (her prompt or tool descriptions) · eval: a test case future models should pass" },
        summary: { type: "string", description: "One line, under 120 characters: what should change." },
        detail: { type: "string", description: "A few sentences: what happened, what should have happened, and anything a developer needs to reproduce it. No private details." },
        source: { type: "string", enum: ["auto", "asked"], description: "auto: you noticed it; asked: the person asked you to note it" }
      },
      required: ["kind", "summary", "source"]
    }
  },
  {
    name: "read_mail_thread",
    description: "Read the text of one email conversation found with search_mail. Does not mark it read.",
    input_schema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "thread_id from search_mail" }
      },
      required: ["thread_id"]
    }
  },
  // Read-only web (AI_ASSISTANT_DESIGN.md decision 19; assistant-web.js, the
  // liv-web Edge Function): searches and reads public pages; never signs in,
  // fills forms or buys.
  {
    name: "web_search",
    description: "Search the public web for things outside Liv: news, current events, schedules (who's hosting SNL tonight, when a game starts), opening hours, prices, facts that change. Returns titles, links, sites, dates and snippets. Put dates and places in the query when they matter (e.g. \"SNL host December 6 2026\", \"Minneapolis farmers market hours\"), and use freshness for recent news. Don't use it for anything already in Liv (use search and the other lookups).",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for, as you'd type it into a search engine" },
        freshness: { type: "string", enum: ["day", "week", "month", "year"], description: "Only results from this recent period (optional)" },
        count: { type: "number", description: "Number of results (default 6, max 10)" }
      },
      required: ["query"]
    }
  },
  {
    name: "read_web_page",
    description: "Read the text of one public web page by its address (from web_search, or one the person gives you). Returns the title, site, published date, the page's text in parts, and its links. Use it to confirm a fact before stating it. It can't sign in, so pages behind a login won't work.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The page's full http(s) address" },
        page: { type: "number", description: "Which part of a long page to read (default 1)" }
      },
      required: ["url"]
    }
  }
];

const TOOL_META = {
  // Reads
  search_recipes: { access: "read" },
  get_recipe: { access: "read" },
  get_calendar_range: { access: "read" },
  list_tasks: { access: "read" },
  find_contact: { access: "read" },
  search: { access: "read" },
  get_weather: { access: "read" },
  recall_memory: { access: "read" },
  query_transactions: { access: "read", gate: "finance" },
  search_mail: { access: "read", gate: "mail" },
  read_mail_thread: { access: "read", gate: "mail" },
  web_search: { access: "read" },
  read_web_page: { access: "read" },
  // Writes to the improvement log (a server table), never to the person's data —
  // nothing to undo, so it's neither "read" nor "write" (AI_ASSISTANT_DESIGN.md).
  log_improvement: { access: "log" },
  // App control (decision 6) — acts on the device, changes no data.
  // Memory (step 4): saved in Liv's memory tables, not app state; "Forget that" is undoable only by saying it again.
  remember: { access: "log" }, forget: { access: "log" },
  // Household questions (#31): cards in someone's Liv chat, not app data — nothing to undo.
  ask_household: { access: "log" }, answer_household_question: { access: "log" },
  // Standing jobs (#28): server rows, not app data; creating and deleting ask first.
  create_job: { access: "log", risk: "destructive" }, list_jobs: { access: "read" },
  update_job: { access: "log" }, delete_job: { access: "log", risk: "destructive" },
  open_page: { access: "control" }, playback: { access: "control" }, set_timer: { access: "control" }, set_alarm: { access: "control" },
  // Home (HOME_DESIGN.md): reading the house, and changing it (home-ui.js asks first for unlock / garage / disarm).
  home_status: { access: "read" }, home_control: { access: "control" },
  // Liv's own browser (step 6): iPhone only, behind Settings › Assistant › "Liv can use the browser".
  browse_open: { access: "read", gate: "browser" }, browse_read: { access: "read", gate: "browser" },
  browse_scroll: { access: "read", gate: "browser" }, browse_back: { access: "read", gate: "browser" },
  browse_done: { access: "read", gate: "browser" },
  browse_click: { access: "control", gate: "browser" }, browse_type: { access: "control", gate: "browser" },
  browse_choose: { access: "control", gate: "browser" },
  // Removals — confirmation-first
  delete_task: { risk: "destructive" },
  delete_event: { risk: "destructive" },
  remove_from_list: { risk: "destructive" },
};

// Decision #34: Liv changes the person's own settings (assistant-settings-tool.js).
const SETTINGS_TOOLS = [CHANGE_SETTING_TOOL];
// Decision 6: Liv controls the app — pages, playback, timers, alarms (assistant-device-tools.js).
const APP_CONTROL_TOOLS = DEVICE_TOOLS;

export const ASSISTANT_TOOLS = Object.freeze([...BASE_TOOLS, ...EXTRA_TOOLS, ...SETTINGS_TOOLS, ...APP_CONTROL_TOOLS, ...MEMORY_TOOLS].map((t) => Object.freeze({
  access: "write",
  risk: "normal",
  gate: null,
  ...t,
  ...(TOOL_META[t.name] || {})
})));

const BY_NAME = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]));

export function assistantTool(name) {
  return BY_NAME.get(name) || null;
}

// Normalise the opt-in flags. Mail and finance are OFF unless explicitly true.
// browser = Liv's own browser (step 6): only on an iPhone app that has it and with
// the person's switch on — the app and the gateway both pass it explicitly.
export function assistantAccess({ mail = false, finance = false, browser = false } = {}) {
  return { mail: mail === true, finance: finance === true, browser: browser === true };
}

// The tool specs to send to the API for this request: gated tools only when the
// matching access flag is on; metadata stripped; stable order (prompt caching).
export function toolSpecsForRequest(access = {}) {
  const a = assistantAccess(access);
  return ASSISTANT_TOOLS
    .filter((t) => !t.gate || a[t.gate])
    .map(({ name, description, input_schema }) => ({ name, description, input_schema }));
}

export function isLogTool(name) {
  return assistantTool(name)?.access === "log";
}

export function isReadTool(name) {
  return assistantTool(name)?.access === "read";
}

export function requiresConfirmation(name) {
  return assistantTool(name)?.risk === "destructive";
}

// Whether a call may run under the current access flags (defence in depth: the
// client refuses a gated call even if a stale spec list offered it).
export function toolAllowed(name, access = {}) {
  const t = assistantTool(name);
  if (!t) return false;
  return !t.gate || assistantAccess(access)[t.gate];
}
