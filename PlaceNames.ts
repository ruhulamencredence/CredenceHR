/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Street addresses for map points, looked up on the server and kept
// (Employee Tracking History Report, POST /api/tracking/places).
//
// The report used to ask OpenStreetMap's free Nominatim service from every
// viewer's own browser, one point at a time: 113 lookups for one person's
// day spent in one building, minutes of waiting, and — with the whole office
// behind one internet address — Nominatim refusing the office (its policy:
// at most 1 request a second, no bulk lookups), so addresses never came.
// Here every lookup goes through ONE server-wide queue (1.1 s apart, an
// identifying User-Agent, as the policy asks) and each answer is stored in
// `place_name_cache`, shared by everyone: a spot looked up once is never
// looked up again. A failed lookup is not stored and is tried again after
// FAIL_RETRY_MS.

const GAP_MS = 1100;
const FAIL_RETRY_MS = 10 * 60 * 1000;
const USER_AGENT = "CredenceHR/1.0 (employee tracking report)";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

// ~11 m: points closer than that share one stored address.
export const placeKey = (lat: number, lng: number, lang: string) => `${lat.toFixed(4)},${lng.toFixed(4)}|${lang}`;

// "Road 16, Dhanmondi Residential Area, Bashbari, Lalmatia, Mohammadpur,
// Dhaka Metropolitan, …, 1207, Bangladesh" -> the first six parts, without
// the postcode and the country (as the report showed before).
export function shortAddress(displayName: string): string {
  return displayName
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !(/^\d{3,6}$/.test(p) || /^bangladesh$/i.test(p)))
    .slice(0, 6)
    .join(", ");
}

export function createPlaceNames(queryDB: QueryDB) {
  let ready: Promise<void> | null = null;
  const ensure = () =>
    (ready ??= queryDB(
      `CREATE TABLE IF NOT EXISTS place_name_cache (
         place_key VARCHAR(48) PRIMARY KEY,
         address VARCHAR(500) NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
       )`
    )
      .then(() => undefined)
      .catch((err: any) => {
        ready = null;
        console.warn("⚠️ Could not ensure place_name_cache table exists: " + err.message);
      }));

  let chain: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const failedAt = new Map<string, number>();
  const inflight = new Map<string, Promise<string | null>>();

  async function ask(lat: number, lng: number, lang: string): Promise<string | null> {
    const wait = lastAt + GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAt = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}&accept-language=${encodeURIComponent(lang)}`, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: ctl.signal
      });
      if (!res.ok) {
        // 429 / 403: Nominatim is holding this server back; tried again later.
        console.warn(`⚠️ Address lookup refused (${res.status}).`);
        return null;
      }
      const data: any = await res.json();
      return typeof data?.display_name === "string" ? shortAddress(data.display_name) || null : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stored addresses for these keys (no lookup). */
  async function stored(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (keys.length === 0) return out;
    await ensure();
    const rows: any[] = (await queryDB(`SELECT place_key, address FROM place_name_cache WHERE place_key IN (${keys.map(() => "?").join(",")})`, keys).catch(() => [])) || [];
    for (const r of rows) out.set(String(r.place_key), String(r.address));
    return out;
  }

  /** Look one point up (through the shared queue) and keep the answer. */
  function lookUp(lat: number, lng: number, lang: string): Promise<string | null> {
    const key = placeKey(lat, lng, lang);
    const running = inflight.get(key);
    if (running) return running;
    const last = failedAt.get(key);
    if (last && Date.now() - last < FAIL_RETRY_MS) return Promise.resolve(null);
    const job = chain.then(async () => {
      const hit = (await stored([key])).get(key);
      if (hit) return hit;
      const addr = await ask(lat, lng, lang);
      if (addr) {
        failedAt.delete(key);
        await queryDB("INSERT INTO place_name_cache (place_key, address) VALUES (?, ?) ON DUPLICATE KEY UPDATE address = VALUES(address)", [key, addr.slice(0, 500)]).catch(() => undefined);
      } else failedAt.set(key, Date.now());
      return addr;
    });
    chain = job.catch(() => undefined);
    const p = job.finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  // Made when the server starts (not only on the first report), so the table
  // is there from the start and the docs' schema build sees it.
  void ensure();
  return { stored, lookUp, isQueued: (lat: number, lng: number, lang: string) => inflight.has(placeKey(lat, lng, lang)) };
}
