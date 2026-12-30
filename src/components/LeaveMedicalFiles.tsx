/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Medical certificate / prescription on a Leave Application (24 Dec 2026):
// the field in the New Leave form, and the card in a sent application's
// details where a file is opened or added later. Whether it is asked for is
// set per Leave Type in Leave Manage -> Leave Policies (leaveFiles.ts).

import React, { useEffect, useRef, useState } from 'react';
import { Camera, FileText, Paperclip, Upload, X } from 'lucide-react';
import { LeaveApplication } from '../types';
import { apiUrl } from '../lib/api';
import { compressChatPhoto, SMALL_PHOTO } from '../lib/imageCompress';
import { openAttachment } from '../lib/openAttachment';
import { useIsPhone } from '../lib/useScrolling';
import { Spinner } from './Spinner';

export const MAX_LEAVE_FILES = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

export interface PickedLeaveFile {
  key: string;
  name: string;
  size: number;
  base64: string;
  // A small preview of a photo (object URL).
  preview: string | null;
}

export const leaveFilesBody = (files: PickedLeaveFile[]) => files.map((f) => ({ file_name: f.name, file_base64: f.base64 }));

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('The file could not be read. Choose it again.'));
    r.readAsDataURL(blob);
  });

// A phone photo is 3-8 MB: made smaller here first, so it fits in 5 MB.
async function readPicked(list: File[]): Promise<PickedLeaveFile[]> {
  const out: PickedLeaveFile[] = [];
  for (const file of list) {
    if (!ACCEPT.split(',').includes(file.type)) throw new Error(`"${file.name}" is not a photo (JPG, PNG) or a PDF.`);
    const small = await compressChatPhoto(file, file.name, SMALL_PHOTO);
    const blob = small?.blob || file;
    if (blob.size > MAX_BYTES) throw new Error(`"${file.name}" is bigger than 5 MB.`);
    out.push({
      key: `${Date.now()}-${Math.random()}`,
      name: small?.filename || file.name,
      size: blob.size,
      base64: await toBase64(blob),
      preview: file.type.startsWith('image/') ? URL.createObjectURL(blob) : null
    });
  }
  return out;
}

// "Take photo" (phone) and "Choose file".
const PickButtons: React.FC<{ room: number; busy?: boolean; onPicked: (files: PickedLeaveFile[]) => void; onError: (m: string) => void }> = ({ room, busy, onPicked, onError }) => {
  const isPhone = useIsPhone();
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const picked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files || []) as File[];
    e.target.value = '';
    if (!list.length) return;
    if (list.length > room) return onError(`At most ${MAX_LEAVE_FILES} files can be added.`);
    setReading(true);
    onError('');
    try {
      onPicked(await readPicked(list));
    } catch (err: any) {
      onError(err.message || 'The file could not be read. Choose it again.');
    } finally {
      setReading(false);
    }
  };
  const off = busy || reading;
  const cls =
    'flex-1 sm:flex-none flex items-center justify-center gap-1.5 h-[38px] px-4 bg-white border border-slate-200 text-slate-700 font-semibold rounded-xl shadow-sm text-sm whitespace-nowrap disabled:opacity-50';
  return (
    <span className="flex gap-2 w-full sm:w-auto">
      {isPhone && (
        <button type="button" className={cls} disabled={off} onClick={() => cameraRef.current?.click()}>
          <Camera className="w-4 h-4" /> Take photo
        </button>
      )}
      <button type="button" className={cls} disabled={off} onClick={() => fileRef.current?.click()}>
        {off ? <Spinner size={16} /> : <Upload className="w-4 h-4" />} Choose file
      </button>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={picked} aria-label="Take a photo of the medical file" />
      <input ref={fileRef} type="file" accept={ACCEPT} multiple={room > 1} className="hidden" onChange={picked} data-testid="leave-medical-file" aria-label="Choose a medical file" />
    </span>
  );
};

export const LeaveMedicalField: React.FC<{
  typeLabel: string;
  needed: boolean;
  minDays: number;
  allowLater: boolean;
  files: PickedLeaveFile[];
  onFiles: (files: PickedLeaveFile[]) => void;
  later: boolean;
  onLater: (v: boolean) => void;
  disabled?: boolean;
}> = ({ typeLabel, needed, minDays, allowLater, files, onFiles, later, onLater, disabled }) => {
  const [error, setError] = useState('');
  const latest = useRef(files);
  latest.current = files;
  useEffect(() => () => latest.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);
  const room = MAX_LEAVE_FILES - files.length;
  const buttons = <PickButtons room={room} busy={disabled} onPicked={(f) => { onFiles([...files, ...f]); onLater(false); }} onError={setError} />;
  return (
    <div data-testid="leave-medical">
      <p className="text-[11px] font-semibold text-slate-500 mb-1">
        Medical certificate / prescription {needed ? <span className="text-rose-500">*</span> : <span className="font-normal">(optional)</span>}
      </p>
      {files.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-blue-200 bg-blue-50/40 p-3 flex flex-wrap items-center gap-3">
          <Paperclip className="w-5 h-5 text-blue-600 shrink-0" aria-hidden="true" />
          <span className="flex-1 min-w-[170px] text-sm text-slate-700">Photo or PDF, up to 5 MB</span>
          {buttons}
        </div>
      ) : (
        <div className="space-y-2">
          {files.map((f) => (
            <div key={f.key} className="flex items-center gap-3 rounded-2xl bg-white border border-slate-200 p-2.5">
              {f.preview ? (
                <img src={f.preview} alt="" className="w-10 h-12 rounded-lg object-cover border border-slate-200 shrink-0" />
              ) : (
                <span className="w-10 h-12 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                  <FileText className="w-5 h-5 text-slate-500" />
                </span>
              )}
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-slate-900 truncate">{f.name}</span>
                <span className="block text-xs text-slate-500">{sizeText(f.size)} · Added</span>
              </span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  if (f.preview) URL.revokeObjectURL(f.preview);
                  onFiles(files.filter((x) => x.key !== f.key));
                }}
                className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-600 shrink-0"
                aria-label={`Remove ${f.name}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
          {room > 0 && buttons}
          <p className="text-[11px] text-slate-500">Photo or PDF, up to 5 MB. Up to {MAX_LEAVE_FILES} files.</p>
        </div>
      )}
      {error && <p className="text-[11px] text-rose-600 mt-1.5">{error}</p>}
      {needed && files.length === 0 && (
        <>
          <p className="text-[11px] text-amber-600 mt-1.5">
            {typeLabel} of {minDays} day{minDays === 1 ? '' : 's'} or more needs a medical file.
          </p>
          {allowLater && (
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 mt-1.5 cursor-pointer">
              <input type="checkbox" checked={later} disabled={disabled} onChange={(e) => onLater(e.target.checked)} className="w-3.5 h-3.5 rounded accent-blue-600" />
              I don't have it yet, I'll add it later
            </label>
          )}
        </>
      )}
    </div>
  );
};

// In a sent application's details: the files, "Not added yet", and adding one.
export const LeaveMedicalCard: React.FC<{ token: string; app: LeaveApplication; onChanged: () => void }> = ({ token, app, onChanged }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const files = app.medical_files || [];
  if (!files.length && !app.medical_file_can_add) return null;
  const send = async (picked: PickedLeaveFile[]) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/leave-applications/${app.id}/medical-files`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ medical_files: leaveFilesBody(picked) })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'The file could not be added.');
      onChanged();
    } catch (err: any) {
      setError(err.message || 'The file could not be added.');
    } finally {
      picked.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 rounded-2xl bg-white border border-slate-200 p-3" data-testid="leave-medical-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-900">Medical file</span>
        {!files.length && (
          <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${app.medical_file_later ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
            {app.medical_file_later ? 'Not added yet' : 'Optional'}
          </span>
        )}
      </div>
      {files.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => openAttachment(token, `/api/leave-applications/${app.id}/medical-files/${f.id}`, f.name)}
          className="mt-2 w-full flex items-center gap-2 text-left text-sm text-blue-700 min-h-[32px]"
        >
          <Paperclip className="w-4 h-4 shrink-0" /> <span className="truncate">{f.name}</span>
        </button>
      ))}
      {app.medical_file_can_add && (
        <>
          <p className="text-xs text-slate-500 mt-1 mb-2.5">{files.length ? 'You can add another page.' : 'Add the certificate or prescription when you have it.'}</p>
          <PickButtons room={MAX_LEAVE_FILES - files.length} busy={busy} onPicked={(f) => void send(f)} onError={setError} />
        </>
      )}
      {error && <p className="text-[11px] text-rose-600 mt-2">{error}</p>}
    </div>
  );
};
