// assistant-app-guide.js — Liv's built-in guide to her own app (AI_ASSISTANT_DESIGN.md
// decision #34: "a built-in guide to Liv's pages and features, updated with each
// release"). Served by liv-mcp's `app_guide` tool so Liv can answer "how do I…"
// questions; `change_setting` (a device tool) makes the change itself.
//
// Keep it current: a PR that moves a page, a setting or a button updates its line
// here in the same PR (the assistant agent checks). Plain facts only — where things
// are and what they do — written so Liv can repeat them to anyone in the family.

export const GUIDE = Object.freeze([
  { id: "views", keys: ["view", "views", "personal", "household", "business", "swipe", "band"],
    text: "Liv has three views: Personal (just you), Household (shared with your household) and Business. Only the app owner has all three; everyone else has Household. Swipe anywhere on the landing page to switch views. Personal shows Calendar, News, Finance, Document, Watch, Listen, Photos, Mail, Exercise and Leisure; Household shows Calendar, Meal Plan, Finance, Shop, Watch, Listen and Explore; Business shows Calendar and Document. Overview (the day's write-up) is the first entry in Personal's menu." },
  { id: "menus", keys: ["menu", "landing", "page menu", "navigate", "open"],
    text: "The landing page lists the current view's pages. On any page, tap the page title for the page menu; it marks the page you're on, and swiping its view band changes which view's pages it lists." },
  { id: "liv-pages", keys: ["suggested", "sparkle", "changed", "strip", "prep this friday", "undo"],
    text: "Liv on the pages: an open recipe, trip, charge, email, article or Watch title shows one or two things to ask her (a tap opens the chat and sends it). When she or Duet changed something on a page in the last three days, a strip at the top says so: tap it for the list with Undo, ✕ to hide it. Finance and Mail suggestions need their assistant switches on." },
  { id: "liv-memory", keys: ["memory", "remember", "forget", "import", "claude", "past chats", "loose ends", "history"],
    text: "Settings › Assistant › Memory: everything Liv remembers, folded by topic once there's a lot, with Edit and Delete. Bring in memories opens a file (from Claude, or plain notes) and shows every item before saving. Liv also keeps past chats, encrypted, and looks back at them when asked (Delete kept chats clears them). \"Use my memory when Liv is closed\" lets the nightly check-in and standing jobs use it; off by default, each person's own choice. Tell her about something you mean to do and she keeps it as a loose end." },
  { id: "liv-button", keys: ["liv button", "chat", "talk", "voice", "hold", "needs you", "count", "badge", "liv line"],
    text: "The Liv button sits in one top corner: tap it to chat with Liv, hold it to talk (she answers aloud when you talked). The opposite corner is the tools button. A number on the Liv button counts what needs you (household questions, approvals, Duet's cards, an unanswered check-in); they're pinned at the top of the chat under \"Needs you\" until handled. The landing page shows one line under the view's name when something needs you or is coming up (an event within two hours, a thaw task, dinner); tap it to open the chat." },
  { id: "tools", keys: ["tools", "nine dots", "scan", "camera", "calculator", "clock", "alarm", "timer", "stopwatch", "wallet", "shazam", "song"],
    text: "The tools button opens a grid of tools, three to a row: Scan (opens the scanner at once, then asks where the scan goes), Camera, Shazam (starts listening at once; History lists songs found), Calculator, Clock (alarms, timers, stopwatch, world clocks) and Wallet (cards, barcodes, tickets; IDs live in the Safe). Profile and Settings are tiles there too; on a page with its own settings, Settings shows that page's settings first." },
  { id: "settings", keys: ["settings", "preferences"],
    text: "Settings is in the tools button. Each settings window keeps its title, back arrow and ✕ at the top; ✕ closes. Descriptions sit behind the small (i) buttons." },
  { id: "display", keys: ["display", "theme", "dark", "light", "mode", "colour", "color", "holiday", "christmas", "halloween", "layout", "top-down", "bottom-up", "logo", "icon"],
    text: "Settings › Display: Light, Dark or Auto; the theme (Classic, Household, holiday themes, Urban Greens, team themes); per-view looks and names; your own logo; the seasonal app icon; and Layout — Top-down (header at the top, dock at the bottom) or Bottom-up (header along the bottom, dock at the top). Mode, theme and layout are each person's own. Liv can change mode, theme, layout and her tone for you." },
  { id: "assistant", keys: ["assistant", "liv settings", "tone", "budget", "model", "finance access", "mail access", "health access", "improvement log"],
    text: "Settings › Assistant: Liv's tone (each person's own: warm and chatty, warm but concise, warm with light Irish wording, dry and concise); for the owner, the model choice, each person's share of the $15 monthly AI budget and the model versions. Switches there let Liv read Finance and Exercise health data (off by default); email access is in Mail › gear › Automation." },
  { id: "checkin", keys: ["check-in", "checkin", "nightly", "how did dinner go", "prep day", "thaw", "cook feedback", "make again"],
    text: "Liv's nightly check-in is a standing job (Settings › Assistant › Jobs: change its time or days, pause it). Each evening (8:30 pm by default) it asks in your Liv chat how dinner went (Make again / It was fine / Not again, and what you'd change — saved on the recipe's cooking notes, each person separately), brings up task patterns from past weeks (something left undone three weeks running, a chore that keeps landing on another day, an old backlog) with a suggested change, asks what Liv could do better, and flags tomorrow. Tuesdays plan next week's meals and the prep-and-freeze list, Thursdays bring thaw reminders and Friday's prep checklist. Nights with nothing to ask send nothing." },
  { id: "calendar", keys: ["calendar", "event", "events", "month", "week", "agenda", "reminder", "google", "amion", "work calendar"],
    text: "Calendar is in every view. Month view on the phone shows dots per day with the chosen day's events; swipe to change month. Tasks live inside the Calendar. Calendars can be combined from several outside links (e.g. Jamie Work from AMiON) under their Sources list. Reminders come from Liv, only to the person who asked for one." },
  { id: "meal-plan", keys: ["meal plan", "meals", "dinner", "lunch", "breakfast", "recipe", "recipes", "cook"],
    text: "Meal Plan is in Household. The week runs Saturday to Friday, with breakfast, lunch and dinner every day (shopping is Friday afternoon, for the week ahead). Events from calendars ticked “Show on Meal Plan” appear on the meals they cover. Recipes live in the recipe box; a recently deleted recipe stays 30 days." },
  { id: "shop", keys: ["shop", "shopping", "grocery", "groceries", "list", "checklist", "pantry", "inventory", "receipt", "shipt"],
    text: "Shop is in Household: Checklist · Shop · Inventory. The shopping list builds from the meal plan plus items you add. Receipts are scanned with Scan (it asks Household, Personal or Business). Liv adds to the shopping list only after you OK it." },
  { id: "finance", keys: ["finance", "money", "transactions", "budget", "accounts", "receipts", "bank", "simplefin", "taxes", "return", "refund"],
    text: "Finance is in Personal and Household: Transactions · Budget · Accounts. Charges needing review are underlined in red. Receipts match to bank transactions; categories are set item by item. Bank links (SimpleFIN), alerts and personal accounts are in Finance's settings. The Taxes button is on Transactions." },
  { id: "news", keys: ["news", "article", "articles", "saved", "scores", "sports", "paper"],
    text: "News opens on the Front page; swipe the section header to change section (it cycles), or tap it for the list. Scores is its own section. Saved articles are in the sidebar (☰). Newspaper sign-ins are in News › Sync Settings." },
  { id: "listen", keys: ["listen", "podcast", "podcasts", "music", "radio", "audiobook", "books", "queue", "up next", "siri"],
    text: "Listen holds Music, Podcasts, Radio and Books with one search bar at the top that picks the best result from all of them. The mini-player in the dock opens Now Playing; the queue is your own in every view. On an iPhone with iOS 27, Siri can play from Liv: “play The Daily in Liv”, or just “play Liv” to resume. Siri can also add events, reminders (Tasks) and groceries (“Add to my Liv shopping list”); they sync right away, or when Liv next opens if the phone was offline." },
  { id: "watch", keys: ["watch", "movie", "movies", "tv", "show", "shows", "watchlist", "streaming"],
    text: "Watch keeps a shared Household list and your own Personal list; list tabs are in its ☰ menu. Tapping a title can open it in its streaming app." },
  { id: "document", keys: ["document", "documents", "safe", "word", "spreadsheet", "slides", "passwords", "file", "files"],
    text: "Document holds everyday papers (Household, Personal, Business) and the Safe, end-to-end encrypted behind Face ID. The word processor, spreadsheet and slides open there. Passwords live in the Safe's sidebar. Liv never reads the Safe." },
  { id: "photos", keys: ["photos", "photo", "pictures", "screenshots", "album"],
    text: "Photos (Personal for now) gathers your iCloud and Google photos: All, Favourites, Recently deleted. Deleting in Liv deletes everywhere. Editing uses Markup." },
  { id: "mail", keys: ["mail", "email", "inbox", "contacts", "message", "messages"],
    text: "Mail is in Personal; Contacts opens inside it from the folder list. Mail's AI features each have a switch in Mail › gear › Automation." },
  { id: "explore", keys: ["explore", "trip", "trips", "travel", "vacation"],
    text: "Explore is in Household: shared trips in Local, Regional, National and Global rows, sorted by distance from home; each row ends in a + to add one." },
  { id: "exercise", keys: ["exercise", "workout", "workouts", "apple watch", "health", "rings"],
    text: "Exercise (Personal) shows workout cards by kind — Strength, Cardio, Games. Apple Watch workouts that match nothing wait in “From Apple Watch” to be filed." },
  { id: "leisure", keys: ["leisure", "dutch", "language", "sailing", "piano"],
    text: "Leisure (Personal) holds hobbies: Dutch practice (flashcards, matching, listening, speaking — built from your Rosetta Stone words), the sailing log and piano." },
  { id: "undo", keys: ["undo", "activity", "what did you do", "changes"],
    text: "Every change Liv makes shows an Undo under it in the chat. She asks before deleting anything or changing shared Household things (shopping list, meal plan, shared calendar, trips); the person's task changes don't ask, except deleting. A task she added or changed in the last three days shows a small sparkle: tap it to see what she did, with Undo." },
]);

const norm = (s) => String(s || "").toLowerCase();

// The guide sections for a question or topic; the overview when nothing matches.
export function guideFor(topic = "", { limit = 3 } = {}) {
  const q = norm(topic).trim();
  if (!q) return ["Liv's guide covers: " + GUIDE.map((g) => g.id).join(", ") + ". Ask about one.", GUIDE[0].text].join("\n\n");
  const scored = GUIDE.map((g) => {
    let score = g.id === q ? 10 : 0;
    for (const k of g.keys) if (q.includes(k)) score += k.includes(" ") ? 3 : 2;
    return { g, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  if (!scored.length) return `Nothing in Liv's guide about "${topic}". Topics: ${GUIDE.map((g) => g.id).join(", ")}.`;
  return scored.map((x) => x.g.text).join("\n\n");
}
