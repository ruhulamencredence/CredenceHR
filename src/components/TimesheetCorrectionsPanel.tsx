/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Timesheet Corrections: the In / Out changes people asked for
// from their Timesheet, apart from Remote Attendance's check-in reviews.
// Pending / Approved / Rejected, search, department filter, Excel; approve or
// reject one row or the ticked rows (reject needs a reason). A row's `approve`
// (from the server) says whether this account may decide it now, and how.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import * as XLSX from "xlsx";
import { Check, Download, FileText, RotateCcw, Search, X } from "lucide-react";
import { apiUrl } from "../lib/api";
import { confirmDialog, promptDialog } from "../lib/confirmDialog";
import { LoadingBlock } from "./LoadingBlock";

type Status = "pending" | "approved" | "rejected";
interface Row {
  id: number;
  user_id: number;
  name: string;
  code: string;
  designation: string;
  department: string;
  project: string;
  date: string;
  current_in: string | null;
  current_out: string | null;
  requested_in: string | null;
  requested_out: string | null;
  reason: string;
  has_file: boolean;
  file_name: string | null;
  in_place: string | null;
  out_place: string | null;
  status: Status;
  step: string | null;
  waiting_on: string[];
  history: {
    approver: string;
    action: string;
    at: string | null;
    note: string;
  }[];
  applied: string;
  decided_by: string | null;
  decided_at: string | null;
  admin_remarks: string | null;
  approve:
    | { via: "chain"; request_id: number }
    | { via: "correction"; id: number }
    | null;
  own: boolean;
}

const t12 = (v: string | null) => {
  if (!v) return "—";
  const [h, m] = v.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${
    h < 12 ? "AM" : "PM"
  }`;
};
const dmy = (v: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}/.test(v)
    ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}`
    : v || "—";

// Old time struck through, the asked-for one in bold (just the one when unchanged).
const TimeChange: React.FC<{ from: string | null; to: string | null }> = ({
  from,
  to,
}) =>
  !to || to === from ? (
    <span className="text-slate-700">{t12(from)}</span>
  ) : (
    <span className="whitespace-nowrap">
      {from && (
        <span className="text-slate-400 line-through mr-1">{t12(from)}</span>
      )}
      <span className="font-bold text-slate-900">{t12(to)}</span>
    </span>
  );

// kind 'offsite': the In / Out given outside the person's Project, waiting the
// same way — shown on Remote Attendance (the server checks that module).
// `embedded`: inside a page that already has the card and title (Remote
// Attendance) — no card of its own; `onChanged` after a decision.
export const TimesheetCorrectionsPanel: React.FC<{
  token: string;
  kind?: "edit" | "offsite";
  embedded?: boolean;
  onChanged?: () => void;
}> = ({ token, kind = "edit", embedded = false, onChanged }) => {
  const offsite = kind === "offsite";
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [status, setStatus] = useState<Status>("pending");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Row | null>(null);
  const [notice, setNotice] = useState("");

  const load = useCallback(() => {
    setRows(null);
    setError("");
    setPicked(new Set());
    fetch(apiUrl(`/api/timesheet-corrections?status=${status}&kind=${kind}`), {
      headers: auth,
    })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok)
          throw new Error(
            d.error || "Could not load the timesheet corrections."
          );
        setRows(d.rows || []);
      })
      .catch((e) => {
        setError(e.message);
        setRows([]);
      });
  }, [auth, status, kind]);
  useEffect(load, [load]);

  const departments = useMemo(
    () =>
      [
        ...new Set((rows || []).map((r) => r.department).filter(Boolean)),
      ].sort(),
    [rows]
  );
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (rows || []).filter(
      (r) =>
        (!dept || r.department === dept) &&
        words.every((w) =>
          [r.name, r.code, r.designation, r.department, r.project]
            .join(" ")
            .toLowerCase()
            .includes(w)
        )
    );
  }, [rows, q, dept]);
  const decidable = shown.filter((r) => r.approve);
  const pickedRows = decidable.filter((r) => picked.has(r.id));

  const decideOne = async (r: Row, approve: boolean, remarks: string) => {
    const a = r.approve;
    if (!a) throw new Error("Not your turn");
    const res =
      a.via === "chain"
        ? await fetch(apiUrl(`/api/my-approvals/${a.request_id}/act`), {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({
              action: approve ? "approved" : "rejected",
              remarks,
            }),
          })
        : await fetch(apiUrl(`/api/attendance/corrections/${a.id}/decision`), {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({
              action: approve ? "approve" : "reject",
              remarks,
            }),
          });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || "Could not save the decision.");
    }
  };

  const decide = async (list: Row[], approve: boolean) => {
    if (!list.length) return;
    let remarks = "";
    if (approve) {
      const who =
        list.length === 1
          ? `${list[0].name}'s timesheet correction for ${dmy(list[0].date)}`
          : `${list.length} timesheet corrections`;
      if (
        !(await confirmDialog(
          `Approve ${who}? The new In / Out times go on their Timesheet.`,
          { title: "Approve", confirmLabel: "Approve", tone: "default" }
        ))
      )
        return;
    } else {
      const r = await promptDialog(
        list.length === 1
          ? `Why is ${list[0].name}'s correction rejected? They will see this reason.`
          : `Why are these ${list.length} corrections rejected? Each person will see this reason.`,
        {
          title: "Reject",
          placeholder: "Reason",
          confirmLabel: "Reject",
        }
      );
      if (r === null) return;
      remarks = r.trim();
    }
    setBusy(true);
    let failed = 0;
    let lastError = "";
    for (const r of list) {
      try {
        await decideOne(r, approve, remarks);
      } catch (e: any) {
        failed++;
        lastError = e.message;
      }
    }
    setBusy(false);
    setOpen(null);
    const done = list.length - failed;
    setNotice(
      failed
        ? `${done} done, ${failed} not saved — ${lastError}`
        : `${done} ${approve ? "approved" : "rejected"}.`
    );
    load();
    onChanged?.();
  };

  const exportExcel = () => {
    const head = [
      "Employee",
      "Employee ID",
      "Designation",
      "Department",
      "Project",
      "Date",
      "Check In (now)",
      "Check In (requested)",
      "Check Out (now)",
      "Check Out (requested)",
      "Reason",
      "File",
      "Applied",
    ];
    if (offsite) head.splice(13, 0, "Check In place", "Check Out place");
    if (status === "pending") head.push("Step", "Waiting on");
    else
      head.push(
        status === "approved" ? "Approved by" : "Rejected by",
        "Decided on",
        "Remarks"
      );
    const body = shown.map((r) => {
      const base = [
        r.name,
        r.code,
        r.designation,
        r.department,
        r.project,
        dmy(r.date),
        t12(r.current_in),
        t12(r.requested_in),
        t12(r.current_out),
        t12(r.requested_out),
        r.reason,
        r.file_name || "",
        dmy(r.applied),
      ];
      if (offsite) base.push(r.in_place || "", r.out_place || "");
      return status === "pending"
        ? [...base, r.step || "", r.waiting_on.join(", ")]
        : [
            ...base,
            r.decided_by || "",
            dmy(r.decided_at),
            r.admin_remarks || "",
          ];
    });
    const ws = XLSX.utils.aoa_to_sheet([head, ...body]);
    ws["!cols"] = head.map((h, i) => ({
      wch: i === 10 ? 40 : Math.max(12, h.length + 2),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      ws,
      offsite ? "Outside Project" : "Timesheet Corrections"
    );
    XLSX.writeFile(
      wb,
      `${
        offsite ? "Outside-Project-Attendance" : "Timesheet-Corrections"
      }-${status}-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  };

  const fileUrl = (r: Row) =>
    apiUrl(`/api/attendance/corrections/${r.id}/file`);
  const openFile = async (r: Row) => {
    const res = await fetch(fileUrl(r), { headers: auth });
    if (!res.ok) return setNotice("Could not open the file.");
    const url = URL.createObjectURL(await res.blob());
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const actions = (
    <div className="flex gap-2">
      <button
        type="button"
        onClick={load}
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-700 hover:bg-slate-50"
      >
        <RotateCcw className="w-4 h-4" /> Refresh
      </button>
      <button
        type="button"
        onClick={exportExcel}
        disabled={!shown.length}
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-40"
      >
        <Download className="w-4 h-4" /> Excel
      </button>
    </div>
  );

  return (
    <div
      className={
        embedded
          ? ""
          : "bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden"
      }
    >
      <div
        className={`${
          embedded ? "px-6 py-4" : "p-5"
        } border-b border-slate-200 flex flex-col gap-4`}
      >
        {!embedded && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {offsite
                  ? "Outside project — Check In / Out"
                  : "Timesheet Corrections"}
              </h2>
              <p className="text-sm text-slate-500">
                {offsite
                  ? "Given from outside the person's own Project, with a reason. It counts as attendance only once approved."
                  : "In / Out changes people asked for from their Timesheet. Check-ins from outside a Project are under Remote Attendance."}
              </p>
            </div>
            {!embedded && actions}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            {(["pending", "approved", "rejected"] as Status[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={`px-3 py-1.5 rounded-lg text-sm font-semibold capitalize ${
                  status === s
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500"
                }`}
              >
                {s}
                {s === status && rows ? ` (${rows.length})` : ""}
              </button>
            ))}
          </div>
          <label className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, ID, designation, department, project"
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </label>
          <select
            value={dept}
            onChange={(e) => setDept(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
          >
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
          {embedded && <div className="ml-auto">{actions}</div>}
        </div>
        {status === "pending" && pickedRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2 text-sm">
            <span className="font-semibold text-slate-800">
              {pickedRows.length} selected
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide(pickedRows, true)}
              className="ml-auto inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-50"
            >
              <Check className="w-4 h-4" /> Approve
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide(pickedRows, false)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 text-white font-semibold disabled:opacity-50"
            >
              <X className="w-4 h-4" /> Reject
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-700">
            {notice}
            <button
              type="button"
              onClick={() => setNotice("")}
              className="text-slate-400"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {rows === null ? (
        <LoadingBlock />
      ) : error ? (
        <p className="p-6 text-sm text-red-600">{error}</p>
      ) : !shown.length ? (
        <p className="p-10 text-center text-sm text-slate-500">
          No {status}{" "}
          {offsite
            ? "check-ins from outside a project"
            : "timesheet corrections"}
          {q || dept ? " match the search" : ""}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                {status === "pending" && (
                  <th className="px-3 py-2 w-8">
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={
                        decidable.length > 0 &&
                        pickedRows.length === decidable.length
                      }
                      disabled={!decidable.length}
                      onChange={(e) =>
                        setPicked(
                          e.target.checked
                            ? new Set(decidable.map((r) => r.id))
                            : new Set()
                        )
                      }
                    />
                  </th>
                )}
                <th className="px-3 py-2 text-left">Employee</th>
                <th className="px-3 py-2 text-left">Date · Project</th>
                <th className="px-3 py-2 text-left">Check In</th>
                <th className="px-3 py-2 text-left">Check Out</th>
                <th className="px-3 py-2 text-left">Reason</th>
                <th className="px-3 py-2 text-left">
                  {status === "pending"
                    ? "Waiting on"
                    : status === "approved"
                    ? "Approved by"
                    : "Rejected by"}
                </th>
                <th className="px-3 py-2 text-left">Applied</th>
                {status === "pending" && (
                  <th className="px-3 py-2 text-right">Action</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => (
                <tr
                  key={r.id}
                  className="hover:bg-slate-50 cursor-pointer"
                  onClick={() => setOpen(r)}
                >
                  {status === "pending" && (
                    <td
                      className="px-3 py-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        disabled={!r.approve}
                        checked={picked.has(r.id)}
                        onChange={(e) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (e.target.checked) next.add(r.id);
                            else next.delete(r.id);
                            return next;
                          })
                        }
                      />
                    </td>
                  )}
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-900">{r.name}</div>
                    <div className="text-xs text-slate-500">
                      {[r.code, r.designation, r.department]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-slate-800 whitespace-nowrap">
                      {dmy(r.date)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {r.project || "—"}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <TimeChange from={r.current_in} to={r.requested_in} />
                    {r.in_place ? (
                      <div
                        className="text-xs text-slate-500 max-w-[180px] truncate"
                        title={r.in_place}
                      >
                        {r.in_place}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <TimeChange from={r.current_out} to={r.requested_out} />
                    {r.out_place ? (
                      <div
                        className="text-xs text-slate-500 max-w-[180px] truncate"
                        title={r.out_place}
                      >
                        {r.out_place}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 max-w-[240px]">
                    <div className="line-clamp-2 text-slate-700">
                      {r.reason || "—"}
                    </div>
                    {r.has_file && (
                      <span className="inline-flex items-center gap-1 text-xs text-orange-600">
                        <FileText className="w-3 h-3" /> File
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {status === "pending" ? (
                      <>
                        <div>
                          {r.waiting_on.join(", ") || (r.approve ? "You" : "—")}
                        </div>
                        {r.step && (
                          <div className="text-xs text-slate-500">
                            Step {r.step}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div>{r.decided_by || "—"}</div>
                        <div className="text-xs text-slate-500">
                          {dmy(r.decided_at)}
                        </div>
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                    {dmy(r.applied)}
                  </td>
                  {status === "pending" && (
                    <td
                      className="px-3 py-2 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {r.approve ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => decide([r], true)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold mr-1 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => decide([r], false)}
                            className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 text-xs font-semibold disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </>
                      ) : (
                        <span className="text-xs text-slate-400">
                          {r.own ? "Your own request" : "Not your turn"}
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* On document.body: a parent with a transform / filter would otherwise
          pin a fixed popup to itself, far down a long page. */}
      {open &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
            <div
              className="liquid-glass-backdrop absolute inset-0"
              onClick={() => setOpen(null)}
            />
            <div className="relative w-full max-w-lg">
              <div className="liquid-glass liquid-glass-in rounded-[32px] p-6 max-h-[85vh] overflow-y-auto">
                <button
                  type="button"
                  onClick={() => setOpen(null)}
                  className="liquid-glass-chip absolute top-4 right-4 w-9 h-9 rounded-full flex items-center justify-center"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
                <h3 className="text-lg font-bold text-slate-900 pr-10">
                  {open.name}
                </h3>
                <p className="text-sm text-slate-500">
                  {[open.code, open.designation, open.department]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <div className="liquid-glass-inset rounded-2xl p-4 mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <div className="text-xs text-slate-500">Date</div>
                    <div className="font-semibold text-slate-900">
                      {dmy(open.date)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Project</div>
                    <div className="font-semibold text-slate-900">
                      {open.project || "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Check In</div>
                    <TimeChange from={open.current_in} to={open.requested_in} />
                    {open.in_place ? (
                      <div className="text-xs text-slate-500">
                        {open.in_place}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Check Out</div>
                    <TimeChange
                      from={open.current_out}
                      to={open.requested_out}
                    />
                    {open.out_place ? (
                      <div className="text-xs text-slate-500">
                        {open.out_place}
                      </div>
                    ) : null}
                  </div>
                  <div className="col-span-2">
                    <div className="text-xs text-slate-500">Reason</div>
                    <div className="text-slate-800 whitespace-pre-wrap">
                      {open.reason || "—"}
                    </div>
                  </div>
                  {open.has_file && (
                    <div className="col-span-2">
                      <button
                        type="button"
                        onClick={() => openFile(open)}
                        className="inline-flex items-center gap-1.5 text-orange-600 font-semibold"
                      >
                        <FileText className="w-4 h-4" />{" "}
                        {open.file_name || "Open file"}
                      </button>
                    </div>
                  )}
                  <div>
                    <div className="text-xs text-slate-500">Applied</div>
                    <div className="text-slate-800">{dmy(open.applied)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">
                      {open.status === "pending"
                        ? "Waiting on"
                        : open.status === "approved"
                        ? "Approved by"
                        : "Rejected by"}
                    </div>
                    <div className="text-slate-800">
                      {open.status === "pending"
                        ? `${
                            open.waiting_on.join(", ") ||
                            (open.approve ? "You" : "—")
                          }${open.step ? ` (step ${open.step})` : ""}`
                        : `${open.decided_by || "—"} · ${dmy(open.decided_at)}`}
                    </div>
                  </div>
                  {open.admin_remarks && (
                    <div className="col-span-2">
                      <div className="text-xs text-slate-500">Remarks</div>
                      <div className="text-slate-800">{open.admin_remarks}</div>
                    </div>
                  )}
                </div>
                {open.history.length > 0 && (
                  <div className="liquid-glass-inset rounded-2xl p-4 mt-3 text-sm">
                    <div className="text-xs font-semibold text-slate-500 mb-2">
                      Approval history
                    </div>
                    <ul className="space-y-1.5">
                      {open.history.map((h, i) => (
                        <li key={i} className="text-slate-700">
                          <span className="font-semibold capitalize">
                            {h.action}
                          </span>{" "}
                          — {h.approver}
                          {h.at ? ` · ${dmy(String(h.at).slice(0, 10))}` : ""}
                          {h.note ? (
                            <div className="text-xs text-slate-500">
                              {h.note}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {open.status === "pending" && open.approve && (
                  <div className="flex gap-2 mt-5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide([open], false)}
                      className="flex-1 py-2.5 rounded-full border border-red-300 text-red-700 font-semibold disabled:opacity-50"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide([open], true)}
                      className="liquid-glass-button rounded-full flex-1 py-2.5 font-semibold disabled:opacity-50"
                    >
                      Approve
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
