// This iPhone's push tokens → the `push` Edge Function (supabase/functions/push).
// IOS_NOTIFICATIONS_DESIGN.md §6 (alerts) and CALLS_DESIGN.md §2 (VoIP call rings).
//
// Egress-minded: a token is uploaded only when it differs from the last one this device
// uploaded for this person (remembered in localStorage), so an ordinary launch sends
// nothing. Nothing here polls.
//
// createPushDevice({ plugin, functionsUrl, getToken, userId, storage, fetchImpl })
//   .sync({ ask })   — upload changed tokens; ask: true asks iOS for alert permission first
//   .test()          — "Test from Liv" to each of my iPhones
//   .ring({ delaySecs, video }) — a VoIP ring to each of my iPhones (Call Test)
//   .forget()        — remove this device's rows (sign-out) and the remembered tokens
//   .deviceId()

const DEVICE_KEY = "live-push-device-id";
const SENT_KEY = "live-push-sent-v1";

function randomId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Which tokens need uploading: present, well-formed, and not already sent for this person. */
export function tokensToUpload(tokens, sent, userId) {
  const out = [];
  const pairs = [["apns", tokens?.alert], ["apns-voip", tokens?.voip]];
  for (const [platform, token] of pairs) {
    if (typeof token !== "string" || !/^[0-9a-f]{64,200}$/.test(token)) continue;
    if (sent?.[platform] === `${userId}:${token}`) continue;
    out.push({ platform, token });
  }
  return out;
}

export function createPushDevice({ plugin, functionsUrl, getToken, userId, storage = globalThis.localStorage, fetchImpl = (...a) => fetch(...a) }) {
  const read = (k) => { try { return storage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { storage.setItem(k, v); } catch { /* full or blocked */ } };

  function deviceId() {
    let id = read(DEVICE_KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) { id = randomId(); write(DEVICE_KEY, id); }
    return id;
  }
  function sent() { try { return JSON.parse(read(SENT_KEY) || "{}") || {}; } catch { return {}; } }

  async function call(body) {
    const token = await getToken();
    if (!token) throw new Error("not signed in");
    const res = await fetchImpl(`${functionsUrl()}/push`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error(data?.error || `push ${res.status}`);
    return data;
  }

  let syncing = null;
  async function sync({ ask = false } = {}) {
    if (!plugin || !userId()) return { uploaded: 0 };
    if (syncing) return syncing; // one at a time
    syncing = (async () => {
      let tokens = await plugin.tokens();
      if (tokens?.onMac) return { uploaded: 0, onMac: true, alertStatus: tokens.alertStatus };
      if (ask && tokens?.alertStatus !== "authorized") {
        const r = await plugin.requestAlerts();
        tokens = { ...tokens, ...(r?.alert ? { alert: r.alert } : {}), alertStatus: r?.granted ? "authorized" : "denied" };
      }
      const uid = userId();
      const done = sent();
      let uploaded = 0;
      for (const { platform, token } of tokensToUpload(tokens, done, uid)) {
        await call({ op: "register", platform, token, deviceId: deviceId(), env: "production" });
        done[platform] = `${uid}:${token}`;
        write(SENT_KEY, JSON.stringify(done));
        uploaded += 1;
      }
      return { uploaded, alertStatus: tokens?.alertStatus, hasVoip: !!tokens?.voip, hasAlert: !!tokens?.alert };
    })();
    try { return await syncing; } finally { syncing = null; }
  }

  return {
    deviceId,
    sync,
    test: () => call({ op: "test" }),
    ring: ({ delaySecs = 0, video = true } = {}) => call({ op: "ring", delaySecs, video }),
    async forget() {
      try { await call({ op: "unregister", deviceId: deviceId() }); } finally { write(SENT_KEY, "{}"); }
    },
  };
}
