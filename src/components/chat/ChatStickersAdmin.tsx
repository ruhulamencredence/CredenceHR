/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> MIS -> Chat Reports -> Stickers (explicit layer "manage_stickers"): the office's own Chat stickers. Add
// one from a PNG / WebP, turn one on or off. One that is off can't be sent; it stays in the chats it was sent in.
import React, { useCallback, useEffect, useState } from 'react';
import { ImagePlus, Loader2, Plus } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { MailPopup as Popup, ghostBtn, inputCls, labelCls, primaryBtn } from '../mail/MailPopup';
import { StickerImage } from './StickerImage';

interface Row {
  id: number;
  name: string;
  words: string;
  enabled: boolean;
  sent_count: number;
  by_name: string | null;
}

export const ChatStickersAdmin: React.FC<{ token: string }> = ({ token }) => {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/chat-reports/stickers'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not load the stickers.');
      setRows(d.stickers);
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }, [token]);
  useEffect(() => void load(), [load]);
  const turn = async (r: Row) => {
    setBusy(r.id);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat-reports/stickers/${r.id}`), { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ enabled: !r.enabled }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not change it. Try again.');
      setRows((all) => all && all.map((x) => (x.id === r.id ? { ...x, enabled: !r.enabled } : x)));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4" data-testid="chat-stickers-admin">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-lg font-semibold text-slate-900">Office stickers</h2>
          <p className="text-xs text-slate-500 mt-0.5">Everyone with Chat can send these. Turning one off keeps it in the chats where it was sent.</p>
        </div>
        <button type="button" onClick={() => setAdding(true)} data-testid="sticker-add" className="inline-flex items-center gap-1.5 h-[38px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" /> Add sticker
        </button>
      </div>
      {error && <div className="text-sm px-3 py-2 rounded-xl bg-rose-50 text-rose-700" role="alert">{error}</div>}
      {!rows ? (
        !error && <div className="py-10 text-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
      ) : rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-400">No stickers yet.</div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {rows.map((r) => (
            <div key={r.id} data-testid="sticker-card" className="bg-white border border-slate-200 rounded-2xl p-3.5">
              <div className={`h-24 flex items-center justify-center ${r.enabled ? '' : 'opacity-40'}`}>
                <StickerImage token={token} id={r.id} name={r.name} className="w-24 h-24" />
              </div>
              <div className="mt-2 flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-900 truncate" title={r.name}>{r.name}</div>
                  <div className="text-[11px] text-slate-500 truncate" title={r.by_name || undefined}>
                    {r.enabled ? `Sent ${r.sent_count} ${r.sent_count === 1 ? 'time' : 'times'}` : 'Off'}
                    {r.by_name ? ` · ${r.by_name}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`${r.name}: ${r.enabled ? 'on' : 'off'}`}
                  disabled={busy === r.id}
                  onClick={() => void turn(r)}
                  className={`w-9 h-5 rounded-full shrink-0 relative transition-colors disabled:opacity-60 ${r.enabled ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${r.enabled ? 'left-[18px]' : 'left-0.5'}`} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {adding && <AddSticker token={token} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); void load(); }} />}
    </div>
  );
};

const AddSticker: React.FC<{ token: string; onClose: () => void; onAdded: () => void }> = ({ token, onClose, onAdded }) => {
  const [file, setFile] = useState<{ name: string; url: string } | null>(null);
  const [name, setName] = useState('');
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = (f?: File) => {
    if (!f) return;
    if (!['image/png', 'image/webp'].includes(f.type)) return setError('Use a PNG or WebP picture.');
    if (f.size > 1024 * 1024) return setError('The picture must be 1 MB or less.');
    setError('');
    const r = new FileReader();
    r.onload = () => setFile({ name: f.name, url: String(r.result) });
    r.onerror = () => setError('This picture could not be read. Choose it again.');
    r.readAsDataURL(f);
  };
  const save = async () => {
    if (!file) return setError('Choose a picture.');
    if (!name.trim()) return setError('Give the sticker a name.');
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/chat-reports/stickers'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ name, words, image_base64: file.url.split(',')[1] }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not add it. Try again.');
      onAdded();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="Add sticker"
      size="md"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={ghostBtn}>Cancel</button>
          <button type="button" onClick={() => void save()} disabled={busy} data-testid="sticker-save" className={primaryBtn}>
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Add sticker
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="liquid-glass-inset rounded-[24px] p-3.5 flex items-center gap-4 cursor-pointer">
          <span className="w-24 h-24 shrink-0 flex items-center justify-center">
            {file ? <img src={file.url} alt="" className="w-full h-full object-contain" /> : <ImagePlus className="w-9 h-9 text-slate-400" />}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-900 truncate">{file?.name || 'Choose a picture'}</span>
            <span className="block text-xs text-slate-500 mt-0.5">PNG or WebP, up to 1 MB. A see-through background looks best.</span>
            <span className="inline-flex items-center h-8 px-3 mt-2 rounded-xl bg-white border border-slate-200 text-[13px] font-semibold text-slate-700">{file ? 'Change picture' : 'Choose picture'}</span>
          </span>
          <input type="file" accept="image/png,image/webp" className="sr-only" data-testid="sticker-file" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        <label className="block">
          <span className={labelCls}>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className={inputCls} data-testid="sticker-name" />
        </label>
        <label className="block">
          <span className={labelCls}>Search words (English or Bangla)</span>
          <input value={words} onChange={(e) => setWords(e.target.value)} maxLength={300} className={inputCls} data-testid="sticker-words" />
        </label>
        {error && <div className="text-sm px-3 py-2 rounded-xl bg-rose-50 text-rose-700" role="alert">{error}</div>}
      </div>
    </Popup>
  );
};
