/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Quick replies (server: ChatQuickReplies.ts; the switch "Chat: quick replies" in Module Access): the list that opens
// when a message begins with "/", and the popup from the 📎 menu to use, add, change and delete them.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { confirmDialog } from '../../lib/confirmDialog';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { MailPopup as Popup, inputCls, labelCls, primaryBtn, ghostBtn } from '../mail/MailPopup';

export interface QuickReply {
  id: number;
  shortcut: string;
  message: string;
}
const NAME_MAX = 30;
const TEXT_MAX = 1000;

/** My own quick replies, and saving them. */
export function useQuickReplies(token: string, on: boolean) {
  const [items, setItems] = useState<QuickReply[]>([]);
  const call = useCallback(
    async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', id?: number, body?: { shortcut: string; message: string }) => {
      const r = await fetch(apiUrl(`/api/chat/me/quick-replies${id ? `/${id}` : ''}`), {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not save.');
      if (Array.isArray(d)) setItems(d);
    },
    [token]
  );
  const reload = useCallback(() => void (on && call('GET').catch(() => {})), [on, call]);
  useEffect(() => {
    if (on) reload();
    else setItems([]);
  }, [on, reload]);
  return { items, call, reload };
}

/** The list over the message box while the message is "/" or "/bud". Enter / Tab picks, ↑ ↓ move, Esc closes. */
export function useSlashReplies(on: boolean, items: QuickReply[], text: string, onPick: (message: string) => void) {
  const q = on ? /^\/([^\s/]*)$/.exec(text)?.[1].toLowerCase() : undefined;
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    setAt(0);
    // Typing on (or clearing the box) lets it open again.
    setClosedFor((c) => (c === text ? c : null));
  }, [text]);
  const found = useMemo(() => {
    if (q === undefined) return [];
    const begins = items.filter((r) => r.shortcut.toLowerCase().startsWith(q));
    return [...begins, ...items.filter((r) => !begins.includes(r) && (r.shortcut.toLowerCase().includes(q) || r.message.toLowerCase().includes(q)))];
  }, [items, q]);
  // Nothing saved yet: "/" alone says how to add one.
  const open = q !== undefined && closedFor !== text && (found.length > 0 || (!items.length && q === ''));
  const close = () => setClosedFor(text);
  useBackButtonClose(open, close);
  const onKey = (e: React.KeyboardEvent): boolean => {
    if (!open || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    const n = found.length;
    if (e.key === 'Escape') close();
    else if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    else if (n && (e.key === 'Enter' || e.key === 'Tab')) onPick(found[Math.min(at, n - 1)].message);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  return { open, found, at, onKey, close, onPick };
}

export const SlashReplyList: React.FC<{ s: ReturnType<typeof useSlashReplies>; onManage: () => void }> = ({ s, onManage }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise here, which React would take for a clean-up function.
    ref.current?.querySelector('[data-at="1"]')?.scrollIntoView({ block: 'nearest' });
  }, [s.at]);
  const latest = useRef(s.close);
  latest.current = s.close;
  useEffect(() => {
    if (!s.open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.('.chat-box')) latest.current();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [s.open]);
  if (!s.open) return null;
  return (
    <div ref={ref} className="chat-mention-list chat-scroll absolute bottom-full left-0 md:left-[92px] mb-2 bg-white solid-pop z-10" data-testid="quick-reply-list">
      <div className="flex items-center justify-between px-3 pt-1 pb-1.5 text-xs font-semibold text-slate-500">
        Quick replies
        <button type="button" onClick={onManage} className="py-1 hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }} data-testid="quick-reply-manage">
          {s.found.length ? 'Manage' : 'Add one'}
        </button>
      </div>
      {!s.found.length && <p className="px-3 pb-2 text-sm text-slate-500">Save a message you send often, then type / to use it.</p>}
      {s.found.map((r, i) => (
        <button
          key={r.id}
          type="button"
          data-testid="quick-reply-option"
          data-at={s.at === i ? '1' : undefined}
          // The message box keeps the cursor (and a phone its keyboard).
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => s.onPick(r.message)}
          className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-slate-100 text-left ${s.at === i ? 'md:bg-slate-100' : ''}`}
        >
          <span className="w-8 h-8 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0"><Zap className="w-4 h-4" /></span>
          <span className="min-w-0">
            <span className="block truncate text-[15px] md:text-sm font-semibold text-slate-900">/{r.shortcut}</span>
            <span className="block truncate text-[13px] text-slate-500">{r.message}</span>
          </span>
        </button>
      ))}
    </div>
  );
};

export const QuickRepliesPopup: React.FC<{
  items: QuickReply[];
  call: ReturnType<typeof useQuickReplies>['call'];
  onUse: (message: string) => void;
  onClose: () => void;
}> = ({ items, call, onUse, onClose }) => {
  // The one being written: a new one (id 0) or one being changed.
  const [edit, setEdit] = useState<QuickReply | null>(items.length ? null : { id: 0, shortcut: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (e: any) {
      setErr(e?.message === 'Failed to fetch' ? 'No connection. Try again.' : e?.message || 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      if (!edit) return;
      await call(edit.id ? 'PUT' : 'POST', edit.id || undefined, { shortcut: edit.shortcut, message: edit.message });
      setEdit(null);
    });
  const back = () => {
    setErr('');
    if (items.length) setEdit(null);
    else onClose();
  };
  return (
    <Popup
      title={edit ? (edit.id ? 'Change quick reply' : 'New quick reply') : 'Quick replies'}
      icon={<Zap className="w-4 h-4" />}
      size="md"
      onClose={onClose}
      footer={
        edit ? (
          <>
            <button type="button" className={ghostBtn} onClick={back}>Cancel</button>
            <button type="button" className={primaryBtn} disabled={busy || !edit.shortcut.replace(/^\/+/, '') || !edit.message.trim()} onClick={() => void save()} data-testid="quick-reply-save">Save</button>
          </>
        ) : (
          <button type="button" className={`${primaryBtn} inline-flex items-center gap-1.5`} onClick={() => { setErr(''); setEdit({ id: 0, shortcut: '', message: '' }); }} data-testid="quick-reply-new">
            <Plus className="w-4 h-4" /> New reply
          </button>
        )
      }
    >
      {edit ? (
        <div className="space-y-3 text-left">
          <div>
            <label className={labelCls} htmlFor="qr-name">Short name</label>
            <input
              id="qr-name"
              autoFocus
              value={`/${edit.shortcut}`}
              maxLength={NAME_MAX + 1}
              autoCapitalize="none"
              autoComplete="off"
              onChange={(e) => setEdit({ ...edit, shortcut: e.target.value.replace(/[\s/]/g, '') })}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="qr-text">Message</label>
            <textarea id="qr-text" rows={4} value={edit.message} maxLength={TEXT_MAX} onChange={(e) => setEdit({ ...edit, message: e.target.value })} className={inputCls} placeholder="What it should write" />
          </div>
        </div>
      ) : (
        <>
          <p className="text-[13px] text-slate-500 mb-2.5">Only you see these. Type <b>/</b> at the start of a message, or tap one here, to put it in the message box.</p>
          <div className="liquid-glass-inset rounded-[20px] divide-y divide-black/5 overflow-hidden">
            {items.map((r) => (
              <div key={r.id} className="flex items-center" data-testid="quick-reply-row">
                <button type="button" onClick={() => onUse(r.message)} className="flex-1 min-w-0 text-left pl-4 pr-2 py-2.5 hover:bg-black/5">
                  <span className="block text-sm font-semibold text-slate-900 truncate">/{r.shortcut}</span>
                  <span className="block text-[13px] text-slate-600 line-clamp-2 whitespace-pre-wrap break-words">{r.message}</span>
                </button>
                <button type="button" onClick={() => { setErr(''); setEdit(r); }} aria-label={`Change /${r.shortcut}`} title="Change" className="p-2.5 text-slate-500 hover:text-slate-900 shrink-0"><Pencil className="w-4 h-4" /></button>
                <button
                  type="button"
                  onClick={async () => {
                    if (await confirmDialog(`Delete the quick reply /${r.shortcut}?`, { tone: 'danger', confirmLabel: 'Delete' })) void run(() => call('DELETE', r.id));
                  }}
                  aria-label={`Delete /${r.shortcut}`}
                  title="Delete"
                  className="p-2.5 mr-1.5 text-slate-500 hover:text-rose-600 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            {!items.length && <p className="px-4 py-4 text-sm text-slate-500">No quick replies yet.</p>}
          </div>
        </>
      )}
      {err && <p className="mt-3 text-sm text-rose-600" role="alert">{err}</p>}
    </Popup>
  );
};
