/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Open chat -> ⋮ -> Export chat (server: ChatExport.ts; switch users.can_export_chat). All messages or chosen dates,
// with the photos and files (a ZIP) or without (one Excel sheet). The count under the choices is asked again after
// each change of date, so nobody starts a huge export unknowingly.

import React, { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { saveBlobCrossPlatform } from '../../lib/saveFile';
import { MailPopup, inputCls, labelCls, primaryBtn, ghostBtn } from '../mail/MailPopup';

interface Summary {
  messages: number;
  files: number;
  bytes: number | null;
  blockedMessages: string;
  blockedFiles: string;
}

// In the phone apps the file passes through memory on its way to Downloads: keep it to a size a phone manages.
const PHONE_MAX = 100 * 1024 * 1024;
const inPhoneApp = () => !!(window as any).Capacitor?.isNativePlatform?.() || !!(window as any).ChatHeadBridge;

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const n = (x: number, one: string) => `${x.toLocaleString('en-US')} ${one}${x === 1 ? '' : 's'}`;
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : b < 10 * 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024 / 1024).toLocaleString('en-US')} MB`);

const Choice: React.FC<{ name: string; checked: boolean; disabled: boolean; onPick: () => void; label: string; hint?: string }> = ({ name, checked, disabled, onPick, label, hint }) => (
  <label className="flex items-start gap-3 py-2 cursor-pointer">
    <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onPick} className="mt-0.5 w-4 h-4 accent-orange-600 shrink-0" />
    <span className="min-w-0">
      <span className="block text-sm text-slate-800">{label}</span>
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
    </span>
  </label>
);

export const ChatExportPopup: React.FC<{ token: string; roomId: number; roomName: string; onClose: () => void }> = ({ token, roomId, roomName, onClose }) => {
  const today = new Date();
  const [range, setRange] = useState<'all' | 'dates'>('dates');
  const [from, setFrom] = useState(day(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(day(today));
  const [withFiles, setWithFiles] = useState(true);
  const [sum, setSum] = useState<Summary | null>(null);
  const [err, setErr] = useState('');
  // null = not exporting; 0 = being made; above that, the part downloaded.
  const [part, setPart] = useState<number | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const dateProblem = range === 'dates' ? (!from || !to ? 'Choose both dates.' : from > to ? 'The From date is after the To date.' : '') : '';
  const query = range === 'dates' ? `from=${from}&to=${to}` : '';
  useEffect(() => {
    setSum(null);
    setErr('');
    if (dateProblem) return;
    const c = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(apiUrl(`/api/chat/rooms/${roomId}/export/summary?${query}`), { headers: { Authorization: `Bearer ${token}` }, signal: c.signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Could not count the messages.');
        setSum(j);
      } catch (e: any) {
        if (!c.signal.aborted) setErr(e.message);
      }
    }, 250);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [token, roomId, query, dateProblem]);

  const blocked = !sum
    ? ''
    : withFiles
      ? sum.blockedFiles || (inPhoneApp() && Number(sum.bytes) > PHONE_MAX ? `This is ${size(Number(sum.bytes))}. In the phone app up to ${size(PHONE_MAX)} can be saved: choose fewer days, or export it on a computer.` : '')
      : sum.blockedMessages;
  const busy = part !== null;
  const note =
    err ||
    dateProblem ||
    blocked ||
    (busy
      ? part
        ? `Downloading, ${Math.round(part * 100)}%`
        : 'Preparing…'
      : !sum
        ? 'Counting…'
        : !sum.messages
          ? 'No messages in these dates.'
          : [n(sum.messages, 'message'), withFiles && n(sum.files, 'file'), withFiles && !!sum.bytes && `about ${size(sum.bytes)}`].filter(Boolean).join(', '));

  const run = async () => {
    setErr('');
    setPart(0);
    const c = new AbortController();
    stop.current = c;
    try {
      const r = await fetch(apiUrl(`/api/chat/rooms/${roomId}/export?${query}${withFiles ? '&files=1' : ''}`), { headers: { Authorization: `Bearer ${token}` }, signal: c.signal });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not export this chat.');
      const type = r.headers.get('Content-Type') || '';
      const encoded = (r.headers.get('Content-Disposition') || '').split("filename*=UTF-8''")[1];
      const name = encoded ? decodeURIComponent(encoded) : `chat-export.${withFiles ? 'zip' : 'xlsx'}`;
      const total = Number(r.headers.get('Content-Length') || 0);
      let blob: Blob;
      if (r.body && total > 5 * 1024 * 1024) {
        const reader = r.body.getReader();
        const parts: Blob[] = [];
        let held: Uint8Array[] = [];
        let got = 0;
        let since = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          held.push(value);
          got += value.length;
          since += value.length;
          // Into a Blob now and then: the browser may keep that on disk instead of in memory.
          if (since > 16 * 1024 * 1024) {
            parts.push(new Blob(held as BlobPart[]));
            held = [];
            since = 0;
          }
          setPart(Math.min(got / total, 1));
        }
        if (got < total) throw new Error('The download was cut off. Try again.');
        blob = new Blob([...parts, ...(held as BlobPart[])], { type });
      } else blob = await r.blob();
      await saveBlobCrossPlatform(blob, name);
      onClose();
    } catch (e: any) {
      if (c.signal.aborted) return;
      setErr(e instanceof TypeError ? 'The download was cut off. Try again.' : e.message);
      setPart(null);
    }
  };

  return (
    <MailPopup
      size="md"
      title={
        <span className="min-w-0">
          <span className="block">Export chat</span>
          <span className="block truncate text-xs font-normal text-slate-500">{roomName}</span>
        </span>
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryBtn} disabled={busy || !sum?.messages || !!blocked || !!dateProblem} onClick={() => void run()} data-testid="chat-export-go">
            <Download className="w-4 h-4" /> Export
          </button>
        </>
      }
    >
      <p className="text-xs font-semibold text-slate-600">Date range</p>
      <Choice name="chat-export-range" checked={range === 'all'} disabled={busy} onPick={() => setRange('all')} label="All messages" />
      <Choice name="chat-export-range" checked={range === 'dates'} disabled={busy} onPick={() => setRange('dates')} label="Custom date range" />
      {range === 'dates' && (
        <div className="pl-7 pb-2 grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <label className={labelCls} htmlFor="chat-export-from">
              From
            </label>
            <input id="chat-export-from" type="date" value={from} max={to || undefined} disabled={busy} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
          </div>
          <div className="min-w-0">
            <label className={labelCls} htmlFor="chat-export-to">
              To
            </label>
            <input id="chat-export-to" type="date" value={to} min={from || undefined} disabled={busy} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          </div>
        </div>
      )}
      <div className="my-2 h-px bg-slate-200/70" />
      <p className="text-xs font-semibold text-slate-600">What to include</p>
      <Choice name="chat-export-what" checked={withFiles} disabled={busy} onPick={() => setWithFiles(true)} label="Messages, photos and files" hint="A ZIP with an Excel sheet and a folder of files" />
      <Choice name="chat-export-what" checked={!withFiles} disabled={busy} onPick={() => setWithFiles(false)} label="Messages only" hint="One Excel sheet" />
      <p role="status" className={`liquid-glass-inset rounded-2xl px-3 py-2.5 mt-3 text-sm ${err || dateProblem || blocked ? 'text-rose-700' : 'text-slate-700'}`} data-testid="chat-export-note">
        {note}
      </p>
    </MailPopup>
  );
};
