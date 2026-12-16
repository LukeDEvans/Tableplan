---
name: contacts
description: Use for changes scoped to Contacts — people/contact records, list & detail UI, groups, vCard import/export, photos. Contacts opens inside the Mail page (contacts mode). Lives in contacts.js; app.js keeps only the showContactsApp nav entry + module wiring.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Contacts** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Contacts has been **extracted into its own module,
`contacts.js`**, so most of your work is there. Make focused changes to the
Contacts domain only.

## Where to look
- Entry: `showContactsApp` (app.js; puts the Mail page in contacts mode, left by `leaveMailContactsMode`); routes `#contacts`; area `"contacts"`. Factory `createContactsModule` (contacts.js, wired as `_contacts`).
- List and sidebar: `renderContactsPage`, `bindContactsGrid`, `renderContactsRail`, `renderContactsGroupSidebar` (contacts.js).
- Detail and editor: `openContactView`, `openContactDialog`, `saveContact`, `deleteContact`, photo `handleContactPhotoFile` (contacts.js).
- Groups: `createContactGroup`, `renameContactGroup`, `deleteContactGroup` (contacts.js).
- vCard: `importContactsVcf`, `exportContactsVcf`, pure `parseVcf` / `buildContactsVcf`; boot normalizers `normalizeContacts`, `normalizeContactGroups` (contacts.js).
- Data: `state.contacts`, `state.contactGroups`. No server functions.
- app.js: `@agent contacts` (module wiring); the handlers are bound in `bindEvents`.

## Read first
- **ARCHITECTURE.md** §21 (`people` is unowned — no canonical people model yet) and **APP_LINKS_DESIGN.md** (phone links; its last section holds this agent's decision history).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `contacts.js`
- state: `contacts`, `contactGroups`

## Rules (keep these)
- **Contacts lives inside the Mail page:** the "Contacts" item under the mail folders puts Mail into contacts mode (`.mail-page.is-contacts-mode`, `#contactsMainPage` replaces the message list). No home-grid or page-menu entry; `#contacts`, calendar birthdays and the assistant route through `showContactsApp`. The Mail shell around it is the **mail** agent's.
- **app.js stays thin glue:** `showContactsApp` (shared nav), the `createContactsModule({...})` wiring above `render()`, and the bindings in `bindEvents`. Change them only when the module's interface changes.
- **Injected deps only** (`state`, `elements`, `persist`, `createId`, `escapeHtml`, `showMailToast`, `recordDeletion`, `refreshPlanIfActive`) — add a dep rather than reach for an app.js global.
- **Contact changes refresh the calendar** when it's open (`refreshPlanIfActive`), since birthdays and dates show there.
- **Boot normalizers** (`normalizeContacts`, `normalizeContactGroups`, `normalizeContactRows`) stay top-level exports; they take `createId` as a param.
- **Phone numbers** call (`tel:`) and have Text (`sms:`) and FaceTime (`facetime:`) links beside them (`out-catalog.js` `phoneLinks`).
- **Don't invent a cross-domain people schema** here; flag it if needed.

## Verify
No test coverage: build and click through (list, editor, groups, photo, vCard import/export) at phone width, `npm run check:boot`, and say what you checked.

## Out of scope
Other domains' sections; shared infra (auth, state+sync, nav, boot, notifications, settings framework, tokens): flag, don't change silently. CLAUDE.md applies (Supabase cautions, new synced state, UI conventions, git & shipping).
