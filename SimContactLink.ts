/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> Contact No. (all_employees.phone) and the SIM list
// (mobile_sims) name the same office number twice; this keeps them the same.
//
//   Contact No. saved  -> a SIM in stock with that number is given to them.
//                         A SIM someone else holds is never moved by itself,
//                         and a number not in the SIM list never becomes a
//                         SIM by itself (it may be a personal one). Someone
//                         who already holds a SIM never gets a second one by
//                         itself: which number is right, HR says.
//   SIM given / moved  -> an empty Contact No. gets the number.
//   SIM taken back     -> the Contact No. that was this number becomes their
//                         other SIM, or empty.
//
// What was already different is listed under SIMs -> Match with Employees
// (matchRows), where HR fixes it.

import { recordEmployeeEditHistory } from "./EmployeeTransferRoutes";
import { clearEmployeeDirectoryCache } from "./EmployeeDirectoryRoutes";
import { createAlert } from "./Alerts";
import { logSim, normalizeMobile, operatorOf } from "./MobileBillRoutes";
import { recordSimHolder } from "./SimInventory";

type Q = (sql: string, params?: any[]) => Promise<any>;

const todayBd = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
const money = (v: any) => Math.round(Number(v || 0) * 100) / 100;
const key = (v: any) => String(v ?? "").trim().toLowerCase();
const isActive = (e: any) => e.is_active == null || !!Number(e.is_active);

// The monthly limit of an employee type, else the default one ('').
async function typeLimitOf(q: Q, type: any): Promise<number | null> {
  const rows: any[] = (await q("SELECT employee_type, limit_amount FROM mobile_limit_policies")) || [];
  const hit = (key(type) && rows.find((p) => key(p.employee_type) === key(type))) || rows.find((p) => !key(p.employee_type));
  return hit ? money(hit.limit_amount) : null;
}

const simOf = async (q: Q, phone: string): Promise<any | null> => ((await q("SELECT * FROM mobile_sims WHERE phone_number = ?", [phone])) || [])[0] || null;
const employeeOf = async (q: Q, id: any): Promise<any | null> => (id ? ((await q("SELECT * FROM all_employees WHERE id = ?", [Number(id)])) || [])[0] || null : null);

export async function setContactNo(q: Q, emp: any, phone: string | null, actorId: number | null): Promise<void> {
  await recordEmployeeEditHistory(q, {
    employeeId: Number(emp.id),
    before: emp,
    after: { ...emp, phone },
    trackedFields: ["phone"],
    actionBy: actorId,
    today: todayBd()
  }).catch(() => undefined);
  await q("UPDATE all_employees SET phone = ? WHERE id = ?", [phone, Number(emp.id)]);
  clearEmployeeDirectoryCache();
}

// Gives a SIM to an employee. `from` is who must still hold it (null = in
// stock): if that changed meanwhile, nothing happens and it returns false.
async function giveSim(q: Q, sim: any, emp: any, from: any | null, actorId: number | null): Promise<boolean> {
  const oldLimit = money(sim.limit_amount);
  let limit = oldLimit;
  if (sim.limit_source !== "custom") {
    const t = await typeLimitOf(q, emp.employment_category);
    if (t == null) throw new Error(`No limit is set for ${emp.employment_category ? `"${emp.employment_category}"` : "this employee's type"} and no default limit either — set one under Limits.`);
    limit = t;
  }
  const r: any = await q(
    `UPDATE mobile_sims SET employee_id = ?, limit_amount = ? WHERE id = ? AND status = 'active' AND ${from ? "employee_id = ?" : "employee_id IS NULL"}`,
    from ? [Number(emp.id), limit, sim.id, Number(from.id)] : [Number(emp.id), limit, sim.id]
  );
  if (!Number(r?.affectedRows)) return false;
  await recordSimHolder(q, Number(sim.id), { id: Number(emp.id), name: emp.name }, sim.duty_location || null);
  await logSim(q, Number(sim.id), "assigned", `Given to ${emp.name}${from ? ` (was ${from.name})` : ""}.`, actorId);
  if (limit !== oldLimit)
    await logSim(q, Number(sim.id), "limit", `Limit ৳${oldLimit} → ৳${limit} (employee type limit).`, actorId, { old_limit: oldLimit, new_limit: limit, change_kind: "type" });
  if (emp.user_id)
    await createAlert(q, {
      userId: Number(emp.user_id),
      type: "mobile_bill",
      title: "Company SIM Given to You",
      message: `${sim.phone_number} (${sim.operator}) is now yours, with a monthly limit of ৳${limit}.`,
      relatedType: "mobile_sim",
      relatedId: Number(sim.id)
    }).catch(() => {});
  return true;
}

// Takes a SIM back into stock ("Not given to anyone") from the person who must
// still hold it, as clearing Employee in the SIM's form does: holder history,
// limit, activity log and their Contact No. follow. False when they no longer
// hold it (someone else changed it meanwhile).
export async function takeBackSim(q: Q, sim: any, holder: any, actorId: number | null): Promise<boolean> {
  const oldLimit = money(sim.limit_amount);
  const limit = sim.limit_source === "custom" ? oldLimit : (await typeLimitOf(q, null)) ?? 0;
  const r: any = await q("UPDATE mobile_sims SET employee_id = NULL, limit_amount = ? WHERE id = ? AND employee_id = ?", [limit, Number(sim.id), Number(holder.id)]);
  if (!Number(r?.affectedRows)) return false;
  await recordSimHolder(q, Number(sim.id), null, sim.duty_location || null);
  await syncContactFromSim(
    q,
    { phone: sim.phone_number, employeeId: Number(holder.id) },
    { phone: sim.phone_number, employeeId: null, active: sim.status === "active" },
    actorId
  );
  await logSim(q, Number(sim.id), "assigned", `Taken back from ${holder.name}.`, actorId);
  if (limit !== oldLimit)
    await logSim(q, Number(sim.id), "limit", `Limit ৳${oldLimit} → ৳${limit} (employee type limit).`, actorId, { old_limit: oldLimit, new_limit: limit, change_kind: "type" });
  return true;
}

// Another active employee with the same Contact No.: whose SIM it is, isn't known.
async function sharedWith(q: Q, phone: string, employeeId: number | null): Promise<any | null> {
  const rows: any[] = (await q("SELECT id, name, employee_id, phone, is_active FROM all_employees WHERE phone IS NOT NULL AND phone <> ''")) || [];
  return rows.find((e) => isActive(e) && Number(e.id) !== employeeId && normalizeMobile(e.phone) === phone) || null;
}

export interface ContactSimStatus {
  state: "empty" | "invalid" | "none" | "stock" | "theirs" | "other" | "off" | "shared";
  operator: string | null;
  holder: string | null;
  // Their active SIMs with another number than this one.
  their_sims: string[];
}

// Shown under Contact No. in the employee form.
export async function contactSimStatus(q: Q, raw: any, employeeId: number | null): Promise<ContactSimStatus | null> {
  const any1: any[] = (await q("SELECT id FROM mobile_sims LIMIT 1")) || [];
  if (!any1.length) return null; // SIM Management isn't used here
  const phone = normalizeMobile(raw);
  const mine: any[] = employeeId ? (await q("SELECT phone_number FROM mobile_sims WHERE employee_id = ? AND status = 'active' ORDER BY phone_number", [employeeId])) || [] : [];
  const out: ContactSimStatus = { state: "empty", operator: null, holder: null, their_sims: mine.map((s) => String(s.phone_number)).filter((n) => n !== phone) };
  if (!String(raw ?? "").trim()) return out;
  if (!phone) return { ...out, state: "invalid" };
  const sim = await simOf(q, phone);
  if (!sim) return { ...out, state: "none" };
  out.operator = sim.operator;
  if (sim.employee_id && Number(sim.employee_id) === employeeId) return { ...out, state: sim.status === "active" ? "theirs" : "off" };
  if (sim.employee_id) {
    const h = await employeeOf(q, sim.employee_id);
    return { ...out, state: "other", holder: h ? [h.name, h.employee_id].filter(Boolean).join(" · ") : "someone else" };
  }
  if (sim.status !== "active") return { ...out, state: "off" };
  const twin = await sharedWith(q, phone, employeeId);
  if (twin) return { ...out, state: "shared", holder: [twin.name, twin.employee_id].filter(Boolean).join(" · ") };
  return { ...out, state: "stock" };
}

// The SIMs that saving would give (contactSimStatus "stock"): turned on, with nobody, and not another active
// employee's Contact No. Offered under Contact No. to those with the layer "emp_sim_pick".
export async function simsInStock(q: Q, employeeId: number | null): Promise<{ phone: string; operator: string; type: string }[]> {
  const sims: any[] = (await q("SELECT phone_number, operator, sim_type FROM mobile_sims WHERE employee_id IS NULL AND status = 'active' ORDER BY phone_number")) || [];
  if (!sims.length) return [];
  const people: any[] = (await q("SELECT id, phone, is_active FROM all_employees WHERE phone IS NOT NULL AND phone <> ''")) || [];
  const taken = new Set(people.filter((e) => isActive(e) && Number(e.id) !== employeeId).map((e) => normalizeMobile(e.phone)));
  return sims.filter((s) => !taken.has(String(s.phone_number))).map((s) => ({ phone: String(s.phone_number), operator: String(s.operator || ""), type: String(s.sim_type || "") }));
}

// After an employee is saved: their Contact No. is a SIM in stock -> theirs.
// Returns the number given, or null. Never fails the save itself.
export async function linkContactToSim(q: Q, employeeId: number, actorId: number | null): Promise<string | null> {
  try {
    const emp = await employeeOf(q, employeeId);
    const phone = emp && isActive(emp) ? normalizeMobile(emp.phone) : null;
    if (!phone) return null;
    const sim = await simOf(q, phone);
    if (!sim || sim.employee_id || sim.status !== "active") return null;
    if (await sharedWith(q, phone, employeeId)) return null;
    const mine: any[] = (await q("SELECT id FROM mobile_sims WHERE employee_id = ? AND status = 'active' LIMIT 1", [employeeId])) || [];
    if (mine.length) return null;
    return (await giveSim(q, sim, emp, null, actorId)) ? phone : null;
  } catch (err: any) {
    console.warn("⚠️ Could not link Contact No. to its SIM: " + err.message);
    return null;
  }
}

// After a SIM is added or edited: who had it / who has it now, and their Contact No.
export async function syncContactFromSim(
  q: Q,
  before: { phone: string; employeeId: number | null } | null,
  after: { phone: string; employeeId: number | null; active: boolean },
  actorId: number | null
): Promise<void> {
  try {
    if (before?.employeeId && (before.employeeId !== after.employeeId || before.phone !== after.phone)) {
      const old = await employeeOf(q, before.employeeId);
      if (old && normalizeMobile(old.phone) === before.phone) {
        let next: string | null = after.phone;
        if (before.employeeId !== after.employeeId) {
          const rest: any[] = (await q("SELECT phone_number FROM mobile_sims WHERE employee_id = ? AND status = 'active' ORDER BY phone_number LIMIT 1", [before.employeeId])) || [];
          next = rest[0]?.phone_number || null;
        }
        await setContactNo(q, old, next, actorId);
      }
    }
    if (after.employeeId && after.active) {
      const emp = await employeeOf(q, after.employeeId);
      if (emp && !String(emp.phone ?? "").trim()) await setContactNo(q, emp, after.phone, actorId);
    }
  } catch (err: any) {
    console.warn("⚠️ Could not update Contact No. from the SIM: " + err.message);
  }
}

// ---- SIMs -> Match with Employees ------------------------------------------
// new     Contact No. not in the SIM list               -> add it as their SIM
// give    their Contact No. is a SIM in stock           -> give it to them
// fill    they hold a SIM, Contact No. is empty         -> write the number
// differ  they hold a SIM, Contact No. is another number   \ HR decides,
// other   their Contact No. is a SIM someone else holds    / row by row
export type MatchStatus = "new" | "give" | "fill" | "differ" | "other" | "already" | "shared" | "invalid" | "no_limit";
const BULK: MatchStatus[] = ["new", "give", "fill"];

export async function matchRows(q: Q): Promise<any[]> {
  const [emps, sims, pols]: any[] = await Promise.all([
    q("SELECT id, employee_id, name, department, branch, employment_category, phone, is_active, user_id FROM all_employees"),
    q("SELECT * FROM mobile_sims"),
    q("SELECT employee_type, limit_amount FROM mobile_limit_policies")
  ]);
  const limitOf = (type: any): number | null => {
    const hit = (key(type) && (pols || []).find((p: any) => key(p.employee_type) === key(type))) || (pols || []).find((p: any) => !key(p.employee_type));
    return hit ? money(hit.limit_amount) : null;
  };
  const byId = new Map<number, any>((emps || []).map((e: any) => [Number(e.id), e]));
  const byPhone = new Map<string, any>((sims || []).map((s: any) => [String(s.phone_number), s]));
  const held = new Map<number, any[]>();
  for (const s of sims || []) {
    if (!s.employee_id || s.status !== "active") continue;
    const k = Number(s.employee_id);
    held.set(k, [...(held.get(k) || []), s]);
  }
  const people = (emps || []).filter(isActive).map((e: any) => ({ e, raw: String(e.phone ?? "").trim(), phone: normalizeMobile(e.phone) }));
  const count = new Map<string, number>();
  for (const p of people) if (p.phone) count.set(p.phone, (count.get(p.phone) || 0) + 1);
  const rows: any[] = [];
  for (const { e, raw, phone } of people) {
    const mine = (held.get(Number(e.id)) || []).map((s) => String(s.phone_number)).sort();
    if (!raw && !mine.length) continue;
    const sim = phone ? byPhone.get(phone) : null;
    const out: any = {
      employee_id: Number(e.id),
      employee_code: e.employee_id || null,
      name: e.name,
      department: e.department || null,
      phone_number: phone || raw || null,
      duty_location: sim?.duty_location || e.branch || null,
      operator: sim?.operator || (phone ? operatorOf(phone) : null),
      limit_amount: sim ? money(sim.limit_amount) : null,
      their_sims: mine
    };
    const add = (status: MatchStatus, note: string) => rows.push({ ...out, status, note });
    const type = e.employment_category ? `"${e.employment_category}"` : "their employee type";
    if (!raw) add("fill", `Contact No. is empty — ${mine[0]} will be written there`);
    else if (!phone) add("invalid", "Contact No. is not a mobile number (01XXXXXXXXX)");
    else if (sim && Number(sim.employee_id) === Number(e.id)) add("already", sim.status === "active" ? "Same in both places" : "Theirs, but the SIM is turned off");
    else if ((count.get(phone) || 0) > 1) add("shared", "The same Contact No. is on more than one employee — correct it in Employees");
    else if (sim?.employee_id) add("other", `The SIM list says ${byId.get(Number(sim.employee_id))?.name || "someone else"} has it`);
    else if (sim && sim.status !== "active") add("other", "This SIM is turned off in the SIM list");
    else if (mine.length) add("differ", `The SIM list says their SIM is ${mine.join(", ")}${sim ? `; ${phone} is in stock` : ""}`);
    else if (sim) {
      const lim = sim.limit_source === "custom" ? out.limit_amount : limitOf(e.employment_category);
      out.limit_amount = lim;
      if (lim == null) add("no_limit", `No limit for ${type} and no default — set one under Limits`);
      else add("give", "In stock — will be given to them");
    } else if (!out.operator) add("invalid", "Operator not known from the number");
    else {
      out.limit_amount = limitOf(e.employment_category);
      if (out.limit_amount == null) add("no_limit", `No limit for ${type} and no default — set one under Limits`);
      else add("new", "Not in the SIM list — will be added as their SIM");
    }
  }
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export const matchSummary = (rows: any[]) => {
  const s: Record<string, number> = { new: 0, give: 0, fill: 0, differ: 0, other: 0, already: 0, shared: 0, invalid: 0, no_limit: 0 };
  for (const r of rows) s[r.status]++;
  return s;
};

async function addSim(q: Q, r: any, actorId: number | null) {
  const limit = r.limit_amount;
  const ins: any = await q(
    "INSERT INTO mobile_sims (phone_number, operator, employee_id, duty_location, limit_amount, limit_source, status, created_by) VALUES (?, ?, ?, ?, ?, 'type', 'active', ?)",
    [r.phone_number, r.operator, r.employee_id, r.duty_location, limit, actorId]
  );
  await recordSimHolder(q, Number(ins.insertId), { id: r.employee_id, name: r.name }, r.duty_location);
  await logSim(q, Number(ins.insertId), "added", `From Employees (Contact No.) for ${r.name}, limit ৳${limit}.`, actorId, { old_limit: null, new_limit: money(limit), change_kind: "added" });
}

// Everything with one clear answer, for the statuses HR ticked.
export async function applyMatches(q: Q, wanted: string[], actorId: number | null): Promise<number> {
  const rows = (await matchRows(q)).filter((r) => BULK.includes(r.status) && wanted.includes(r.status));
  let done = 0;
  for (const r of rows) {
    if (r.status === "new") await addSim(q, r, actorId);
    else if (r.status === "fill") await setContactNo(q, await employeeOf(q, r.employee_id), r.their_sims[0], actorId);
    else if (!(await giveSim(q, await simOf(q, r.phone_number), await employeeOf(q, r.employee_id), null, actorId))) continue;
    done++;
  }
  return done;
}

// The SIMs they had before (their_sims) go back to stock.
async function takeBack(q: Q, r: any, actorId: number | null) {
  for (const n of r.their_sims as string[]) {
    const sim = await simOf(q, n);
    const u: any = await q("UPDATE mobile_sims SET employee_id = NULL WHERE id = ? AND employee_id = ?", [sim?.id ?? 0, r.employee_id]);
    if (!Number(u?.affectedRows)) continue;
    await recordSimHolder(q, Number(sim.id), null, sim.duty_location || null);
    await logSim(q, Number(sim.id), "assigned", `Taken back from ${r.name}.`, actorId);
  }
}

// One row HR decides: "use_sim" = the SIM list is right (Contact No. becomes
// their SIM's number), "use_contact" = the Contact No. is theirs too (that
// SIM becomes theirs as well), "replace" = only the Contact No. is theirs
// (they get that SIM, the one they had goes back to stock).
export async function resolveMatch(q: Q, employeeId: number, action: string, actorId: number | null): Promise<string | null> {
  const r = (await matchRows(q)).find((x) => x.employee_id === employeeId);
  if (!r || !["differ", "other"].includes(r.status)) return "This one has changed meanwhile — reload the list.";
  const emp = await employeeOf(q, employeeId);
  if (action === "use_sim") {
    await setContactNo(q, emp, r.their_sims[0] || null, actorId);
    return null;
  }
  if (action !== "use_contact" && !(action === "replace" && r.status === "differ")) return "action must be use_sim, use_contact or replace.";
  const sim = await simOf(q, r.phone_number);
  if (!sim) {
    if (!r.operator) return "Operator not known from the number.";
    r.limit_amount = await typeLimitOf(q, emp.employment_category);
    if (r.limit_amount == null) return "No limit is set for this employee's type and no default limit either — set one under Limits.";
    await addSim(q, r, actorId);
    if (action === "replace") await takeBack(q, r, actorId);
    return null;
  }
  if (sim.status !== "active") return "This SIM is turned off — turn it on under SIMs first.";
  const from = await employeeOf(q, sim.employee_id);
  if (!(await giveSim(q, sim, emp, from, actorId))) return "This one has changed meanwhile — reload the list.";
  if (action === "replace") await takeBack(q, r, actorId);
  return null;
}
