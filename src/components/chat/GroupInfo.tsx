/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Group / Community info, the WhatsApp-style parts: the group photo,
// name and description (editing follows the group's "Edit group info"
// setting), the two admin settings, Mute notifications and Starred messages.
// Every change is checked again by the server (ChatRoutes.ts roomRules).

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, BellOff, Music, Camera, Check, Eye, X, Copy, Link as LinkIcon, Loader2, MessageCircle, Pencil, RotateCcw, Share2, Shield, Star, Timer, Trash2, Users } from 'lucide-react';
import { MailPopup as Popup, inputCls, primaryBtn, ghostBtn, Toggle } from '../mail/MailPopup';
import { apiUrl } from '../../lib/api';
import { SearchSelect } from '../Combobox';
import { formatDate } from '../../lib/formatDate';
import { chatBubbleInfo, chatHeadsInfo, openChatHeadsSettings, chatSoundInfo, hasNativeChatNotify, openChatBubbleSettings, openChatSoundSettings, resetChatSound } from '../../lib/chatNotify';
import type { ChatMessage, ChatRoom } from '../../types';

// ---- Group photo ------------------------------------------------------------
// One object URL per (room, photo version), shared by every place that shows it.
const photoUrls = new Map<string, Promise<string | null>>();
function groupPhotoUrl(token: string, roomId: number, version: number): Promise<string | null> {
  const key = `${roomId}:${version}`;
  let p = photoUrls.get(key);
  if (!p) {
    p = fetch(apiUrl(`/api/chat/rooms/${roomId}/avatar?v=${version}`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? URL.createObjectURL(b) : null))
      .catch(() => null);
    photoUrls.set(key, p);
  }
  return p;
}

export const GroupAvatar: React.FC<{ token: string; room: Pick<ChatRoom, 'id' | 'type' | 'has_avatar' | 'avatar_version'>; color: string; className?: string; iconClass?: string }> = ({
  token,
  room,
  color,
  className = 'w-12 h-12',
  iconClass = 'w-5 h-5'
}) => {
  const [url, setUrl] = useState<string | null>(null);
  const has = !!Number(room.has_avatar);
  const v = Number(room.avatar_version || 0);
  useEffect(() => {
    let off = false;
    setUrl(null);
    if (has) groupPhotoUrl(token, room.id, v).then((u) => !off && setUrl(u));
    return () => {
      off = true;
    };
  }, [token, room.id, has, v]);
  return url ? (
    <img src={url} alt="" className={`${className} rounded-full object-cover shrink-0`} />
  ) : (
    <div className={`${className} rounded-full flex items-center justify-center text-white shrink-0`} style={{ background: color }}>
      {room.type === 'community' ? <Shield className={iconClass} /> : <Users className={iconClass} />}
    </div>
  );
};

// A picked picture, made square-ish and at most 640 px, as JPEG.
async function shrinkPhoto(file: File): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('That file is not a picture.'));
    i.src = URL.createObjectURL(file);
  });
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const out = Math.min(640, side);
  const canvas = document.createElement('canvas');
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not read the picture.');
  ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
  URL.revokeObjectURL(img.src);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the picture.'))), 'image/jpeg', 0.86));
}

const send = async (token: string, path: string, method: string, body?: any, raw?: Blob) => {
  const res = await fetch(apiUrl(path), {
    method,
    headers: raw ? { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: raw || (body ? JSON.stringify(body) : undefined)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
};

// ---- Photo + name + description at the top of Group info --------------------
export const GroupHeader: React.FC<{
  token: string;
  room: ChatRoom;
  color: string;
  memberCount: number;
  canEditInfo: boolean;
  description: string;
  createdBy?: string | null;
  createdAt?: string;
  onChanged: () => void;
  confirm: (m: string) => Promise<boolean>;
  // "N members" -> the members list further down the panel.
  onMembers?: () => void;
  // Voice · Video · Add · Search, right under the name (like WhatsApp).
  actions?: React.ReactNode;
}> = ({ token, room, color, memberCount, canEditInfo, description, createdBy, createdAt, onChanged, confirm, onMembers, actions }) => {
  // Tap the photo (like WhatsApp, 8 Dec 2026): View · Change · Remove for whoever may change the group's info;
  // everyone else just sees it large. No camera badge or "Remove photo" link on show any more.
  const [photoMenu, setPhotoMenu] = useState(false);
  const [viewing, setViewing] = useState(false);
  const hasPhoto = !!Number(room.has_avatar);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<'title' | 'description' | null>(null);
  const [draft, setDraft] = useState('');
  const kind = room.type === 'community' ? 'Community' : 'Group';
  const run = async (key: string, fn: () => Promise<any>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
      onChanged();
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="p-5 text-center">
      <div className="relative w-24 h-24 mx-auto mb-3">
        <button
          type="button"
          onClick={() => (canEditInfo ? setPhotoMenu((v) => !v) : hasPhoto && setViewing(true))}
          disabled={!!busy || (!canEditInfo && !hasPhoto)}
          aria-haspopup={canEditInfo ? 'menu' : undefined}
          aria-label={canEditInfo ? `${kind} photo options` : `View ${kind.toLowerCase()} photo`}
          title={canEditInfo ? `${kind} photo` : undefined}
          className="block rounded-full disabled:cursor-default"
          data-testid="group-photo"
        >
          <GroupAvatar token={token} room={room} color={color} className="w-24 h-24" iconClass="w-9 h-9" />
          {busy === 'photo' && (
            <span className="absolute inset-0 rounded-full bg-black/35 flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-white animate-spin" />
            </span>
          )}
        </button>
        {photoMenu && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setPhotoMenu(false)} />
            <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2 z-50">
              <div role="menu" aria-label={`${kind} photo`} className="liquid-glass liquid-glass-in rounded-[22px] p-1.5 min-w-[190px] text-left">
                {hasPhoto && (
                  <button type="button" role="menuitem" onClick={() => { setPhotoMenu(false); setViewing(true); }} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-slate-800 hover:bg-white/60">
                    <Eye className="w-4 h-4" /> View photo
                  </button>
                )}
                <button type="button" role="menuitem" onClick={() => { setPhotoMenu(false); fileRef.current?.click(); }} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-slate-800 hover:bg-white/60">
                  <Camera className="w-4 h-4" /> {hasPhoto ? 'Change photo' : 'Add photo'}
                </button>
                {hasPhoto && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={async () => {
                      setPhotoMenu(false);
                      if (await confirm(`Remove the ${kind.toLowerCase()} photo?`)) void run('photo', () => send(token, `/api/chat/rooms/${room.id}/avatar`, 'DELETE'));
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-rose-600 hover:bg-white/60"
                  >
                    <Trash2 className="w-4 h-4" /> Remove photo
                  </button>
                )}
              </div>
            </div>
          </>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void run('photo', async () => send(token, `/api/chat/rooms/${room.id}/avatar`, 'PUT', undefined, await shrinkPhoto(f)));
          }}
        />
      </div>
      {viewing &&
        createPortal(
          <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={() => setViewing(false)} role="presentation">
            <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`${kind} photo`}>
              <div className="liquid-glass liquid-glass-in rounded-[32px] p-3">
                <div className="flex items-center justify-between gap-3 px-2 pb-2">
                  <span className="text-sm font-semibold text-slate-900 truncate">{room.title || kind}</span>
                  <button type="button" onClick={() => setViewing(false)} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="liquid-glass-inset rounded-[24px] p-2">
                  <GroupAvatar token={token} room={room} color={color} className="w-[min(78vw,420px)] h-[min(78vw,420px)]" iconClass="w-16 h-16" />
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {editing === 'title' ? (
        <div className="flex items-center gap-2 max-w-xs mx-auto">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={150} autoFocus className={inputCls} aria-label={`${kind} name`} />
          <button
            type="button"
            disabled={!!busy || !draft.trim()}
            onClick={async () => {
              if (await run('title', () => send(token, `/api/chat/rooms/${room.id}`, 'PATCH', { title: draft }))) setEditing(null);
            }}
            className="w-9 h-9 shrink-0 rounded-full bg-violet-600 text-white flex items-center justify-center disabled:opacity-50"
            aria-label="Save name"
          >
            {busy === 'title' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-1.5">
          <div className="font-semibold text-lg text-slate-900">{room.title || kind}</div>
          {canEditInfo && (
            <button type="button" onClick={() => { setDraft(room.title || ''); setEditing('title'); }} className="p-1 text-slate-400 hover:text-violet-600" aria-label={`Edit ${kind} name`} title="Edit name">
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
      <div className="text-xs text-slate-400">
        {kind} ·{' '}
        {onMembers ? (
          <button type="button" onClick={onMembers} className="font-semibold text-violet-600 hover:underline" data-testid="group-members-link">
            {memberCount} members
          </button>
        ) : (
          `${memberCount} members`
        )}
      </div>
      {actions}

      <div className="mt-3 text-left">
        {editing === 'description' ? (
          <div className="space-y-2">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} rows={4} autoFocus className={inputCls} placeholder={`Add a ${kind.toLowerCase()} description`} aria-label={`${kind} description`} />
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">{draft.length}/1000</span>
              <div className="flex gap-2">
                <button type="button" className={ghostBtn} onClick={() => setEditing(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!!busy}
                  className={primaryBtn}
                  onClick={async () => {
                    if (await run('description', () => send(token, `/api/chat/rooms/${room.id}`, 'PATCH', { description: draft }))) setEditing(null);
                  }}
                >
                  {busy === 'description' && <Loader2 className="w-4 h-4 animate-spin" />} Save
                </button>
              </div>
            </div>
          </div>
        ) : description ? (
          <button
            type="button"
            disabled={!canEditInfo}
            onClick={() => { setDraft(description); setEditing('description'); }}
            className="w-full text-left rounded-xl px-3 py-2 hover:bg-slate-50 disabled:hover:bg-transparent"
          >
            <div className="text-[11px] font-semibold uppercase text-slate-400 flex items-center gap-1">Description {canEditInfo && <Pencil className="w-3 h-3" />}</div>
            <p className="text-sm text-slate-700 whitespace-pre-wrap break-words">{description}</p>
          </button>
        ) : canEditInfo ? (
          <button type="button" onClick={() => { setDraft(''); setEditing('description'); }} className="w-full text-left rounded-xl px-3 py-2 text-sm text-violet-600 hover:bg-violet-50">
            + Add {kind.toLowerCase()} description
          </button>
        ) : null}
        {(createdBy || createdAt) && (
          <p className="px-3 mt-1 text-[11px] text-slate-400">
            Created{createdBy ? ` by ${createdBy}` : ''}
            {createdAt ? `, ${formatDate(createdAt)}` : ''}
          </p>
        )}
      </div>
      {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700 text-left">{error}</div>}
    </div>
  );
};

// ---- Group settings (admins) ---------------------------------------------------
export const GroupSettings: React.FC<{ token: string; roomId: number; infoAdminsOnly: boolean; sendAdminsOnly: boolean; onChanged: () => void }> = ({
  token,
  roomId,
  infoAdminsOnly,
  sendAdminsOnly,
  onChanged
}) => {
  const [error, setError] = useState('');
  const set = async (body: any) => {
    setError('');
    try {
      await send(token, `/api/chat/rooms/${roomId}`, 'PATCH', body);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <div className="px-4 py-3 space-y-2">
      <div className="text-xs font-semibold uppercase text-slate-400">Group settings</div>
      <Toggle checked={infoAdminsOnly} onChange={(v) => void set({ info_admins_only: v })} label="Only admins can edit group info" hint="Name, photo and description" />
      <Toggle checked={sendAdminsOnly} onChange={(v) => void set({ send_admins_only: v })} label="Only admins can send messages" hint="Members can still read and react" />
      {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
    </div>
  );
};

// ---- Mute notifications --------------------------------------------------------
export const isMuted = (r?: Pick<ChatRoom, 'muted_until'> | null) => !!r?.muted_until && new Date(String(r.muted_until).replace(' ', 'T')).getTime() > Date.now();
const mutedLabel = (until: string) => {
  const d = new Date(String(until).replace(' ', 'T'));
  if (d.getFullYear() >= 9000) return 'Muted always';
  return `Muted until ${formatDate(until)} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

// "Mentions only" for a group / community (Module Access -> Chat: notification options): the chat alerts only when
// you are @mentioned or @all'd. Shown when the account has the switch — or when the chat is already set that way, so
// it can always be turned back.
export const MentionsOnlyRow: React.FC<{ token: string; room: ChatRoom; allowed: boolean; onChanged: () => void }> = ({ token, room, allowed, onChanged }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const on = room.notify_mode === 'mentions';
  if (room.type === 'direct' || (!allowed && !on)) return null;
  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      await send(token, `/api/chat/rooms/${room.id}/notify-mode`, 'PUT', { mode: on ? 'all' : 'mentions' });
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" data-testid="chat-mentions-only" onClick={() => void toggle()} disabled={busy} className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left">
        <Bell className="w-4 h-4 text-slate-500" />
        <span className="flex-1">
          Mentions only
          <span className="block text-[11px] text-slate-400">{on ? 'On — this chat alerts only when you are @mentioned or @all' : 'Off — alert for every message (unless muted)'}</span>
        </span>
        {busy ? <Loader2 className="w-4 h-4 animate-spin text-slate-400" /> : <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${on ? 'bg-violet-100 text-violet-700' : 'bg-slate-100 text-slate-500'}`}>{on ? 'On' : 'Off'}</span>}
      </button>
      {error && <div className="mx-4 mb-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
    </>
  );
};

// "Notification sound" for one chat (Android app only, Module Access -> Chat: notification options): opens the
// phone's own settings for this chat's notification channel, where the person picks a tone / vibration. "Use default"
// removes it again. Nothing is stored on the server.
export const ChatSoundRow: React.FC<{ room: ChatRoom; title: string; allowed: boolean }> = ({ room, title, allowed }) => {
  const [info, setInfo] = useState<{ supported: boolean; custom: boolean } | null>(null);
  const native = hasNativeChatNotify();
  useEffect(() => {
    if (!native || !allowed) return;
    let gone = false;
    const load = () => void chatSoundInfo(room.id).then((i) => !gone && setInfo(i));
    load();
    // Back from the phone's settings page.
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [room.id, native, allowed]);
  if (!native || !allowed || !info?.supported) return null;
  return (
    <div className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800">
      <Music className="w-4 h-4 text-slate-500" />
      <button type="button" data-testid="chat-sound" onClick={() => void openChatSoundSettings(room.id, title)} className="flex-1 text-left">
        Notification sound
        <span className="block text-[11px] text-slate-400">{info.custom ? 'Its own sound — tap to change it in the phone\'s settings' : 'Default chat sound — tap to choose one for this chat'}</span>
      </button>
      {info.custom && (
        <button
          type="button"
          data-testid="chat-sound-reset"
          onClick={() => void resetChatSound(room.id).then(() => chatSoundInfo(room.id)).then(setInfo)}
          className="text-[11px] font-semibold px-2 py-1 rounded-full bg-slate-100 text-slate-600"
        >
          Use default
        </button>
      )}
    </div>
  );
};

// "Chat: bubbles" (Android app, Android 11+): this chat's messages can float as
// a bubble over other apps. The phone decides whether the app may show
// bubbles; this row says what it allows and opens that page.
export const ChatBubbleRow: React.FC<{ allowed: boolean }> = ({ allowed }) => {
  const [pref, setPref] = useState<number | null>(null);
  const [heads, setHeads] = useState<boolean | null>(null);
  const native = hasNativeChatNotify();
  useEffect(() => {
    if (!native || !allowed) return;
    let gone = false;
    const load = () => {
      void chatBubbleInfo().then((p) => !gone && setPref(p));
      void chatHeadsInfo().then((h) => !gone && setHeads(h));
    };
    load();
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [native, allowed]);
  if (!native || !allowed) return null;
  // An APK with our own chat heads: they need "Display over other apps".
  if (heads !== null) {
    return (
      <div className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800">
        <MessageCircle className="w-4 h-4 text-slate-500" />
        <button type="button" data-testid="chat-heads" onClick={() => void openChatHeadsSettings()} className="flex-1 text-left">
          Chat heads over other apps
          <span className="block text-[11px] text-slate-400">
            {heads ? 'On — a new message pops up as a round photo; drag it to ✕ to close' : 'Off — tap, then allow "Display over other apps"'}
          </span>
        </button>
      </div>
    );
  }
  if (pref === null) return null;
  const said = pref === 1 ? 'On for all chats' : pref === 2 ? 'On for chats you pick (tap the bubble icon on a chat\'s notification)' : 'Off on this phone — tap to allow';
  return (
    <div className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800">
      <MessageCircle className="w-4 h-4 text-slate-500" />
      <button type="button" data-testid="chat-bubbles" onClick={() => void openChatBubbleSettings()} className="flex-1 text-left">
        Chat bubbles
        <span className="block text-[11px] text-slate-400">{said}</span>
      </button>
    </div>
  );
};

export const MuteRow: React.FC<{ token: string; room: ChatRoom; onChanged: () => void }> = ({ token, room, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<'8h' | '1w' | 'always'>('8h');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const muted = isMuted(room);
  const save = async (key: string) => {
    setBusy(true);
    setError('');
    try {
      await send(token, `/api/chat/rooms/${room.id}/mute`, 'PUT', { for: key });
      onChanged();
      setOpen(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        onClick={() => (muted ? void save('off') : setOpen(true))}
        disabled={busy}
        className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left"
      >
        {muted ? <BellOff className="w-4 h-4 text-slate-500" /> : <Bell className="w-4 h-4 text-slate-500" />}
        <span className="flex-1">
          {muted ? 'Unmute notifications' : 'Mute notifications'}
          {muted && <span className="block text-[11px] text-slate-400">{mutedLabel(String(room.muted_until))}</span>}
        </span>
        {busy && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
      </button>
      {error && !open && <div className="mx-4 mb-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      {open && (
        <Popup
          title="Mute notifications"
          icon={<BellOff className="w-4 h-4" />}
          size="md"
          onClose={() => !busy && setOpen(false)}
          footer={
            <>
              <button type="button" className={ghostBtn} onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </button>
              <button type="button" className={primaryBtn} onClick={() => void save(choice)} disabled={busy}>
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Mute
              </button>
            </>
          }
        >
          <p className="text-xs text-slate-500 mb-3">You won't get notifications for this chat. Its messages still arrive and show as unread here.</p>
          <div className="liquid-glass-inset rounded-[20px] overflow-hidden divide-y divide-slate-200/60">
            {(
              [
                ['8h', '8 hours'],
                ['1w', '1 week'],
                ['always', 'Always']
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-3 px-4 py-3 text-sm cursor-pointer">
                <input type="radio" name="mute-for" checked={choice === k} onChange={() => setChoice(k)} className="accent-violet-600" />
                {label}
              </label>
            ))}
          </div>
          {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </Popup>
      )}
    </>
  );
};

// ---- Starred messages ------------------------------------------------------------
const starPreview = (m: ChatMessage) =>
  m.content || (m.message_type === 'image' ? '📷 Photo' : m.message_type === 'video' ? '🎥 Video' : m.message_type === 'audio' ? '🎤 Voice message' : `📎 ${m.attachment_filename || 'File'}`);

export const StarredPopup: React.FC<{ token: string; roomId?: number | null; meId: number; roomName?: (roomId: number) => string; onClose: () => void; onOpen: (m: ChatMessage) => void }> = ({
  token,
  roomId,
  meId,
  roomName,
  onClose,
  onOpen
}) => {
  const [rows, setRows] = useState<ChatMessage[] | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    fetch(apiUrl(`/api/chat/starred${roomId ? `?roomId=${roomId}` : ''}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error || 'Could not load starred messages');
        setRows(Array.isArray(d) ? d : []);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, roomId]);
  return (
    <Popup title="Starred messages" icon={<Star className="w-4 h-4" />} size="md" onClose={onClose}>
      {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700 mb-2">{error}</div>}
      {rows === null && !error ? (
        <div className="py-8 flex justify-center text-slate-400">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      ) : rows && rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500">
          <Star className="w-8 h-8 mx-auto mb-2 text-slate-300" />
          No starred messages. Tap and hold a message, then Star, to find it here later.
        </div>
      ) : (
        <div className="liquid-glass-inset rounded-[20px] overflow-hidden divide-y divide-slate-200/60 max-h-[60vh] overflow-y-auto">
          {(rows || []).map((m) => (
            <div key={m.id} className="flex items-start gap-2 px-3 py-2.5">
              <button type="button" onClick={() => onOpen(m)} className="flex-1 min-w-0 text-left">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700 truncate">
                    {m.sender_id === meId ? 'You' : m.sender_name}
                    {!roomId && roomName ? ` · ${roomName(m.room_id)}` : ''}
                  </span>
                  <span className="shrink-0">{formatDate(m.created_at)}</span>
                </div>
                <p className="text-sm text-slate-800 line-clamp-3 break-words">{starPreview(m)}</p>
              </button>
              <button
                type="button"
                title="Unstar"
                aria-label="Unstar"
                onClick={async () => {
                  try {
                    await send(token, `/api/chat/messages/${m.id}/star`, 'POST', { starred: false });
                    setRows((prev) => (prev || []).filter((x) => x.id !== m.id));
                  } catch (e: any) {
                    setError(e.message);
                  }
                }}
                className="p-1.5 text-amber-500 hover:text-slate-400"
              >
                <Star className="w-4 h-4 fill-current" />
              </button>
            </div>
          ))}
        </div>
      )}
    </Popup>
  );
};

// ---- Disappearing messages ----------------------------------------------------
const DISAPPEAR_OPTIONS: [number, string][] = [
  [0, 'Off'],
  [86400, '24 hours'],
  [604800, '7 days'],
  [7776000, '90 days']
];
export const disappearLabel = (secs?: number) => (DISAPPEAR_OPTIONS.find(([s]) => s === Number(secs || 0)) || DISAPPEAR_OPTIONS[0])[1];

// allowOn: this account may turn them ON (users.can_use_disappearing); without
// it the row only shows while they're already on, and only "Off" can be picked.
export const DisappearRow: React.FC<{ token: string; roomId: number; value: number; canEdit: boolean; allowOn: boolean; onChanged: () => void }> = ({ token, roomId, value, canEdit, allowOn, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Not allowed to turn them on and they're off: nothing to show.
  if (!allowOn && !Number(value)) return null;
  return (
    <>
      <button
        type="button"
        disabled={!canEdit}
        onClick={() => {
          setChoice(value);
          setError('');
          setOpen(true);
        }}
        className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 disabled:hover:bg-transparent text-left"
      >
        <Timer className="w-4 h-4 text-slate-500" />
        <span className="flex-1">
          Disappearing messages
          <span className="block text-[11px] text-slate-400">{disappearLabel(value)}{!canEdit ? ' · only admins can change it' : ''}</span>
        </span>
      </button>
      {open && (
        <Popup
          title="Disappearing messages"
          icon={<Timer className="w-4 h-4" />}
          size="md"
          onClose={() => !busy && setOpen(false)}
          footer={
            <>
              <button type="button" className={ghostBtn} onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className={primaryBtn}
                disabled={busy || choice === value}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await send(token, `/api/chat/rooms/${roomId}`, 'PATCH', { disappear_seconds: choice });
                    onChanged();
                    setOpen(false);
                  } catch (e: any) {
                    setError(e.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Save
              </button>
            </>
          }
        >
          <p className="text-xs text-slate-500 mb-3">New messages in this chat will disappear for everyone after the time you choose. Messages sent before this stay.</p>
          <div className="liquid-glass-inset rounded-[20px] overflow-hidden divide-y divide-slate-200/60">
            {DISAPPEAR_OPTIONS.filter(([secs]) => allowOn || secs === 0 || secs === Number(value)).map(([secs, label]) => (
              <label key={secs} className="flex items-center gap-3 px-4 py-3 text-sm cursor-pointer">
                <input type="radio" name="disappear" checked={choice === secs} onChange={() => setChoice(secs)} className="accent-violet-600" />
                {label}
              </label>
            ))}
          </div>
          {!allowOn && <p className="mt-2 text-[11px] text-slate-500">You can turn them off. Turning them on isn't allowed for your account.</p>}
          {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </Popup>
      )}
    </>
  );
};

// ---- Invite link (group admins) ---------------------------------------------------
export const inviteUrl = (code: string) => `${window.location.origin}/chat?invite=${encodeURIComponent(code)}`;
// A pasted link or a bare code -> the code.
export const inviteCodeFrom = (text: string): string | null => {
  const t = text.trim();
  const m = t.match(/[?&]invite=([A-Za-z0-9_-]{10,40})/) || t.match(/^([A-Za-z0-9_-]{10,40})$/);
  return m ? m[1] : null;
};

export const InviteLinkRow: React.FC<{
  token: string;
  roomId: number;
  code: string | null | undefined;
  // Group join controls: shown only to an account that has the Module Access switch (or a chat already set that way).
  controls?: { allowed: boolean; expiresAt: string | null | undefined; approval: boolean | undefined };
  onChanged: () => void;
  confirm: (m: string) => Promise<boolean>;
}> = ({
  token,
  roomId,
  code,
  controls,
  onChanged,
  confirm
}) => {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<string | null>(code || null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => setCurrent(code || null), [code]);
  const make = async (reset = false) => {
    setBusy(reset ? 'reset' : 'make');
    setError('');
    try {
      const d = await send(token, `/api/chat/rooms/${roomId}/invite`, 'POST', { reset });
      setCurrent(d.code);
      onChanged();
      if (reset) setNote('A new link was made. The old one no longer works.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  };
  const link = current ? inviteUrl(current) : '';
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setNote('');
          setOpen(true);
          if (!current) void make();
        }}
        className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left"
      >
        <LinkIcon className="w-4 h-4 text-slate-500" />
        <span className="flex-1">Invite via link</span>
      </button>
      {open && (
        <Popup title="Invite via link" icon={<LinkIcon className="w-4 h-4" />} size="md" onClose={() => !busy && setOpen(false)}>
          <p className="text-xs text-slate-500 mb-3">Anyone in the company who has Chat and this link can join the group. Only share it with people you trust.</p>
          <div className="liquid-glass-inset rounded-[20px] px-3 py-2.5 text-xs text-slate-700 break-all min-h-[40px]">{busy === 'make' ? 'Making the link…' : link || '—'}</div>
          {controls && (controls.allowed || controls.approval || controls.expiresAt) && !!link && (
            <div className="mt-3 space-y-2 text-xs text-slate-700" data-testid="join-controls">
              <div className="flex items-center gap-2">
                <span className="flex-1">
                  Link expires
                  <span className="block text-[11px] text-slate-400" data-testid="join-expiry-label">
                    {controls.expiresAt ? `on ${formatDate(controls.expiresAt)} ${new Date(String(controls.expiresAt).replace(' ', 'T')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Never'}
                  </span>
                </span>
                {controls.allowed && (
                  <select
                    data-testid="join-expiry"
                    className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    value=""
                    disabled={!!busy}
                    onChange={async (e) => {
                      if (!e.target.value) return;
                      setBusy('exp');
                      setError('');
                      try {
                        await send(token, `/api/chat/rooms/${roomId}/invite`, 'POST', { expires: e.target.value });
                        onChanged();
                      } catch (er: any) {
                        setError(er.message);
                      } finally {
                        setBusy('');
                      }
                    }}
                  >
                    <option value="">Change…</option>
                    <option value="1d">In 1 day</option>
                    <option value="7d">In 7 days</option>
                    <option value="30d">In 30 days</option>
                    <option value="never">Never</option>
                  </select>
                )}
              </div>
              <button
                type="button"
                data-testid="join-approval"
                disabled={!!busy || (!controls.allowed && !controls.approval)}
                className="w-full flex items-center gap-2 text-left"
                onClick={async () => {
                  setBusy('appr');
                  setError('');
                  try {
                    await send(token, `/api/chat/rooms/${roomId}/join-approval`, 'PUT', { enabled: !controls.approval });
                    onChanged();
                  } catch (er: any) {
                    setError(er.message);
                  } finally {
                    setBusy('');
                  }
                }}
              >
                <span className="flex-1">
                  Approve new members
                  <span className="block text-[11px] text-slate-400">{controls.approval ? 'On — people who use the link wait for an admin to let them in' : 'Off — anyone with the link joins at once'}</span>
                </span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${controls.approval ? 'bg-violet-100 text-violet-700' : 'bg-slate-100 text-slate-500'}`}>{controls.approval ? 'On' : 'Off'}</span>
              </button>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!link}
              className={primaryBtn}
              onClick={async () => {
                try {
                  if ((navigator as any).share) await (navigator as any).share({ title: 'Join my group on CredenceHR', url: link });
                  else {
                    await navigator.clipboard.writeText(link);
                    setNote('Link copied.');
                  }
                } catch {
                  // share sheet closed
                }
              }}
            >
              <Share2 className="w-4 h-4" /> Share
            </button>
            <button
              type="button"
              disabled={!link}
              className={ghostBtn}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setNote('Link copied.');
                } catch {
                  setNote('Copy it from the box above.');
                }
              }}
            >
              <Copy className="w-4 h-4 inline mr-1" /> Copy
            </button>
            <button
              type="button"
              disabled={!!busy || !link}
              className={ghostBtn}
              onClick={async () => {
                if (await confirm('Reset the invite link? The current link stops working.')) void make(true);
              }}
            >
              {busy === 'reset' ? <Loader2 className="w-4 h-4 inline animate-spin" /> : <RotateCcw className="w-4 h-4 inline mr-1" />} Reset link
            </button>
            <button
              type="button"
              disabled={!!busy || !link}
              className={`${ghostBtn} text-rose-600`}
              onClick={async () => {
                if (!(await confirm('Turn off the invite link? Nobody can join with it any more.'))) return;
                setBusy('off');
                try {
                  await send(token, `/api/chat/rooms/${roomId}/invite`, 'DELETE');
                  setCurrent(null);
                  onChanged();
                  setOpen(false);
                } catch (e: any) {
                  setError(e.message);
                } finally {
                  setBusy('');
                }
              }}
            >
              Turn off
            </button>
          </div>
          {note && <div className="mt-2 text-xs text-emerald-700">{note}</div>}
          {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </Popup>
      )}
    </>
  );
};

// ---- Join with an invite link ---------------------------------------------------------
export const JoinInvitePopup: React.FC<{ token: string; initialCode?: string | null; onClose: () => void; onJoined: (roomId: number) => void }> = ({ token, initialCode, onClose, onJoined }) => {
  const [text, setText] = useState(initialCode || '');
  const [preview, setPreview] = useState<{ id: number; title: string; type: string; description: string; member_count: number; already_member: boolean; needs_approval?: boolean; request_status?: string | null } | null>(null);
  const [requested, setRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const code = inviteCodeFrom(text);
  useEffect(() => {
    setPreview(null);
    setError('');
    if (!code) return;
    let off = false;
    fetch(apiUrl(`/api/chat/invite/${code}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (off) return;
        if (!r.ok) setError(d.error || 'This invite link is not valid.');
        else setPreview(d);
      })
      .catch(() => !off && setError("Couldn't reach the server."));
    return () => {
      off = true;
    };
  }, [token, code]);
  return (
    <Popup
      title="Join a group"
      icon={<LinkIcon className="w-4 h-4" />}
      size="md"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={primaryBtn}
            disabled={busy || !preview || requested || preview.request_status === 'pending'}
            data-testid="join-group-btn"
            onClick={async () => {
              if (!preview || !code) return;
              if (preview.already_member) return onJoined(preview.id);
              setBusy(true);
              setError('');
              try {
                const d = await send(token, `/api/chat/invite/${code}/join`, 'POST');
                // A group that needs an admin's OK: the request is waiting, nothing to open yet.
                if (d.pending) setRequested(true);
                else onJoined(Number(d.id));
              } catch (e: any) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} {preview?.already_member ? 'Open group' : requested || preview?.request_status === 'pending' ? 'Request sent' : preview?.needs_approval ? 'Ask to join' : 'Join group'}
          </button>
        </>
      }
    >
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the invite link" aria-label="Invite link" className={inputCls} autoFocus={!initialCode} />
      {preview && (
        <div className="mt-3 liquid-glass-inset rounded-[20px] px-4 py-3">
          <div className="font-semibold text-slate-900">{preview.title}</div>
          <div className="text-xs text-slate-500">
            {preview.type === 'community' ? 'Community' : 'Group'} · {preview.member_count} members{preview.already_member ? ' · you are already in it' : ''}
          </div>
          {preview.description && <p className="mt-1 text-xs text-slate-600 whitespace-pre-wrap line-clamp-4">{preview.description}</p>}
          {!preview.already_member && preview.needs_approval && <p className="mt-2 text-xs text-amber-700" data-testid="join-needs-approval">A group admin has to approve new members. {requested || preview.request_status === 'pending' ? 'Your request is waiting — you will see the group when it is approved.' : 'Tap "Ask to join" to send your request.'}</p>}
        </div>
      )}
      {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
    </Popup>
  );
};

// Group admins: the people who used the invite link of a group that needs approval and are waiting for a yes or a no.
// Department / project group: the group's people follow a department or a project. Linking needs the switch (the
// server checks it too); unlinking and "Sync now" are always there for a group admin.
export const LinkedGroupRow: React.FC<{
  token: string;
  roomId: number;
  allowed: boolean;
  isAdmin: boolean;
  linkType?: 'department' | 'project' | null;
  linkName?: string | null;
  linkId?: number | null;
  onChanged: () => void;
  confirm: (m: string) => Promise<boolean>;
}> = ({ token, roomId, allowed, isAdmin, linkType, linkName, linkId, onChanged, confirm }) => {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<'department' | 'project'>('department');
  const [pick, setPick] = useState('');
  const [opts, setOpts] = useState<{ departments: { id: number; name: string; people: number }[]; projects: { id: number; name: string; people: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || opts) return;
    send(token, '/api/chat/link-options', 'GET').then(setOpts).catch((e) => setError(e.message));
  }, [open]);
  if (!linkType && !(allowed && isAdmin)) return null;
  const run = async (fn: () => Promise<any>, done: (d: any) => string) => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const d = await fn();
      setMsg(done(d));
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const list = (type === 'department' ? opts?.departments : opts?.projects) || [];
  return (
    <>
      <button type="button" data-testid="linked-group-row" onClick={() => setOpen(true)} className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left">
        <LinkIcon className="w-4 h-4 text-slate-500" />
        <span className="flex-1">{linkType ? `Follows ${linkType}: ${linkName || ''}` : 'Link to a department / project'}</span>
      </button>
      {open && (
        <Popup title="Department / project group" icon={<LinkIcon className="w-4 h-4" />} size="md" onClose={() => !busy && setOpen(false)}>
          {linkType ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-700">
                This group follows the {linkType} <b>{linkName}</b>. People who join it are added; people who leave it are taken out. Members an admin added by hand stay.
              </p>
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" data-testid="link-sync" disabled={busy} className={primaryBtn} onClick={() => void run(() => send(token, `/api/chat/rooms/${roomId}/link-sync`, 'POST'), (d) => `Synced: ${d.added} added, ${d.removed} removed.`)}>
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Sync now
                  </button>
                  <button
                    type="button"
                    data-testid="link-remove"
                    disabled={busy}
                    className={ghostBtn}
                    onClick={async () => {
                      if (!(await confirm('Stop following this ' + linkType + '? Everyone stays in the group.'))) return;
                      void run(() => send(token, `/api/chat/rooms/${roomId}/link`, 'PUT', { type: null }), () => 'Unlinked.');
                    }}
                  >
                    Unlink
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-2">
                {(['department', 'project'] as const).map((t) => (
                  <button key={t} type="button" data-testid={`link-type-${t}`} className={type === t ? primaryBtn : ghostBtn} onClick={() => { setType(t); setPick(''); }}>
                    {t === 'department' ? 'Department' : 'Project'}
                  </button>
                ))}
              </div>
              <SearchSelect id="link-pick" value={pick} onChange={(e) => setPick(e.target.value)} className={inputCls} aria-label={type}>
                <option value="">— Select {type} —</option>
                {list.map((o) => (
                  <option key={o.id} value={String(o.id)}>{`${o.name} · ${o.people} people`}</option>
                ))}
              </SearchSelect>
              <button
                type="button"
                data-testid="link-save"
                disabled={busy || !pick}
                className={primaryBtn}
                onClick={() => void run(() => send(token, `/api/chat/rooms/${roomId}/link`, 'PUT', { type, id: Number(pick) }), (d) => `Linked: ${d.added || 0} added.`)}
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Link group
              </button>
            </div>
          )}
          {msg && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-emerald-50 text-emerald-700">{msg}</div>}
          {error && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </Popup>
      )}
    </>
  );
};

export const JoinRequestsRow: React.FC<{ token: string; roomId: number; count: number; onChanged: () => void }> = ({ token, roomId, count, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<{ id: number; user_id: number; name: string; employee_code?: string | null; designation?: string | null; department?: string | null; created_at: string }[]>([]);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      const d = await send(token, `/api/chat/rooms/${roomId}/join-requests`, 'GET');
      setRows(d.rows || []);
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (open) void load();
  }, [open]);
  if (!count && !open) return null;
  const decide = async (id: number, what: 'approve' | 'deny') => {
    setBusy(id);
    setError('');
    try {
      await send(token, `/api/chat/rooms/${roomId}/join-requests/${id}/${what}`, 'POST');
      setRows((r) => r.filter((x) => x.id !== id));
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(0);
    }
  };
  return (
    <>
      <button type="button" data-testid="join-requests-row" onClick={() => setOpen(true)} className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left">
        <Users className="w-4 h-4 text-slate-500" />
        <span className="flex-1">Join requests</span>
        {count > 0 && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">{count}</span>}
      </button>
      {open && (
        <Popup title="Join requests" icon={<Users className="w-4 h-4" />} size="md" onClose={() => !busy && setOpen(false)}>
          {rows.length === 0 ? (
            <p className="text-sm text-slate-500 py-4 text-center">{error || 'Nobody is waiting.'}</p>
          ) : (
            <div className="liquid-glass-inset rounded-[20px] divide-y divide-slate-200/60" data-testid="join-requests-list">
              {rows.map((r) => (
                <div key={r.id} className="px-3 py-2.5 flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">{r.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">{[r.employee_code, r.designation, r.department].filter(Boolean).join(' · ')}</div>
                  </div>
                  <button type="button" data-testid="join-deny" disabled={!!busy} className={ghostBtn} onClick={() => void decide(r.id, 'deny')}>Decline</button>
                  <button type="button" data-testid="join-approve" disabled={!!busy} className={primaryBtn} onClick={() => void decide(r.id, 'approve')}>
                    {busy === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Approve
                  </button>
                </div>
              ))}
            </div>
          )}
          {error && rows.length > 0 && <div className="mt-2 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </Popup>
      )}
    </>
  );
};
