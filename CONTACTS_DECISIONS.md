# Contacts decisions

This holds the history moved from the contacts agent (`.claude/agents/contacts.md`); Contacts has no design doc of its own.

## Decision history (moved from .claude/agents/contacts.md 2026-12-15)

**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md):** each phone number has **Text** (`sms:`) and **FaceTime** (`facetime:`) links beside it; the number itself still calls (`tel:`). Plain links: iOS hands them to Messages / FaceTime (`out-catalog.js` `phoneLinks`).

### Your scope (edit these)
- **Module:** `contacts.js` — this is where nearly all Contacts logic lives:
  rendering (`renderContactsPage`, cards, group sidebar, A–Z rail), the editor
  (`openContactDialog`/`saveContact`), groups, photo handling, and vCard
  import/export. It's a dependency-injected module: `createContactsModule(deps)`
  returns the public functions; the pure normalizers (`normalizeContacts`,
  `normalizeContactGroups`, `normalizeContactRows`) are exported separately (they
  run at boot from `defaultState`, and take `createId` as a param).
- **`app.js` (minimal, shared-glue only):** `showContactsApp` (the nav/router entry
  — mutates `activeAppArea`, mirrors every other `show*App`; treat as shared nav),
  the `createContactsModule({...})` instantiation + destructure (above `render()`),
  and the contacts event-handler bindings inside `bindEvents()`. Change these only
  when the module's public interface changes, and keep them thin.
- **Data:** `state.contacts`, `state.contactGroups` (JSONB state). **No canonical
  `people` model yet** (ARCHITECTURE §21 lists `people` as unowned, modeled ad hoc)
  — don't invent a cross-domain people schema here; flag it if needed.
- **Where it lives:** Contacts is inside the **Mail page** — a "Contacts" item under the mail
  folders puts Mail into contacts mode (`.mail-page.is-contacts-mode`, `#contactsMainPage`
  replaces the message list). No home-grid or page-menu entry; `#contacts`, calendar
  birthdays and the assistant still route through `showContactsApp`. Changes to the Mail
  shell around it are the **mail** agent's.
### Module contract & shared touchpoints (preserve)
- `contacts.js` receives its shell dependencies **injected**: `state`, `elements`,
  `persist`, `createId`, `escapeHtml`, `showMailToast`, `recordDeletion`, and
  `refreshPlanIfActive`. Don't reach for app.js globals directly from the module —
  add a dep to the injected object (and its call site in app.js) instead.
- **Cross-domain touchpoint:** contact birthdays / important dates appear on the
  **calendar**, so contact mutations call `refreshPlanIfActive()` (app.js supplies
  `() => { if (activeAppArea === "plan") renderPlanPage(); }`). Preserve this — a
  contact change must still refresh the Plan view when it's open.
- **Known dead code (leave as-is unless asked):** `contactDragRow` and
  `contactDragAfter` in `contacts.js` are unused legacy (drag now uses
  `makeSortable`). **No test coverage** exists for Contacts — verify changes by
  hand (build + click-through), and say so.

### Out of scope — flag, don't touch silently
Changes to **shared infrastructure** — auth, state+sync (`STATE_SECTIONS`,
`mergeStates`, tombstones), global nav / `activeAppArea` routing, the shared
boot/render scaffolding, notifications, the settings framework, or `styles.css`
tokens — must be **flagged with rationale, not made silently.** Don't edit other
domains' sections.
