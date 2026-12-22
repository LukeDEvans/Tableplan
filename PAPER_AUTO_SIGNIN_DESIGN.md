# Paper sign-in by email and password, kept signed in — as built

Status: **Built on branch `claude/paper-auto-signin` (2026-12-15).** iPhone only; ships in the
TestFlight build. No migration, no server change.

The owner, 2026-12-15: "Currently in the news settings, to sign in to a publication, I am not able to sign in
using Apple or Google. Could we have it so the app asks directly for my email address and password and it
handles sign in for me? Once it has it, saves it to my passwords manager, then automatically keeps me
signed in."

## 1. Why Google and Apple fail

The sign-in sheet is a `WKWebView` on the browser's shared cookie store. Google refuses OAuth in embedded
web views (`disallowed_useragent`) and Apple's web sign-in is unreliable there. `ASWebAuthenticationSession`
would put the cookies in Safari's store, not Liv's, so News would never see the session. Email and password
avoid both. A paper account made with "Sign in with Google/Apple" has no password: set one once with the
paper's "Forgot password".

## 2. Decisions (owner, 2026-12-15)

1. **Silent re-sign-in** from a copy in the phone's Keychain: this device only, readable after first
   unlock, never synced, **no Face ID**, used only to sign back in. Saving warns when the same password is
   used on other sites.
2. **A site that needs a person** (code, check) during a sign-in the owner started: the page slides up at once,
   filled in. A background re-sign-in can't show a page: the paper gets a red ! in Sync Settings, and News's
   own "sign-in expired" banner covers the rest.
3. **Saved to Personal** Passwords.

## 3. What the owner sees

- News › Sync Settings › a paper › **Sign in** opens a form under the paper: Email, Password, **Fill from
  Passwords** (Face ID, then signs in), **Sign in**, and "Use the paper's own page instead" (the old sheet).
  The reader's "Sign in to …" button opens the same form.
- Success: "Signed in to The Wall Street Journal. Barron's and MarketWatch too. Saved to Passwords." A reused
  password leaves a note in Sync Settings.
- Failure: a line in the form ("The paper says that email or password isn't right", …).
- Later: a lapsed paper is signed back in by itself; if that fails, its row reads "! Needs a code from you"
  (etc.) in red, with Sign in.
- **Sign out** stops silent re-sign-in for that paper; once every paper of a login is signed out, the
  Keychain copy is deleted. Signing in again turns it back on.

## 4. How it works

- **`news-auto-signin.js`**: login groups (NYT; Economist; Star Tribune; Dow Jones = WSJ + Barron's +
  MarketWatch), per-paper start address / allowed hosts / session cookies, the in-page step script
  (`pageStep` + `decideSignInStep`), and `createPaperAutoSignIn` (form sign-in, Fill from Passwords,
  `resignLapsed`, `onTeaser`, `signedOut`, `issue`).
- **`ArticleReaderPlugin.swift`**: `autoSignIn`, `hasPaperLogin`, `storePaperLogin`, `forgetPaperLogin`;
  `PaperSignInJob` (hidden 390×844 web view on the reader's store, Safari user agent); `PaperLoginKeychain`
  (service `com.mrlukedevans.live.paper-logins`, account `<liv account>:<group>`); the sign-in sheet can
  adopt the hidden page (`ArticleLoginViewController(adopting:)`).
- **Each step** runs the script with `callAsyncJavaScript`, the login passed as **arguments** (never pasted
  into script text), in WebKit's **`.defaultClient` world** (the page's scripts can't intercept the
  function), **main frame only**. It types only on the paper's own hosts, and an email box only on a
  sign-in page (never a newsletter sign-up). Values are set through the native value setter plus input /
  change events, so React-style forms see them. Order: tap the page's "Log in" link → email → password →
  wait. A code box, a bot-check frame, another site, or a form that won't move hands over to a person. An
  error message after the password = wrong login.
- **Done** = a known session cookie (NYT `NYT-S`, Economist `blaize_session`), else off the sign-in pages
  with no "Sign in" link left. The web app then confirms with the phone's own check
  (`news-device-signin.js`) before keeping anything.
- **Silent re-sign-in** runs (a) after each phone check, for papers found signed out, and (b) when an article
  comes back cut off (the only signal for Star Tribune and Dow Jones). At most **once a day per paper**,
  one at a time, never after Sign out; the password is read from the Keychain on the native side and never
  enters the web view.
- **Passwords**: `documents/ui.js` `saveSiteLogin` opens the Safe (Face ID) for this alone; the same site +
  username updates the one login (`planSiteLoginSave`), and the login carries all of its group's sites.
  People without a Personal Safe (Household only) keep the phone copy but nothing is saved to Passwords.

## 5. Checks

- `test/news-auto-signin.test.js` (25): configs cover every paper, no secrets in config or script text,
  step decisions, the once-a-day limit, form flow (Keychain copy, Passwords, the rest of Dow Jones), wrong
  password and failed check keep nothing, issue recording, Sign out and forgetting, plugin contract.
- `test/documents-passwords.test.js` `planSiteLoginSave` (4).
- `npm run qa:paper-signin` (`--dist` for the minified build): the step script in real Chrome against
  stand-in pages at the papers' addresses — two-step React-style form (cookie set only if the page saw the
  typed values), wrong password, code, bot check, Log in link, a newsletter box left alone, another site.

**Not verified:** the Swift (no compiler in the cloud sandbox: the TestFlight build is the first compile),
and every real paper's sign-in page. The NYT and Economist start pages are their known sign-in addresses;
Star Tribune and the Dow Jones papers start at the home page and tap its "Sign in" link. A redesign that
breaks a paper shows as the red ! and falls back to the page, filled in.
