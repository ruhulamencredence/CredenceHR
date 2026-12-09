/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Undo send (9 Dec 2026). Credence Mail's Send closes the window at once:
// the mail waits in the Outbox for UNDO_SECONDS (MailRoutes.ts /api/mail/send
// undoSeconds) and this small card at the bottom says "Sending… Undo".
// Undo = the Outbox's cancel-send, and the mail opens again to change it.
// After that the server sends it in the background, and the card follows it
// over the socket (mail:sent / mail:send-retry / mail:send-failed) — with a
// check of the mail itself every few seconds in case the socket is down.
// The person carries on meanwhile, anywhere in the app.

import React, { useEffect, useRef, useState } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { CheckCircle2, Hourglass, Loader2, AlertTriangle, X } from 'lucide-react';
import { mailFetch, type MailMessage } from '../../lib/mailApi';
import { connectChatSocket } from '../../lib/chatSocket';

export const UNDO_SECONDS = 10;

type Item = { key: number; token: string; id: string; subject: string; undoUntil: number };

let root: Root | null = null;
let items: Item[] = [];
let seq = 0;
const render = () => {
  if (!root) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  root.render(<Stack items={items} />);
};
const drop = (key: number) => {
  items = items.filter((x) => x.key !== key);
  render();
};

/** Shows the Undo / progress card for a mail the server has just put in the Outbox. */
export function trackSend(token: string, id: string, subject: string, undoSeconds = UNDO_SECONDS) {
  items = [...items.slice(-2), { key: ++seq, token, id: String(id), subject, undoUntil: Date.now() + undoSeconds * 1000 }];
  render();
}

const Stack: React.FC<{ items: Item[] }> = ({ items }) => (
  <div
    className="fixed left-1/2 -translate-x-1/2 z-[3100] px-4 w-full max-w-md flex flex-col gap-2 pointer-events-none"
    style={{ bottom: 'calc(6rem + var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))' }}
  >
    {items.map((it) => (
      <Card key={it.key} item={it} />
    ))}
  </div>
);

type Phase = 'undo' | 'sending' | 'sent' | 'waiting' | 'failed' | 'undoing' | 'undone' | 'gone';

// What the mail itself says about how it went (null = still on its way).
const phaseOf = (m: MailMessage): Phase | null => {
  if (m.labels.includes('Sent')) return 'sent';
  if (m.labels.includes('Drafts')) return 'failed';
  if (m.labels.includes('Outbox') && m.sendError) return 'waiting';
  return null;
};

const Card: React.FC<{ item: Item }> = ({ item }) => {
  const [phase, setPhase] = useState<Phase>('undo');
  const [left, setLeft] = useState(Math.ceil((item.undoUntil - Date.now()) / 1000));
  const [note, setNote] = useState('');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const settled = (p: Phase) => ['sent', 'waiting', 'failed', 'undone', 'gone'].includes(p);
  // Already decided, or being undone: nothing more to follow.
  const done = () => settled(phaseRef.current) || phaseRef.current === 'undoing';

  // The Undo countdown, then "Sending…".
  useEffect(() => {
    if (phase !== 'undo') return;
    const t = setInterval(() => {
      const s = Math.ceil((item.undoUntil - Date.now()) / 1000);
      if (s <= 0) setPhase((p) => (p === 'undo' ? 'sending' : p));
      else setLeft(s);
    }, 250);
    return () => clearInterval(t);
  }, [phase, item.undoUntil]);

  // How it went: the socket first, and the mail itself every few seconds.
  useEffect(() => {
    const socket = connectChatSocket(item.token);
    const mine = (d: any) => String(d?.id) === item.id && !done();
    const onSent = (d: any) => mine(d) && setPhase('sent');
    const onRetry = (d: any) => {
      if (!mine(d)) return;
      setNote(d?.error || '');
      setPhase('waiting');
    };
    const onFailed = (d: any) => {
      if (!mine(d)) return;
      setNote(d?.error || '');
      setPhase('failed');
    };
    socket.on('mail:sent', onSent);
    socket.on('mail:send-retry', onRetry);
    socket.on('mail:send-failed', onFailed);
    let tries = 0;
    const poll = setInterval(async () => {
      if (Date.now() < item.undoUntil + 2000 || done()) return;
      if (++tries > 40) return setPhase('waiting');
      try {
        const m = await mailFetch<MailMessage>(item.token, `/messages/${item.id}`);
        const p = phaseOf(m);
        if (p && !done()) {
          setNote(m.sendError || '');
          setPhase(p);
        }
      } catch {
        // deleted meanwhile, or offline: try again next time
      }
    }, 4000);
    return () => {
      socket.off('mail:sent', onSent);
      socket.off('mail:send-retry', onRetry);
      socket.off('mail:send-failed', onFailed);
      clearInterval(poll);
    };
  }, [item]);

  // A finished card goes by itself.
  useEffect(() => {
    if (!settled(phase)) return;
    const t = setTimeout(() => drop(item.key), phase === 'sent' || phase === 'undone' ? 5000 : 12000);
    return () => clearTimeout(t);
  }, [phase, item.key]);

  const undo = async () => {
    setPhase('undoing');
    try {
      await mailFetch(item.token, `/messages/${item.id}/cancel-send`, { method: 'POST' });
      const m = await mailFetch<MailMessage>(item.token, `/messages/${item.id}`);
      setPhase('undone');
      const { openMailCompose } = await import('./ComposeLauncher');
      openMailCompose(item.token, {
        accountId: m.accountId,
        to: m.to.join(', '),
        cc: m.cc.join(', '),
        bcc: m.bcc.join(', '),
        subject: m.subject === '(no subject)' ? '' : m.subject,
        body: m.body,
        draftId: m.id,
        draftAttachments: m.attachments,
        viaServer: !!m.viaServer
      });
    } catch (e: any) {
      // Too late: the mail server already took it.
      setNote(e?.message || '');
      setPhase('sending');
    }
  };

  const subject = item.subject.trim() || '(no subject)';
  const icon =
    phase === 'sent' ? (
      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
    ) : phase === 'failed' ? (
      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
    ) : phase === 'waiting' ? (
      <Hourglass className="w-4 h-4 text-amber-600 shrink-0" />
    ) : phase === 'undone' ? null : (
      <Loader2 className="w-4 h-4 text-violet-600 animate-spin shrink-0" />
    );
  const text =
    phase === 'undo'
      ? 'Sending…'
      : phase === 'undoing'
        ? 'Stopping…'
        : phase === 'sending'
          ? note || 'Sending…'
          : phase === 'sent'
            ? 'Sent. A copy is in Sent.'
            : phase === 'waiting'
              ? 'The mail server is slow — it is in the Outbox and will be tried again.'
              : phase === 'failed'
                ? `Not sent — kept in Drafts.${note ? ` ${note.replace(/^Not sent:\s*/, '')}` : ''}`
                : 'Sending cancelled — opened again to change it.';

  return (
    <div className="pointer-events-auto" role="status" aria-live="polite" data-testid="mail-send-tracker" data-phase={phase}>
      <div className="liquid-glass liquid-glass-in rounded-[28px] pl-4 pr-2 py-2 flex items-center gap-2.5">
        {icon}
        <div className="flex-1 min-w-0">
          <div className={`text-sm font-medium ${phase === 'failed' ? 'text-rose-700' : 'text-slate-800'}`}>{text}</div>
          <div className="text-[11px] text-slate-500 truncate">{subject}</div>
        </div>
        {phase === 'undo' && (
          <button type="button" data-testid="mail-undo-send" onClick={() => void undo()} className="liquid-glass-button rounded-full px-3.5 py-1.5 text-sm font-semibold shrink-0">
            Undo <span className="tabular-nums opacity-70">{left}</span>
          </button>
        )}
        {settled(phase) && (
          <button type="button" onClick={() => drop(item.key)} className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center shrink-0" aria-label="Close">
            <X className="w-4 h-4 text-slate-600" />
          </button>
        )}
      </div>
    </div>
  );
};
