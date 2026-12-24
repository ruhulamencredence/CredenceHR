/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Medical certificate / prescription on a Leave Application (24 Dec 2026).
// Leave Manage -> Leave Policies says per Leave Type whether one is asked for
// (off / optional / required from N days, with or without "I'll add it
// later"). The files live in leave_application_files, never on
// leave_applications itself, so its many SELECT * don't carry them.

export const MAX_LEAVE_FILES = 3;
export const MAX_LEAVE_FILE_BYTES = 5 * 1024 * 1024;

export type MedicalFileMode = "off" | "optional" | "required";
export interface MedicalFilePolicy {
  medical_file_mode: MedicalFileMode;
  medical_file_min_days: number;
  medical_file_allow_later: boolean;
}
export const DEFAULT_MEDICAL_FILE_POLICY: MedicalFilePolicy = { medical_file_mode: "off", medical_file_min_days: 3, medical_file_allow_later: true };

export const medicalFileNeeded = (p: MedicalFilePolicy, dayCount: number) => p.medical_file_mode === "required" && dayCount >= p.medical_file_min_days;

export interface LeaveFile {
  name: string;
  mime: string;
  buffer: Buffer;
}

// What the bytes say it is — never the type the sender claims (an SVG or
// HTML page called "image/png" must not be stored and shown).
function sniff(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.subarray(0, 1024).toString("latin1").includes("%PDF-")) return "application/pdf";
  return null;
}

export function parseLeaveFiles(raw: any, alreadyThere = 0): { files: LeaveFile[]; error?: string } {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length + alreadyThere > MAX_LEAVE_FILES) return { files: [], error: `At most ${MAX_LEAVE_FILES} files can be added.` };
  const files: LeaveFile[] = [];
  for (const f of list) {
    if (!f || typeof f.file_base64 !== "string") return { files: [], error: "The file could not be read. Choose it again." };
    const buffer = Buffer.from(f.file_base64.replace(/^data:[^,]*,/, ""), "base64");
    if (!buffer.length) return { files: [], error: "The file is empty. Choose it again." };
    if (buffer.length > MAX_LEAVE_FILE_BYTES) return { files: [], error: "Each file must be 5 MB or smaller." };
    const mime = sniff(buffer);
    if (!mime) return { files: [], error: "The file must be a photo (JPG, PNG) or a PDF." };
    files.push({ name: String(f.file_name || "Medical file").replace(/[\r\n]/g, " ").slice(0, 255), mime, buffer });
  }
  return { files };
}

export async function saveLeaveFiles(queryDB: (sql: string, params?: any[]) => Promise<any>, leaveId: number, userId: number, files: LeaveFile[]) {
  for (const f of files) {
    await queryDB("INSERT INTO leave_application_files (leave_application_id, file_name, file_mimetype, file_data, uploaded_by) VALUES (?, ?, ?, ?, ?)", [leaveId, f.name, f.mime, f.buffer, userId]);
  }
}
