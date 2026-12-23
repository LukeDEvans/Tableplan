# Home: controlling the house from Liv (Home Assistant)

Status: **Step 1 built 2026-12-09** (branch `claude/home-assistant`). Running on the demo
home until the Home Assistant Green arrives. Decisions are in §1.

Goal: Liv and the people using it can see and control the house (lights, switches, fans,
blinds, garage, locks, thermostat, TV, scenes, alarm) from one place in the tools button.
Liv the assistant can do the same by voice or text.

---

## 1. Decisions (owner, 2026-12-09)

1. **Home Assistant is the hub.** Devices pair to Home Assistant (Matter/Thread, Zigbee,
   Wi-Fi integrations), and Liv only talks to Home Assistant, never to a device or brand
   directly.
2. **It runs on its own small box** (a Home Assistant Green, ~$199), not on the coming
   home server. The house keeps working while the server reboots or is being changed.
   Later, heavy jobs (camera recording, local voice, Liv's own models) go on the server and
   Home Assistant calls out to them.
3. **The control center lives in the tools button.** A **Home** tile, placed first, opens
   the Home sheet.
4. **Building starts before the box arrives**, on a demo home.

Choices made in building (Claude, 2026-12-09; easy to change):

- Home is the **first** tile, since it's likely the one used most.
- The **radio** (Connect ZBT-2 for Zigbee *or* Thread) waits until the first devices are
  chosen. Matter-over-Wi-Fi devices need no radio.
- Each person makes **their own** Home Assistant token, so Home Assistant's log shows who
  did what.

---

## 2. How it fits together

```
 iPhone / laptop ──WebSocket──▶ Home Assistant (Green) ──▶ lights, locks, thermostat…
      Liv                          at home
   (Home sheet,              ▲
    Liv's tools)             └── away from home: the tunnel's https address (Tailscale)
```

- **Straight from the device.** The app opens Home Assistant's WebSocket API itself.
  Nothing goes through Netlify or Supabase, so there's no egress, no deploy and no
  server secret. (This is a deliberate exception to ARCHITECTURE §7's "external calls go
  through a Netlify Function": the box is on the owner's own network, often unreachable from
  Netlify, and the token is each person's own.)
- **Open only while needed.** The connection opens when the Home sheet opens or a Liv
  home tool runs, and closes afterwards. The sheet and a tool share one connection when
  both are open. A dropped connection retries after 2 s, 5 s and 15 s, then shows "Try
  again" (`RECONNECT_DELAYS_MS`).
- **Live.** The sheet subscribes to `state_changed`, so a light switched by hand updates
  on screen. A tap shows the device as busy until Home Assistant reports the new state.
- **Address and token** are kept per Liv account on the device only, in the encrypted
  `liv-home` IndexedDB store (on the iPhone, under messaging's Keychain wrap key). They
  are never in synced state. The connection screen tests them before saving, so a typo
  never replaces a working connection.

### Remote access (when the box arrives)

The recommended setup is **Tailscale on the Green** with Tailscale's HTTPS name
(`https://homeassistant.<tailnet>.ts.net`), and Tailscale on each phone. One https address
then works at home and away. Plain `homeassistant.local:8123` / `192.168.x.x:8123` works at
home: Info.plist now allows local-network connections (`NSAllowsLocalNetworking`) and asks
for Local Network permission (`NSLocalNetworkUsageDescription`). Nabu Casa's paid remote URL
would also work but isn't needed.

---

## 3. The Home sheet (`home-ui.js`)

- **Room tabs** along the top: "All" first, then Home Assistant's areas in its own order.
  The last tab used is remembered on the device.
- Each room shows its **readings and sensors as chips** (temperature, humidity, door,
  motion, leak; a leak or smoke alarm is shown in red), then its **devices as tiles three
  to a row** (for thumb reach, like the tools grid).
- **Tap a tile** for its main action: on/off, lock/unlock, open/close, run a scene,
  play/pause, arm/disarm. **Press and hold** (or right-click) a dimmable light, a
  thermostat or a blind for its controls: brightness slider, temperature −/+ and mode,
  position slider. A dot in the tile's corner shows it has controls.
- **Unlocking, opening a garage door or gate, and disarming the alarm always ask first**,
  with an in-sheet Cancel / Unlock card. The same rule applies to Liv (§4).
- A device's room is its entity's area, else its device's area, else **Other**. Hidden,
  disabled and config/diagnostic entities are left out. A tile's name drops the room's name
  from the front ("Kitchen Pendants" → "Pendants").
- **The gear** opens the connection screen (address, token, an (i) explaining how to make a
  token, Disconnect).
- **Demo home**: until a connection is saved, the sheet shows made-up devices with a banner
  ("Demo home — these devices are made up. Connect Home Assistant").

Supported in step 1: `light`, `switch`, `input_boolean`, `fan`, `cover` (garage/gate/door
classes as "garage"), `lock`, `climate`, `media_player` (on/off, play/pause), `scene`,
`script`, `alarm_control_panel`; sensors: temperature and humidity `sensor`s, and door /
window / garage / motion / occupancy / moisture / smoke / CO `binary_sensor`s.

---

## 4. Liv

- **`home_status`** (read): what's on, open or locked, and temperatures, for the whole house
  or narrowed by room, device or kind.
- **`home_control`**: `turn_on`, `turn_off`, `toggle`, `set_brightness` (0–100),
  `set_temperature`, `open`, `close`, `stop`, `lock`, `unlock`, `activate` (scene/script),
  `arm`, `disarm`. Targets are a device name, or a room and/or kind ("kitchen" + "lights"),
  capped at 12 devices per call. Unlock / garage-open / disarm show Liv's confirm card first.
  A name that matches devices in several rooms ("the lamp") makes Liv ask which one.
- Both are **device tools**: they run in the app, because only the device can reach the box.
  In demo mode the result says "(demo home …)", so Liv tells you.
- **Quick commands** (instant, free, offline-capable): "turn off the kitchen lights", "turn
  the lamp on", "lock the front door", "dim the living room lamp to 30%", "set the
  thermostat to 68". They run straight away **only if they name something in the house**;
  otherwise (for example "turn on dark mode") the message goes to Liv as usual.

---

## 5. Files

- `home-assistant.js`: pure model (`buildHome`, `serviceFor`, `needsConfirm`, `findTiles`,
  `describeHome`), the WebSocket client (`createHaConnection`), and the demo
  (`demoHomeData`, `applyService`, `createDemoConnection`).
- `home-ui.js`: the shared session, the sheet (`openHome`), and Liv's tools (`runHomeTool`,
  `homeCommandMatches`).
- app.js: the Home tile action, `homeStore` / `homeDeps` (the encrypted config), the
  `home_status` / `home_control` cases, and the quick-command check.
- `assistant-device-tools.js` (tool specs, quick commands) and `assistant-tools.js` (access).
  The gateway bundle was rebuilt.
- Tests: `test/utilities-home.test.js` runs the model, a stand-in Home Assistant that
  speaks the real protocol (auth, registries, events, call_service, refused token,
  unreachable, bounded reconnect), the demo, the tools and the quick commands.
  `scripts/qa-home.mjs` (`npm run qa:home`) runs the sheet in a browser at 390 px against
  the demo and a real local WebSocket server.

---

## 6. When the Green arrives (owner)

1. Plug the Green into the router by Ethernet and power. Open `homeassistant.local:8123`
   and create the owner account. Name the areas the way you'd say them ("Living room",
   "Kitchen"…).
2. Add the first devices (Wi-Fi/Matter ones need no radio). Put each in its area.
3. Profile › Security › **Long-lived access tokens** › Create token.
4. In Liv: tools › **Home** › gear › address `homeassistant.local:8123` + the token ›
   Connect.
5. For away-from-home: install the **Tailscale** add-on on the Green, turn on HTTPS, and
   change Liv's address to the `https://…ts.net` name.
6. The partner makes her own Home Assistant user and token and connects the same way.

---

## 7. Next steps (not built)

- **Duet controlling the house** through Home Assistant's own MCP server integration
  (Settings › Devices & services › Model Context Protocol Server), once the owner wants it.
- **Cameras** (snapshots and live view; recording on the home server).
- **Favourites** on top of the "All" tab, and a Home slide in the dock.
- **Automations and scenes made from Liv** (for now they're made in Home Assistant).
- **Native Keychain item** for the token instead of the wrapped IndexedDB store (ISSUES.md).
- **Lock Screen / Watch controls** with the Health plan's Watch work.
