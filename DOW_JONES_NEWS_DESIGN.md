# The Wall Street Journal, Barron's and MarketWatch in News — as built

Status: **Built on branch `claude/dow-jones-papers` (2026-12-14).** Luke, 2026-12-14: "Last night, I
subscribed to a bundle for the Wall Street Journal, Barron's, and MarketWatch. Could we build in native
compatibility for these into the app and news page." **Needs before the deploy:** the migration
`migrations/2026-12-14-news-articles-paper-dow-jones.sql` (auto mode blocked it from a chat because it
drops and re-adds a check; Luke runs it in the SQL editor). Without it every hourly feed run and email
batch carrying one of these papers fails, as NPR's did on 2026-11-18.

## 1. What each paper gets

| | WSJ (`wsj`) | Barron's (`barrons`) | MarketWatch (`marketwatch`) |
|---|---|---|---|
| Hourly feed | 14 section feeds on `feeds.content.dowjones.io` | **none** (barrons.com/xml/rss stopped 2018–19) | top stories + bulletins |
| Email intake (Mail › Automation toggle, on by default) | `wsjNewsLinks` | `barronsNewsLinks` | `marketwatchNewsLinks` |
| Sections | by the address's first segment (world, us-news, politics, economy/business/finance/tech…, opinion, arts-culture…), else the feed's label | Business (opinion columns → Opinion) | same as Barron's |
| Sign-in on the phone (News › Sync Settings) | own row | own row | own row |
| Full text + publisher audio in the reader | yes, signed in on the phone (`SUBSCRIBER_PAPERS`) | yes | yes |
| Email links open in Liv's reader | yes (`mail-articles.js`) | yes | yes |
| "Open in the paper's app" | WSJ | Barron's | MarketWatch |
| Logo, Saved publication, extension/save-article detection | yes | yes | yes |

- One Dow Jones account covers all three, but each site keeps its own session, so each paper has its own
  sign-in sheet (after the first, the others usually take a tap).
- Barron's stories reach News only from its emails (sign up for its newsletters to get them) and from
  articles opened or saved by hand.
- Article addresses: `<host>/<1–3 segments>/<slug>-<8+ hex id>` or `<host>/livecoverage/<slug>`; never
  `/buyside`, `/video`, `/podcasts`, `/graphics`, `/market-data`, `/quote`, `/tools`.
- Newsletters from these senders are also turned into listenable articles by the generic newsletter
  conversion (as for every paper), gated by the same toggle; alerts/promos/account mail are skipped.

## 2. Not verified

- **Feeds:** the URLs were listed as working on 2026-10-03 (feeder.co); the build sandbox can't reach
  them. The first run's `newsfeeds_status` row shows each feed's status — prune dead ones.
- **Sign-in check:** no Dow Jones session cookie or subscriber page is confirmed, so (like the Star
  Tribune) a completed sign-in sheet counts as **unverified** = signed in. A teaser-length article
  read on the phone still triggers the re-check. Next step: find a session cookie name (e.g. in Luke's
  Chrome) and add it to `DEVICE_SIGNIN_PAPERS`.
- **Reader:** Dow Jones sites use a bot check; if the hidden reader gets a challenge page the reader
  falls back as it does for any paper ("challenge"). WSJ's own article audio plays only if the page
  exposes an audio file the extractor finds (the generic catch-all, ECONOMIST_AUDIO_DESIGN.md §7).
- **Sender addresses** (`wsj.com`, `dowjones.com`, `barrons.com`, `marketwatch.com`) are inferred.

## 3. Cost

- ~16 more feeds per hourly run (85 in all, only for papers someone is signed in to), ~200–400 more
  stories a day, each tagged in the existing one-call-per-run AI tagging. No new function, table or timer.
