/*
 * CredenceHR desktop notifications (Web Push) — see src/lib/webPush.ts and
 * WebPushService.ts. Shows each push as a system notification, even with the
 * CredenceHR tab closed; clicking it brings CredenceHR forward (or opens it)
 * on that chat or on Alerts.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) =>
  // The app's shell is kept right away (see SHELL_CACHE below), so already the
  // next app open comes from the phone.
  event.waitUntil(Promise.all([self.clients.claim(), freshShell(new Request('/')).catch(() => {})]))
);

/*
 * Map tiles (OpenStreetMap) kept on the device once seen, so a place opened
 * before — the office, a site — draws at once and costs no data next time.
 * Only tiles actually viewed are kept (never a bulk download: OSM's tile
 * policy forbids it), at most TILE_MAX of them, each for TILE_DAYS days;
 * the oldest go first. Fetched with CORS (OSM allows it), so what is stored
 * is a normal response, not an opaque one that eats storage quota.
 */
const TILE_CACHE = 'map-tiles-v1';
const TILE_MAX = 600;
const TILE_DAYS = 30;
const isTile = (url) => url.hostname.endsWith('tile.openstreetmap.org') && /\/\d+\/\d+\/\d+\.png$/.test(url.pathname);

async function trimTiles(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - TILE_MAX; i++) await cache.delete(keys[i]);
}

async function tile(request) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(request.url);
  if (hit) {
    const at = Number(hit.headers.get('x-saved-at') || 0);
    if (Date.now() - at < TILE_DAYS * 86400000) return hit;
  }
  try {
    const res = await fetch(new Request(request.url, { mode: 'cors', credentials: 'omit' }));
    if (res.ok) {
      const body = await res.clone().blob();
      const headers = new Headers(res.headers);
      headers.set('x-saved-at', String(Date.now()));
      await cache.put(request.url, new Response(body, { status: 200, headers }));
      trimTiles(cache).catch(() => {});
    }
    return res;
  } catch (e) {
    // Offline: an older copy is better than a blank square.
    if (hit) return hit;
    throw e;
  }
}

/*
 * The app's shell kept on the device, so the app opens at once from the
 * phone instead of waiting for the server each time (and opens with no
 * network at all). Only the app's own design files: the page (index.html)
 * and its hashed /assets files. Never anything from /api — nobody's data is
 * kept here.
 *
 * - Opening a page of the app: the kept index.html is shown at once, and a
 *   fresh copy is fetched behind it and kept for next time. When that copy is
 *   a new version, the open pages are told (credence-new-version) and switch
 *   over at a safe moment (src/lib/appShell.ts); otherwise on the next open.
 * - /assets files never change under their name (the name is their content's
 *   hash), so a kept one is always right: kept once fetched, oldest dropped
 *   past ASSET_MAX.
 * - Kept only from a built app (the page loads /assets/index-*.js), never
 *   the development server's page.
 * - If an old shell asks for a file the server no longer has, the page
 *   (src/lib/chunkReload.ts) drops the kept shell before reloading, so the
 *   reload comes from the server — it can't loop on the old version.
 */
const SHELL_CACHE = 'app-shell-v1';
const ASSET_CACHE = 'app-assets-v1';
const SHELL_KEY = '/__app-shell';
const ASSET_MAX = 400;
// Addresses that are not the app's page even when opened in a tab: files,
// downloads, the API, attendance machines.
const NOT_SHELL = /^\/(api|assets|uploads|downloads|iclock|socket\.io)(\/|$)/;
const isShellNav = (req, url) =>
  req.mode === 'navigate' && url.origin === self.location.origin && !NOT_SHELL.test(url.pathname) && !/\.[a-z0-9]{2,5}$/i.test(url.pathname);
const builtPage = (html) => /\/assets\/index-[\w-]+\.js/.test(html);
const entryOf = (html) => (html.match(/\/assets\/index-[\w-]+\.js/) || [''])[0];
const assetsOf = (html) => [...new Set(html.match(/\/assets\/[\w.-]+\.(?:js|css|png|webp|woff2?|svg)/g) || [])];

// Drop the oldest kept files past ASSET_MAX — never those the kept shell itself
// needs to start.
async function trimAssets() {
  const cache = await caches.open(ASSET_CACHE);
  const keys = await cache.keys();
  let extra = keys.length - ASSET_MAX;
  if (extra <= 0) return;
  const keptRes = await (await caches.open(SHELL_CACHE)).match(SHELL_KEY);
  const need = new Set(keptRes ? assetsOf(await keptRes.text()) : []);
  for (const k of keys) {
    if (extra <= 0) break;
    if (need.has(new URL(k.url).pathname)) continue;
    await cache.delete(k);
    extra--;
  }
}

async function freshShell(request, kept) {
  const res = await fetch(request);
  if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const html = await res.clone().text();
  if (builtPage(html)) {
    // The new shell's own start files first, so it is only kept once it can
    // also start with no network.
    for (const a of assetsOf(html)) await asset(new Request(a));
    const cache = await caches.open(SHELL_CACHE);
    await cache.put(SHELL_KEY, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    if (kept && entryOf(kept) && entryOf(kept) !== entryOf(html)) {
      const wins = await self.clients.matchAll({ type: 'window' });
      for (const w of wins) w.postMessage({ type: 'credence-new-version' });
    }
  }
  return res;
}

async function shell(event) {
  let keptRes;
  try {
    keptRes = await (await caches.open(SHELL_CACHE)).match(SHELL_KEY);
  } catch (e) {
    keptRes = undefined;
  }
  if (!keptRes) return freshShell(event.request);
  const kept = await keptRes.clone().text();
  event.waitUntil(freshShell(event.request, kept).catch(() => {}));
  return keptRes;
}

async function asset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') {
    await cache.put(request.url, res.clone());
    trimAssets().catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  let url;
  try {
    url = new URL(event.request.url);
  } catch (e) {
    return;
  }
  if (isTile(url)) return event.respondWith(tile(event.request));
  if (url.origin !== self.location.origin) return;
  if (isShellNav(event.request, url)) return event.respondWith(shell(event));
  if (url.pathname.startsWith('/assets/') && !event.request.headers.has('range')) event.respondWith(asset(event.request));
});

// An incoming call (WebPushService webRing — iPhone / iPad Home Screen app,
// Mac Safari): the server sends one every few seconds while it rings. Each
// is shown as a NEW notification (the previous one for that call closes), so
// the phone plays its notification sound and buzzes every time — the
// nearest a web app can get to ringing (Apple allows no ringtone, no long
// vibration, no call screen for web apps). With the app on screen the page
// rings itself: then one quiet notification only.
async function showCall(msg) {
  const d = msg.data || {};
  const base = 'call-ring-' + (d.callId || '');
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const onScreen = wins.some((w) => w.visibilityState === 'visible');
  let shown = [];
  try {
    shown = await self.registration.getNotifications();
  } catch (e) {
    shown = [];
  }
  const tag = onScreen ? base : base + '-' + Date.now();
  for (const n of shown) if ((n.tag || '').startsWith(base) && n.tag !== tag) n.close();
  await self.registration.showNotification(msg.title || 'Incoming call', {
    body: msg.body || 'Tap to answer',
    icon: '/favicon.png',
    badge: '/favicon.png',
    tag,
    renotify: !onScreen,
    silent: onScreen,
    requireInteraction: true,
    // Browsers that allow it (Android Chrome): a long buzz.
    vibrate: [1000, 400, 1000, 400, 1000, 400, 1000],
    data: d
  });
}

// The call's own line in the chat (Missed call / call length) has come:
// its ringing notifications go.
async function clearCallRings(roomId) {
  if (!roomId) return;
  try {
    const shown = await self.registration.getNotifications();
    for (const n of shown) if ((n.tag || '').startsWith('call-ring-') && String((n.data || {}).roomId) === String(roomId)) n.close();
  } catch (e) {
    // nothing to clear
  }
}

/*
 * A computer that was off: the browser's push service keeps up to a day of
 * notifications and hands them over all at once when the browser starts —
 * everything the phone already showed. Those late ones become ONE quiet
 * notification ("While you were away"), counted up as they come. Phones and
 * tablets are left as they are: there a late message is still news.
 */
const LATE_MS = 10 * 60 * 1000;
const LATE_TAG = 'credence-late';
const onPhone = /Android|iPhone|iPad|Mobile/i.test(self.navigator.userAgent);

// How far this computer's clock is from the server's (asked once, and only
// when a push looks odd), so a wrong clock never makes new messages "late".
let clockOff = null; // a promise, so many pushes at once ask only once
async function serverNow() {
  if (!clockOff)
    clockOff = fetch('/favicon.png', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) })
      .then((res) => Date.parse(res.headers.get('date') || '') - Date.now())
      .catch(() => NaN);
  const off = await clockOff;
  if (!Number.isNaN(off)) return Date.now() + off;
  clockOff = null; // asked again next time
  return null;
}
async function isLate(at) {
  if (onPhone || !at) return false;
  const age = Date.now() - at;
  if (age > -60000 && age < LATE_MS) return false;
  const now = await serverNow();
  return now !== null && now - at >= LATE_MS;
}

// Notifications are shown one after the other. Many can arrive in the same
// moment; each late one adds to the last, and Chrome may forget one that is
// just being shown while another part asks which are on screen.
let turn = Promise.resolve();
const inTurn = (run) => (turn = turn.then(run, run));

async function showLate(msg) {
  let before = {};
  try {
    const shown = await self.registration.getNotifications({ tag: LATE_TAG });
    before = (shown[0] && shown[0].data) || {};
  } catch (e) {
    before = {};
  }
  const chat = !!(msg.data && msg.data.roomId);
  const data = {
    type: 'late',
    chats: (before.chats || 0) + (chat ? 1 : 0),
    alerts: (before.alerts || 0) + (chat ? 0 : 1),
    names: [...new Set([msg.title || 'CredenceHR', ...(before.names || [])])].slice(0, 30)
  };
  const n = (count, word) => (count ? count + ' ' + word + (count === 1 ? '' : 's') : '');
  const more = data.names.length - 3;
  await self.registration.showNotification('While you were away', {
    body: [n(data.chats, 'chat message'), n(data.alerts, 'alert')].filter(Boolean).join(' · ') + '\n' + data.names.slice(0, 3).join(', ') + (more > 0 ? ' and ' + more + ' more' : ''),
    icon: '/favicon.png',
    badge: '/favicon.png',
    tag: LATE_TAG,
    renotify: false,
    silent: true,
    data
  });
}

self.addEventListener('push', (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch (e) {
    msg = { body: event.data ? event.data.text() : '' };
  }
  if (msg.kind === 'call') {
    event.waitUntil(showCall(msg));
    return;
  }
  const title = msg.title || 'CredenceHR';
  event.waitUntil(
    inTurn(async () => {
      if (msg.data && msg.data.roomId) await clearCallRings(msg.data.roomId);
      if (await isLate(msg.at)) return showLate(msg);
      await self.registration.showNotification(title, {
        body: msg.body || '',
        icon: '/favicon.png',
        badge: '/favicon.png',
        tag: msg.tag || undefined,
        renotify: !!msg.tag,
        data: msg.data || {}
      });
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const kept = event.notification.data || {};
  // "While you were away": the chat list if any of it was chat, otherwise Alerts.
  const data = kept.type === 'late' ? (kept.chats ? { type: 'chat' } : {}) : kept;
  // A call: its other ringing notifications go too; the chat opens, where
  // the call rings (one-to-one) or shows "Join" (group).
  if (data.type === 'call') event.waitUntil(clearCallRings(data.roomId));
  // A one-to-one call: the tap answers it. The app opens straight on
  // "Connecting…" and answers as soon as it is connected (CallLayer.tsx,
  // lib/callAudio.ts) — no second tap on Accept.
  if (data.type === 'call' && data.callId && data.group !== '1') {
    event.waitUntil(
      (async () => {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) {
          if (new URL(client.url).origin === self.location.origin) {
            await client.focus();
            client.postMessage({ type: 'credence-call-accept', callId: data.callId, kind: data.kind });
            return;
          }
        }
        await self.clients.openWindow(
          `/?open=call&call=${encodeURIComponent(data.callId)}&kind=${encodeURIComponent(data.kind || 'audio')}&room=${encodeURIComponent(data.roomId || '')}`
        );
      })()
    );
    return;
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          client.postMessage({ type: 'credence-push-open', data });
          return;
        }
      }
      const query = data.roomId
        ? `?open=chat&room=${encodeURIComponent(data.roomId)}`
        : data.type === 'chat'
          ? '?open=chat'
          : data.type === 'notice'
            ? '?open=notice'
            : '?open=alerts';
      await self.clients.openWindow('/' + query);
    })()
  );
});
