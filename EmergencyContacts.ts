/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> New / Edit -> Personal Contact: two emergency numbers. They are kept where HR Operations keeps them
// (hr_emp_family, is_emergency), so the Service Book, the gap list and the reports see the same people. The form shows
// the first two; more are added in the Service Book.

import { recordEmployeeEditHistory } from "./EmployeeTransferRoutes";

type Q = (sql: string, params?: any[]) => Promise<any>;
export interface EmergencyContact {
  id: number | null;
  name: string;
  relation: string;
  phone: string;
}
export const FORM_CONTACTS = 2;
// The Service Book needs a name: a number given without one gets this, and the form shows it as empty.
const noName = (i: number) => `Emergency contact ${i + 1}`;
const text = (v: any, max: number) => String(v ?? "").trim().slice(0, max);

export async function emergencyContactsOf(q: Q, employeeId: number): Promise<{ contacts: EmergencyContact[]; more: number }> {
  const rows: any[] = (await q("SELECT id, name, relation, phone FROM hr_emp_family WHERE employee_id = ? AND is_emergency = 1 ORDER BY id", [employeeId])) || [];
  return {
    contacts: rows.slice(0, FORM_CONTACTS).map((r) => ({ id: Number(r.id), name: /^Emergency contact \d$/.test(r.name) ? "" : r.name || "", relation: r.relation || "", phone: r.phone || "" })),
    more: Math.max(0, rows.length - FORM_CONTACTS)
  };
}

/** The contacts as sent by the form, or why they can't be saved. */
export function readEmergencyContacts(input: any): { contacts: EmergencyContact[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "Emergency contacts must be a list." };
  const contacts = input.slice(0, FORM_CONTACTS).map((c: any) => ({ id: Number(c?.id) || null, name: text(c?.name, 150), relation: text(c?.relation, 60), phone: text(c?.phone, 60) }));
  for (const [i, c] of contacts.entries()) {
    if (c.phone ? c.phone.replace(/\D/g, "").length < 6 : c.name || c.relation) return { error: `Emergency contact ${i + 1} needs a phone number.` };
  }
  return { contacts };
}

/** Saves them; an emptied one is taken off (a nominee or dependent stays in the family list). */
export async function saveEmergencyContacts(q: Q, employeeId: number, contacts: EmergencyContact[], actorId: number | null, today: string, logChange: boolean): Promise<void> {
  const rows: any[] = (await q("SELECT * FROM hr_emp_family WHERE employee_id = ? AND is_emergency = 1", [employeeId])) || [];
  const line = (c: any) => (c?.phone ? [c.name, c.relation, c.phone].filter(Boolean).join(" · ") : null);
  const before: Record<string, any> = {};
  const after: Record<string, any> = {};
  for (const [i, c] of contacts.entries()) {
    const had = c.id ? rows.find((r) => Number(r.id) === c.id) : null;
    const name = c.name || noName(i);
    before[`emergency_contact_${i + 1}`] = line(had);
    after[`emergency_contact_${i + 1}`] = c.phone ? line({ ...c, name }) : null;
    if (had && c.phone) await q("UPDATE hr_emp_family SET name = ?, relation = ?, phone = ? WHERE id = ?", [name, c.relation || null, c.phone, had.id]);
    else if (c.phone)
      await q("INSERT INTO hr_emp_family (employee_id, name, relation, phone, is_emergency, created_by) VALUES (?, ?, ?, ?, 1, ?)", [employeeId, name, c.relation || null, c.phone, actorId]);
    else if (had) {
      const more = Number(had.is_nominee) || Number(had.is_dependent) || had.nid || had.date_of_birth || had.address || had.occupation || had.remarks;
      await q(more ? "UPDATE hr_emp_family SET is_emergency = 0 WHERE id = ?" : "DELETE FROM hr_emp_family WHERE id = ?", [had.id]);
    }
  }
  if (logChange) await recordEmployeeEditHistory(q, { employeeId, before, after, trackedFields: Object.keys(after), actionBy: actorId, today });
}
