/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Self Service -> My Team -> "Check In/Out": the Check In/Out history of the
// people under this account (GET /api/my-team/checkinout), read-only, the way
// the Check In/Out page lists one's own. Shown only to an account with the
// per-account switch users.can_view_team_checkinout (Module Access, off by
// default) — the server checks the switch and the team on every request.

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, MapPin, Search } from "lucide-react";
import { apiUrl } from "../lib/api";
import { UserAvatar } from "./UserAvatar";
import { Spinner } from "./Spinner";
import { retryImport } from "../lib/chunkReload";
import { saveWorkbookCrossPlatform } from "../lib/saveFile";
import type { ClaimRecord } from "../types";

const ApprovalLocationMap = React.lazy(retryImport(() => import("./ApprovalLocationMap")));
const PAGE = 30;
interface Stats {
  total: number;
  open: number;
  completed: number;
  km: number;
  people: number;
}

type Via = { kind: "head" | "team" | "direct"; label: string };
interface Person {
  id: number;
  user_id: number | null;
  employee_id: string | null;
  name: string;
  designation: string | null;
  department: string | null;
  via: Via[];
}
interface Row extends ClaimRecord {
  person: Person;
}

const dhakaToday = () =>
  new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
const viaText = (v: Via) =>
  v.kind === "head"
    ? `Head of ${v.label}`
    : v.kind === "team"
    ? `${v.label} — you supervise`
    : v.label;
const order = { head: 0, team: 1, direct: 2 } as const;
const firstVia = (p: Person) =>
  [...p.via].sort((a, b) => order[a.kind] - order[b.kind])[0];

const asDate = (s?: string | null) =>
  s ? new Date(String(s).replace(" ", "T")) : null;
const fmtDay = (s?: string | null) =>
  asDate(s)?.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) ||
  "";
const fmtTime = (s?: string | null) =>
  asDate(s)?.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  }) || "";
const km = (v: any) => (v == null || v === "" ? null : Number(v));

export const MyTeamCheckInOut: React.FC<{
  token: string;
  onOverlay?: (open: boolean) => void;
}> = ({ token, onOverlay }) => {
  const today = dhakaToday();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState<"all" | "open" | "completed">("all");
  const [q, setQ] = useState("");
  const [qx, setQx] = useState(""); // the search sent to the server (debounced)
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<Stats>({ total: 0, open: 0, completed: 0, km: 0, people: 0 });
  const [groupCounts, setGroupCounts] = useState<Record<string, number>>({});
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mapOf, setMapOf] = useState<Row | null>(null);
  const reqId = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQx(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  const query = useCallback(
    (extra: string) =>
      `/api/my-team/checkinout?${new URLSearchParams({ from, to, q: qx, ...(status === "all" ? {} : { status }) })}${extra}`,
    [from, to, qx, status]
  );

  // First page whenever the dates, search or chip change; more on scroll.
  useEffect(() => {
    const id = ++reqId.current;
    setRows(null);
    setError(null);
    fetch(apiUrl(query(`&offset=0&limit=${PAGE}`)), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error || "Couldn't load the team's Check In/Out.");
        if (id !== reqId.current) return;
        setRows(j.rows || []);
        setTotal(Number(j.total) || 0);
        setStats(j.stats || { total: 0, open: 0, completed: 0, km: 0, people: 0 });
        setGroupCounts(j.groups || {});
      })
      .catch((e) => {
        if (id !== reqId.current) return;
        setError(e?.message || "Couldn't load the team's Check In/Out.");
        setRows([]);
      });
  }, [query, token]);

  const loadMore = useCallback(async () => {
    if (more || !rows || rows.length >= total) return;
    const id = reqId.current;
    setMore(true);
    try {
      const r = await fetch(apiUrl(query(`&offset=${rows.length}&limit=${PAGE}`)), { headers: { Authorization: `Bearer ${token}` } });
      const j = await r.json().catch(() => null);
      if (r.ok && id === reqId.current) setRows((cur) => [...(cur || []), ...((j?.rows as Row[]) || [])]);
    } finally {
      setMore(false);
    }
  }, [more, rows, total, query, token]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore]);

  // The map takes the phone's Back button while it is open (not My Team).
  useEffect(() => {
    onOverlay?.(!!mapOf);
  }, [mapOf, onOverlay]);

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; via: Via; rows: Row[] }>();
    for (const r of rows || []) {
      const v = firstVia(r.person);
      const key = `${v.kind}|${v.label}`;
      if (!map.has(key)) map.set(key, { key, via: v, rows: [] });
      map.get(key)!.rows.push(r);
    }
    return [...map.values()].sort((a, b) => order[a.via.kind] - order[b.via.kind] || a.via.label.localeCompare(b.via.label));
  }, [rows]);

  // Excel: every row of the current dates / search / chip, not just the pages on screen.
  const exportExcel = async () => {
    const r = await fetch(apiUrl(query("&all=1")), { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => null);
    if (!r.ok) return;
    const all: Row[] = j.rows || [];
    const XLSX = await import("xlsx");
    const aoa: any[][] = [
      [`Team Check In/Out — ${from} to ${to}`],
      [],
      ["Under you as", "Name", "Employee ID", "Designation", "Department", "Purpose", "Check In", "In location", "In remarks", "Check Out", "Out location", "Out remarks", "Distance (km)", "Status"]
    ];
    const loc = (lat: any, lng: any) => (lat != null && lng != null ? `${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}` : "");
    const sorted = [...all].sort((a, b) => {
      const va = firstVia(a.person);
      const vb = firstVia(b.person);
      return order[va.kind] - order[vb.kind] || va.label.localeCompare(vb.label);
    });
    for (const r of sorted)
      aoa.push([
        viaText(firstVia(r.person)),
        r.person.name,
        r.person.employee_id || "",
        r.person.designation || "",
        r.person.department || "",
        r.purpose,
        r.check_in_at ? `${fmtDay(r.check_in_at)} ${fmtTime(r.check_in_at)}` : "",
        loc(r.check_in_lat, r.check_in_lng),
        r.check_in_remarks || "",
        r.check_out_at ? `${fmtDay(r.check_out_at)} ${fmtTime(r.check_out_at)}` : "",
        loc(r.check_out_lat, r.check_out_lng),
        r.check_out_remarks || "",
        km(r.distance_km) ?? "",
        r.status === "open" ? "Out now" : "Completed"
      ]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [22, 24, 12, 20, 18, 28, 18, 22, 24, 18, 22, 24, 10, 11].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Team Check In-Out");
    await saveWorkbookCrossPlatform(wb, `Team_CheckInOut_${from}_to_${to}.xlsx`);
  };

  const chip = (k: typeof status, label: string, n: number) => (
    <button
      key={k}
      type="button"
      onClick={() => setStatus(k)}
      className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors ${
        status === k
          ? "bg-[var(--g-accent,#f47920)] text-white"
          : "bg-white/70 text-slate-600"
      }`}
    >
      {label} {n}
    </button>
  );
  const dateField =
    "bg-white/80 rounded-full px-3 py-1.5 text-xs font-semibold text-slate-700 outline-none min-w-0";

  return (
    <div data-testid="my-team-checkinout">
      <div className="px-1 sm:px-1">
        <label className="flex items-center gap-2 liquid-glass-inset rounded-full px-3 py-2">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, ID, purpose, place…"
            className="bg-transparent text-sm outline-none flex-1 min-w-0"
          />
        </label>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
            className={dateField}
            aria-label="From"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            value={to}
            min={from}
            max={today}
            onChange={(e) => e.target.value && setTo(e.target.value)}
            className={dateField}
            aria-label="To"
          />
          <button
            type="button"
            onClick={() => void exportExcel()}
            disabled={!total}
            className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/80 text-emerald-700 text-xs font-bold disabled:opacity-40"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
          </button>
        </div>
        <div className="mt-2.5 flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
          {chip("all", "All", stats.total)}
          {chip("open", "Out now", stats.open)}
          {chip("completed", "Completed", stats.completed)}
        </div>
        <div className="grid grid-cols-4 gap-1.5 mt-3">
          {(
            [
              ["Check In/Out", String(stats.total)],
              ["Out right now", String(stats.open)],
              ["Distance", `${Math.round(stats.km * 10) / 10} km`],
              ["People", String(stats.people)],
            ] as const
          ).map(([k, v]) => (
            <div
              key={k}
              className="liquid-glass-inset rounded-2xl py-2 px-1 text-center"
            >
              <span className="block text-base font-extrabold text-slate-900 leading-tight">
                {v}
              </span>
              <span className="block text-[10px] font-semibold text-slate-500 leading-tight">
                {k}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-3">
        {rows === null ? (
          <div className="py-10 flex justify-center">
            <Spinner />
          </div>
        ) : error ? (
          <p className="text-sm text-rose-600 text-center py-10">{error}</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-slate-500 text-center py-10">
            {qx ? `Nothing matches "${qx}".` : "No Check In/Out in these dates."}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="mb-3">
              <h4 className="px-2 pt-2 pb-1 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                {viaText(g.via)} ({groupCounts[g.key] ?? g.rows.length})
              </h4>
              <div className="space-y-1.5">
                {g.rows.map((r) => {
                  const open = r.status === "open";
                  const d = km(r.distance_km);
                  return (
                    <div
                      key={r.id}
                      className="bg-white/85 rounded-2xl px-3 py-2.5 shadow-sm"
                      data-testid="team-claim"
                    >
                      <div className="flex items-start gap-3">
                        <UserAvatar
                          userId={r.person.user_id ?? undefined}
                          name={r.person.name}
                          token={token}
                          className="w-10 h-10 text-xs"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <span className="min-w-0">
                              <span className="block text-sm font-bold text-slate-900 truncate">
                                {r.person.name}
                              </span>
                              <span className="block text-[11px] text-slate-500 truncate">
                                {[
                                  r.person.employee_id,
                                  r.person.designation,
                                  r.person.department,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </span>
                            <span
                              className={`shrink-0 px-2 py-1 rounded-full text-[10.5px] font-bold ${
                                open
                                  ? "bg-amber-50 text-amber-700"
                                  : "bg-emerald-50 text-emerald-700"
                              }`}
                            >
                              {open ? "Out now" : "Completed"}
                            </span>
                          </div>
                          <p className="text-[12.5px] font-semibold text-slate-800 mt-1 break-words">
                            {r.purpose}
                          </p>
                          <div className="mt-1 space-y-0.5 text-[11.5px] text-slate-600">
                            <p className="flex gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-emerald-600 mt-1 shrink-0" />
                              <span className="min-w-0 break-words">
                                <b className="text-slate-800">
                                  In {fmtDay(r.check_in_at)} ·{" "}
                                  {fmtTime(r.check_in_at)}
                                </b>
                                {r.check_in_remarks &&
                                  ` — ${r.check_in_remarks}`}
                              </span>
                            </p>
                            <p className="flex gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-violet-600 mt-1 shrink-0" />
                              <span className="min-w-0 break-words">
                                {r.check_out_at ? (
                                  <>
                                    <b className="text-slate-800">
                                      Out {fmtDay(r.check_out_at)} ·{" "}
                                      {fmtTime(r.check_out_at)}
                                    </b>
                                    {r.check_out_remarks &&
                                      ` — ${r.check_out_remarks}`}
                                  </>
                                ) : (
                                  <span className="text-slate-400">
                                    Not checked out yet
                                  </span>
                                )}
                              </span>
                            </p>
                          </div>
                          <div className="flex items-center justify-between mt-1.5">
                            <span className="text-[11px] font-bold text-slate-500">
                              {d != null ? `${d} km` : ""}
                            </span>
                            {r.check_in_lat != null &&
                            r.check_in_lng != null ? (
                              <button
                                type="button"
                                onClick={() => setMapOf(r)}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--g-accent,#f47920)]/10 text-[var(--g-accent,#f47920)] text-[11px] font-bold"
                              >
                                <MapPin className="w-3 h-3" /> Map
                              </button>
                            ) : (
                              <span
                                className="text-[11px] text-slate-400"
                                title="No location was saved with this Check In"
                              >
                                No location
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
        {rows && rows.length < total && (
          <div ref={sentinel} className="py-3 flex justify-center">
            <button type="button" onClick={() => void loadMore()} disabled={more} className="px-4 py-1.5 rounded-full bg-white/80 text-xs font-bold text-slate-600 inline-flex items-center gap-2">
              {more && <Spinner />} Showing {rows.length} of {total} — load more
            </button>
          </div>
        )}
      </div>

      {/* In and Out on the map with every Project's circle and the distance to
          the nearest ones (the same map approvers use, ApprovalLocationMap). */}
      {mapOf && (
        <Suspense fallback={null}>
          <ApprovalLocationMap
            token={token}
            points={[
              { label: `In · ${fmtDay(mapOf.check_in_at)} ${fmtTime(mapOf.check_in_at)}`, lat: Number(mapOf.check_in_lat), lng: Number(mapOf.check_in_lng), place: [mapOf.person.name, mapOf.purpose].filter(Boolean).join(" · ") },
              ...(mapOf.check_out_lat != null && mapOf.check_out_lng != null
                ? [{ label: `Out · ${fmtDay(mapOf.check_out_at)} ${fmtTime(mapOf.check_out_at)}`, lat: Number(mapOf.check_out_lat), lng: Number(mapOf.check_out_lng), place: [mapOf.person.name, mapOf.check_out_remarks].filter(Boolean).join(" · ") }]
                : [])
            ]}
            onClose={() => setMapOf(null)}
          />
        </Suspense>
      )}
    </div>
  );
};
