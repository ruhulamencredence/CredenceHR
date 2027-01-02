/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Project Photos: the shared inbox of the project sites' daily photos (server and permissions: SitePhotoRoutes.ts).
// - somebody who sends (users.can_send_site_photos) sees a chat of their own posts: photos, the project they are for,
//   how far the team is with them, and the team's replies;
// - the photo team (users.can_view_site_photos / can_manage_site_photos) sees the day: every project, what came and
//   what did not (SitePhotosTeam.tsx).
// The photos are looked at and prepared with Chat's own viewer, camera and attach preview.

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, Building2, Camera, Check, Eye, Loader2, Paperclip, RotateCw, Search, Send, Trash2, X } from 'lucide-react';
import type { User } from '../../types';
import { confirmDialog } from '../../lib/confirmDialog';
import { cancelSending, sendAgain, sendingPosts, sendSitePhotos, setSitePicture, siteCall, siteChanged, SITE_PHOTOS_CHANGED, watchSending, type SiteMe, type SitePost, type SiteProject, type SiteReply } from '../../lib/sitePhotos';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { useKeyboardGap } from '../../lib/useKeyboardInset';
import { ChatAttachPreview, type AttachDraft } from './ChatAttachPreview';
import { ChatCamera } from './ChatCamera';
import { wantsPhoneCamera } from '../../lib/chatCameraShot';
import { useDefaultWallpaper, wallpaperCss } from './ChatExtras';
import { ChatImageViewer, useChatImageUrl, useChatThumbUrl, type ChatImageItem } from './ChatImageViewer';
import { dayLabel, timeOnly } from './ChatMessageParts';
import { PHOTO_SIZE, PhotoPopup } from './PersonPhoto';
import { PhotoCropSheet } from '../PhotoCropSheet';

const SitePhotosTeam = React.lazy(() => import('./SitePhotosTeam').then((m) => ({ default: m.SitePhotosTeam })));

export const whiteBtn = 'h-[38px] px-3.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap hover:bg-slate-50 disabled:opacity-50';
export const orangeBtn = 'h-[38px] px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50';
export const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';
const MAX_PHOTOS = 30;
const safeBottom = 'var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))';

export const photos = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;

export const StatusPill: React.FC<{ status: SitePost['status']; handler: string }> = ({ status, handler }) => (
  <span
    data-testid="site-status"
    className={`shrink-0 rounded-full px-2.5 py-1 text-[12.5px] leading-4 font-semibold whitespace-nowrap ${status === 'done' ? 'bg-emerald-100 text-emerald-800' : status === 'working' ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'}`}
  >
    {status === 'done' ? `Done${handler ? ` · ${handler}` : ''}` : status === 'working' ? `${handler} is on it` : 'New'}
  </span>
);

// A site photo's number is given to the Chat viewer as a negative one: it then asks /api/site-photos (chatFileUrl).
export const SiteThumb: React.FC<{ token: string; id: number; onClick?: () => void; className?: string; label?: string }> = ({ token, id, onClick, className = '', label = 'Open photo' }) => {
  const ref = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const url = useChatThumbUrl(token, -id, near);
  const cls = `block overflow-hidden bg-slate-200 ${className}`;
  const img = url ? <img src={url} alt="" draggable={false} className="w-full h-full object-cover" /> : null;
  return onClick ? (
    <button ref={ref} type="button" onClick={onClick} aria-label={label} className={cls}>{img}</button>
  ) : (
    <span ref={ref as unknown as React.RefObject<HTMLSpanElement>} className={cls}>{img}</span>
  );
};

// One caption for all the photos of a post or reply: written under any of them, it is under each.
export const oneCaption = (before: AttachDraft[], next: AttachDraft[]): AttachDraft[] => {
  const was = new Map<string, string>(before.map((d) => [d.key, d.caption] as [string, string]));
  const typed = next.find((d) => was.has(d.key) && was.get(d.key) !== d.caption);
  const caption = typed ? typed.caption : before[0]?.caption || '';
  return next.map((d) => (d.caption === caption ? d : { ...d, caption }));
};

export const viewerItems = (posts: SitePost[]): ChatImageItem[] =>
  posts.flatMap((p) => [
    ...p.photos.map((id, i) => ({ id: -id, sender_id: p.sender_id, sender_name: p.sender_name, created_at: p.created_at, filename: `${p.project_name} ${p.date} ${i + 1}.jpg`, caption: p.note, batch: null }) as ChatImageItem),
    ...p.replies.flatMap((r) => (r.photos || []).map((id, i) => ({ id: -id, sender_id: r.user_id, sender_name: r.name, created_at: r.created_at, filename: `${p.project_name} ${p.date} reply ${i + 1}.jpg`, caption: r.body, batch: null }) as ChatImageItem))
  ]);

// ---- deleting: everybody who sees it may; it goes to the delete log ----
const KEPT = 'This is for everyone. The delete log keeps who deleted it and what it was.';
export async function siteDelete(token: string, path: string, question: string, onError: (s: string) => void): Promise<boolean> {
  if (!(await confirmDialog(`${question} ${KEPT}`))) return false;
  onError('');
  try {
    await siteCall(token, path, 'DELETE');
    return true;
  } catch (e: any) {
    onError(e.message);
    return false;
  } finally {
    siteChanged();
  }
}
export const deletePost = (token: string, p: SitePost, onError: (s: string) => void) =>
  siteDelete(token, `/posts/${p.id}`, `Delete these ${photos(p.photos.length)} of ${p.project_name}${p.note ? ', the caption' : ''}${p.replies.length ? ' and all the replies' : ''}?`, onError);
export const deleteCaption = (token: string, p: SitePost, onError: (s: string) => void) => siteDelete(token, `/posts/${p.id}/note`, 'Delete this text? The photos stay.', onError);
export const deleteReply = (token: string, r: SiteReply, onError: (s: string) => void, textOnly = false) =>
  siteDelete(token, `/replies/${r.id}${textOnly ? '?text=1' : ''}`, textOnly ? 'Delete this text? The photos stay.' : r.photos.length ? `Delete this reply with its ${photos(r.photos.length)}?` : 'Delete this message?', onError);
// `id` is the viewer's negative number. The only photo of a post: the post itself.
export const deletePhoto = (token: string, posts: SitePost[], id: number, onError: (s: string) => void) => {
  const only = posts.find((p) => p.photos.length === 1 && p.photos[0] === -id);
  return only
    ? siteDelete(token, `/posts/${only.id}`, `This is the only photo of this post, so the whole post${only.replies.length ? ' and its replies' : ''} will be deleted. Delete it?`, onError)
    : siteDelete(token, `/files/${-id}`, 'Delete this photo?', onError);
};
export const DeleteBtn: React.FC<{ label: string; onClick: () => void; className?: string }> = ({ label, onClick, className = '' }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} className={`shrink-0 p-1.5 rounded-full text-slate-600 hover:bg-black/5 hover:text-rose-700 ${className}`}><Trash2 className="w-4 h-4" /></button>
);

// ---- the round picture ----
export const SitePicture: React.FC<{ token: string; id?: number | null; className: string; iconClass?: string }> = ({ token, id, className, iconClass = 'w-5 h-5' }) => {
  const url = useChatThumbUrl(token, id ? -id : null);
  return (
    <span className={`shrink-0 rounded-full overflow-hidden bg-blue-600 text-white flex items-center justify-center ${className}`}>
      {url ? <img src={url} alt="" draggable={false} data-testid="site-picture-img" className="w-full h-full object-cover" /> : <Camera className={iconClass} />}
    </span>
  );
};
const LargePicture: React.FC<{ token: string; id: number }> = ({ token, id }) => {
  const small = useChatThumbUrl(token, -id);
  const full = useChatImageUrl(token, -id);
  return full || small ? <img src={full || small || ''} alt="Project Photos" className={`${PHOTO_SIZE} rounded-full object-cover`} /> : <span className={`${PHOTO_SIZE} rounded-full bg-slate-200 block`} />;
};
// Pressed in the header: View, Change, Remove (as a group's photo in Group info).
const PictureButton: React.FC<{ token: string; id?: number | null }> = ({ token, id }) => {
  const [menu, setMenu] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [crop, setCrop] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  useBackButtonClose(menu, () => setMenu(false));
  const save = async (photo: Blob) => {
    setCrop(null);
    setBusy(true);
    setError('');
    try {
      await setSitePicture(token, photo);
    } catch (e: any) {
      setError(e.message);
      setMenu(true);
    }
    setBusy(false);
  };
  const item = 'w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm hover:bg-white/60';
  return (
    <span className="relative shrink-0">
      <button type="button" onClick={() => { setError(''); setMenu(!menu); }} disabled={busy} aria-haspopup="menu" aria-expanded={menu} aria-label="Project Photos picture" title="Picture" data-testid="site-picture" className="block rounded-full relative hover:opacity-90">
        <SitePicture token={token} id={id} className="w-10 h-10" />
        {busy && <span className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center"><Loader2 className="w-5 h-5 text-white animate-spin" /></span>}
      </button>
      {menu && (
        <>
          <span className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
          <span className="absolute left-0 top-full mt-2 z-50">
            <span role="menu" aria-label="Project Photos picture" className="liquid-glass liquid-glass-in rounded-[22px] p-1.5 w-[210px] block">
              {error && <span role="alert" className="block px-3 py-2 text-sm text-rose-700">{error}</span>}
              {id && <button type="button" role="menuitem" onClick={() => { setMenu(false); setViewing(true); }} className={`${item} text-slate-800`}><Eye className="w-4 h-4" />View picture</button>}
              <button type="button" role="menuitem" onClick={() => { setMenu(false); file.current?.click(); }} className={`${item} text-slate-800`}><Camera className="w-4 h-4" />{id ? 'Change picture' : 'Add picture'}</button>
              {id && <button type="button" role="menuitem" onClick={async () => { setMenu(false); let bad = ''; await siteDelete(token, '/picture', 'Remove the picture of Project Photos?', (s) => (bad = s)); if (bad) { setError(bad); setMenu(true); } }} className={`${item} text-rose-700`}><Trash2 className="w-4 h-4" />Remove picture</button>}
            </span>
          </span>
        </>
      )}
      <input ref={file} type="file" accept={PHOTO_TYPES} hidden data-testid="site-picture-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setCrop(f); }} />
      {crop && <PhotoCropSheet file={crop} title="Project Photos picture" maxSide={640} onCancel={() => setCrop(null)} onDone={(p) => void save(p)} />}
      {viewing && id && <PhotoPopup title="Project Photos" label="Project Photos picture" onClose={() => setViewing(false)}><LargePicture token={token} id={id} /></PhotoPopup>}
    </span>
  );
};

export const PaneHeader: React.FC<{ token: string; picture?: number | null; fixedPicture?: boolean; title: string; sub: string; onBack: () => void; backOnPc?: boolean; children?: React.ReactNode }> = ({ token, picture, fixedPicture, title, sub, onBack, backOnPc, children }) => (
  <div className="pane-head shrink-0 bg-white border-b border-slate-200 px-3 md:px-5 py-2.5 flex items-center gap-2.5">
    <button type="button" onClick={onBack} aria-label="Back" title="Back" className={`p-1.5 -ml-1 text-slate-500 hover:bg-slate-100 rounded-lg ${backOnPc ? '' : 'md:hidden'}`}>
      <ArrowLeft className="w-5 h-5" />
    </button>
    {fixedPicture ? <SitePicture token={token} id={picture} className="w-10 h-10" /> : <PictureButton token={token} id={picture} />}
    <div className="min-w-0 flex-1">
      <h3 className="font-medium text-base leading-[21px] text-slate-900 truncate">{title}</h3>
      <p className="text-[13px] leading-[18px] text-slate-600 truncate" data-testid="site-sub">{sub}</p>
    </div>
    {children}
  </div>
);

// ---- choosing the project ----
export const ProjectSheet: React.FC<{ token: string; title?: string; selected?: number; onPick: (p: SiteProject) => void; onClose: () => void }> = ({ token, title = 'Which project?', selected, onPick, onClose }) => {
  const [data, setData] = useState<{ projects: SiteProject[]; mine: number[]; last: Record<string, string> } | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const kb = useKeyboardGap(true);
  useBackButtonClose(true, onClose);
  useEffect(() => {
    siteCall(token, '/projects').then(setData).catch((e) => setError(e.message));
  }, [token]);
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (p: SiteProject) => words.every((w) => `${p.name} ${p.place}`.toLowerCase().includes(w));
  const mine = (data?.mine || []).map((id) => data!.projects.find((p) => p.id === id)!).filter((p) => p && hit(p));
  const rest = (data?.projects || []).filter((p) => !data!.mine.includes(p.id) && hit(p));
  const row = (p: SiteProject) => {
    const last = data?.last[p.id];
    const sub = [p.place, last ? `last sent ${dayLabel(`${last}T12:00:00`).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase())}` : ''].filter(Boolean).join(' · ');
    return (
      <button key={p.id} type="button" onClick={() => onPick(p)} aria-pressed={p.id === selected} data-testid="site-project" className={`w-full text-left flex items-center gap-3 px-3 py-2.5 rounded-2xl ${p.id === selected ? 'bg-blue-50' : 'hover:bg-white/50'}`}>
        <Building2 className={`w-[18px] h-[18px] shrink-0 ${p.id === selected ? 'text-blue-600' : 'text-slate-600'}`} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] leading-5 font-semibold text-slate-900 break-words">{p.name}</span>
          {sub && <span className="block text-[13px] leading-[18px] text-slate-700 truncate">{sub}</span>}
        </span>
        {p.id === selected && <Check className="w-[18px] h-[18px] shrink-0 text-blue-600" />}
      </button>
    );
  };
  return (
    <div data-kb-self="" className="fixed inset-0 z-[400] liquid-glass-backdrop flex items-end sm:items-center justify-center p-2 sm:p-4" style={{ paddingBottom: kb.gap ? kb.gap + 8 : `calc(${safeBottom} + 8px)`, paddingTop: 'calc(var(--native-safe-area-inset-top,env(safe-area-inset-top,0px)) + 1.5rem)' }} onClick={onClose}>
      <div className="w-full sm:max-w-md max-h-full flex" onClick={(e) => e.stopPropagation()}>
        <div role="dialog" aria-label={title} className="liquid-glass liquid-glass-in rounded-[32px] w-full flex flex-col overflow-hidden px-3.5 pt-4 pb-3 sm:max-h-[80vh]">
          <div className="flex items-center justify-between px-1.5 pb-3">
            <h3 className="text-[17px] font-bold text-slate-900">{title}</h3>
            <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-700"><X className="w-4 h-4" /></button>
          </div>
          <label className="flex items-center gap-2.5 h-11 rounded-[14px] px-3 bg-white border border-slate-300 focus-within:border-blue-500">
            <Search className="w-[18px] h-[18px] shrink-0 text-slate-500" />
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a few letters…" aria-label="Search project" autoFocus={window.innerWidth >= 768} data-testid="site-project-search" className="flex-1 min-w-0 bg-transparent outline-none text-base text-slate-900 placeholder:text-slate-500"
              onKeyDown={(e) => { const f = [...mine, ...rest][0]; if (e.key === 'Enter' && !e.nativeEvent.isComposing && words.length && f) onPick(f); }} />
          </label>
          <div className="flex-1 min-h-0 overflow-y-auto pt-1">
            {error && <p className="px-2 py-4 text-sm text-rose-700">{error}</p>}
            {!data && !error && <p className="px-2 py-4 text-sm text-slate-600">Loading…</p>}
            {mine.length > 0 && <p className="px-2 pt-2.5 pb-1 text-[13px] font-semibold text-slate-700">Your projects</p>}
            {mine.length > 0 && <div className="liquid-glass-inset rounded-[20px] p-1">{mine.map(row)}</div>}
            {rest.length > 0 && <p className="px-2 pt-2.5 pb-1 text-[13px] font-semibold text-slate-700">All projects</p>}
            {rest.length > 0 && <div className="liquid-glass-inset rounded-[20px] p-1">{rest.map(row)}</div>}
            {data && !mine.length && !rest.length && <p className="px-2 py-4 text-sm text-slate-700">No project matches “{text.trim()}”.</p>}
          </div>
        </div>
      </div>
    </div>
  );
};

// ---- what a sender sees ----
const Grid: React.FC<{ n: number; cell: (i: number) => React.ReactNode }> = ({ n, cell }) => {
  const shown = Math.min(n, 4);
  return (
    <div className={`grid gap-[3px] rounded-[14px] overflow-hidden ${n === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
      {Array.from({ length: shown }, (_, i) => (
        <div key={i} className={`relative ${n === 1 ? 'h-52' : n === 3 && i === 2 ? 'col-span-2 h-28' : 'h-28'}`}>
          {cell(i)}
          {i === 3 && n > 4 && <span className="absolute inset-0 bg-black/50 text-white text-xl font-semibold flex items-center justify-center pointer-events-none">+{n - 4}</span>}
        </div>
      ))}
    </div>
  );
};

const SenderView: React.FC<{ token: string; user: User; picture: number | null; onBack: () => void; backOnPc: boolean }> = ({ token, user, picture, onBack, backOnPc }) => {
  const [posts, setPosts] = useState<SitePost[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<AttachDraft[] | null>(null);
  const [project, setProject] = useState<SiteProject | null>(null);
  const [picking, setPicking] = useState(false);
  const [camera, setCamera] = useState(false);
  const [view, setView] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  // The phone's own camera, where the one inside the app can't take a real photo.
  const phoneCamera = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const wallpaper = useDefaultWallpaper();
  const queue = useSyncExternalStore(watchSending, sendingPosts);
  const sending = queue.filter((p) => p.userId === user.id && p.project);

  const load = useCallback(async () => {
    try {
      const d = await siteCall<{ posts: SitePost[]; more: boolean }>(token, '/mine');
      setError('');
      // Older ones already on screen stay.
      setPosts((cur) => [...d.posts, ...(cur || []).filter((p) => d.posts.length > 0 && p.id < d.posts[d.posts.length - 1].id)]);
      setMore((m) => (d.more ? m || d.posts.length >= 20 : false));
    } catch (e: any) {
      setError(e.message);
    }
  }, [token]);
  useEffect(() => {
    void load();
    window.addEventListener(SITE_PHOTOS_CHANGED, load);
    return () => window.removeEventListener(SITE_PHOTOS_CHANGED, load);
  }, [load]);
  // Usually the same project every day: the last one is there already.
  const usual = useCallback(
    () => siteCall(token, '/projects').then((d) => setProject((p) => p || d.projects.find((x: SiteProject) => x.id === d.mine[0]) || null)).catch(() => {}),
    [token]
  );
  useEffect(() => void usual(), [usual]);
  const lastId = posts?.[0]?.id;
  const lastReplies = posts?.[0]?.replies.length;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, lastReplies, sending.length]);
  const older = async () => {
    if (!posts?.length || busy) return;
    setBusy(true);
    const el = scroller.current;
    const from = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const d = await siteCall<{ posts: SitePost[]; more: boolean }>(token, `/mine?before=${posts[posts.length - 1].id}`);
      setPosts([...posts, ...d.posts]);
      setMore(d.more);
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - from));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const add = (list: File[]) => {
    const ok = list.filter((f) => PHOTO_TYPES.split(',').includes(f.type));
    setError(ok.length < list.length ? 'Only photos (JPEG, PNG, WebP) can be sent here.' : '');
    if (!ok.length) return;
    const caption = drafts?.[0]?.caption || '';
    const next = [...(drafts || []), ...ok.map((file, i) => ({ key: `s${Date.now()}-${i}`, file, caption }))];
    if (next.length > MAX_PHOTOS) setError(`Up to ${MAX_PHOTOS} photos at a time.`);
    setDrafts(next.slice(0, MAX_PHOTOS));
  };
  const change = (next: AttachDraft[]) => {
    if (!next.length) return setDrafts(null);
    setDrafts(oneCaption(drafts || [], next));
  };
  const post = (list: AttachDraft[]) => {
    if (!project) return setPicking(true);
    if (list.some((d) => !PHOTO_TYPES.split(',').includes(d.file.type))) return setError('Only photos (JPEG, PNG, WebP) can be sent here.');
    sendSitePhotos(token, user.id, project, (list[0]?.caption || '').trim(), list.map((d) => d.file));
    setDrafts(null);
  };
  const write = async () => {
    const t = text.trim();
    if (!t || busy || !posts?.length) return;
    setBusy(true);
    try {
      await siteCall(token, `/posts/${posts[0].id}/replies`, 'POST', { text: t });
      setText('');
      siteChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const shown = useMemo(() => [...(posts || [])].reverse(), [posts]);
  const items = useMemo(() => viewerItems(shown), [shown]);
  const bubble = (name: string, body: React.ReactNode, key: React.Key) => (
    <div key={key} className="ml-14 md:ml-auto mr-3 mb-1.5 md:w-[380px] rounded-[18px] bg-[#ffeadb] p-[7px]" data-testid="site-own-post">
      <div className="flex items-center gap-1.5 px-1.5 pt-0.5 pb-2 text-sm font-bold text-[#a8420a]">
        <Building2 className="w-[17px] h-[17px] shrink-0" />
        <span className="min-w-0 break-words">{name}</span>
      </div>
      {body}
    </div>
  );

  return (
    <>
      <PaneHeader token={token} picture={picture} title="Project Photos" sub="Only the photo team sees these" onBack={onBack} backOnPc={backOnPc} />
      <div ref={scroller} className="chat-thread flex-1 min-h-0 overflow-y-auto" data-wallpaper={wallpaper} style={{ background: wallpaperCss(wallpaper) }} data-testid="site-sender">
        <div className="min-h-full flex flex-col justify-end py-3">
          {more && <button type="button" onClick={older} disabled={busy} className={`${whiteBtn} mx-auto mb-2`}>Older photos</button>}
          {!posts && !error && <Loader2 className="w-6 h-6 mx-auto my-10 text-slate-500 animate-spin" />}
          {posts && !posts.length && !sending.length && (
            <div className="m-auto max-w-xs text-center rounded-2xl bg-white px-6 py-5">
              <Camera className="w-8 h-8 mx-auto text-blue-600" />
              <p className="mt-2 text-[15px] font-semibold text-slate-900">Send today’s project photos here</p>
              <p className="mt-1 text-sm text-slate-600">Take or choose the photos, check the project, and send. The photo team gets them.</p>
              <button type="button" onClick={() => files.current?.click()} className={`${orangeBtn} mt-3`}>Choose photos</button>
            </div>
          )}
          {shown.map((p, i) => (
            <React.Fragment key={p.id}>
              {(!i || shown[i - 1].date !== p.date) && (
                <div className="text-center my-2.5"><span className="inline-block rounded-[9px] bg-white px-3 py-1 text-[13px] text-slate-600">{dayLabel(`${p.date}T12:00:00`)}</span></div>
              )}
              {bubble(p.project_name, (
                <>
                  <Grid n={p.photos.length} cell={(k) => <SiteThumb token={token} id={p.photos[k]} className="w-full h-full" onClick={() => setView(-p.photos[k])} />} />
                  {p.note && (
                    <div className="flex items-start gap-1 pl-1.5 pt-2 pr-1">
                      <p className="flex-1 min-w-0 text-[15px] leading-snug text-slate-900 whitespace-pre-wrap break-words">{p.note}</p>
                      <DeleteBtn label="Delete text" onClick={() => void deleteCaption(token, p, setError)} className="-my-1" />
                    </div>
                  )}
                  <div className="flex items-center gap-2 px-1 pt-1.5 pb-0.5">
                    <StatusPill status={p.status} handler={p.handler} />
                    <span className="flex-1" />
                    <DeleteBtn label="Delete this post" onClick={() => void deletePost(token, p, setError)} />
                    <span className="text-xs text-slate-600">{timeOnly(p.created_at)}</span>
                  </div>
                </>
              ), p.id)}
              {p.replies.map((r) => (
                <div key={r.id} className={`mb-1.5 max-w-[78%] w-fit rounded-2xl px-3 py-2 ${r.user_id === user.id ? 'ml-auto mr-3 bg-[#ffeadb]' : 'ml-3 bg-white'}`} data-testid="site-reply">
                  {r.user_id !== user.id && <p className="text-[13px] font-semibold text-teal-700">{r.name}</p>}
                  {r.photos?.length > 0 && <div className="w-[230px] max-w-full my-1"><Grid n={r.photos.length} cell={(k) => <SiteThumb token={token} id={r.photos[k]} className="w-full h-full" onClick={() => setView(-r.photos[k])} />} /></div>}
                  {r.body && (
                    <div className="flex items-start gap-1">
                      <p className="flex-1 min-w-0 text-[15px] leading-snug text-slate-900 whitespace-pre-wrap break-words">{r.body}</p>
                      {r.photos.length > 0 && <DeleteBtn label="Delete text" onClick={() => void deleteReply(token, r, setError, true)} className="-my-1" />}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-1 -mb-1">
                    <DeleteBtn label={r.photos.length ? 'Delete this reply' : 'Delete message'} onClick={() => void deleteReply(token, r, setError)} />
                    <span className="text-xs text-slate-600">{timeOnly(r.created_at)}</span>
                  </div>
                </div>
              ))}
            </React.Fragment>
          ))}
          {sending.map((p) => bubble(p.project!.name, (
            <>
              <Grid n={p.files.length} cell={(k) => <img src={p.files[k].url} alt="" className="w-full h-full object-cover opacity-70" />} />
              {p.note && <p className="px-1.5 pt-2 text-[15px] leading-snug text-slate-900 whitespace-pre-wrap break-words">{p.note}</p>}
              <div className="flex items-center gap-2 px-1.5 pt-2 pb-1 text-[13px]" data-testid="site-sending">
                {p.error ? (
                  <>
                    <span className="flex-1 min-w-0 text-rose-700">Not sent. {p.error}</span>
                    <button type="button" onClick={() => sendAgain(token, p.key)} className={whiteBtn}><RotateCw className="w-4 h-4" />Try again</button>
                    <button type="button" onClick={() => cancelSending(p.key)} aria-label="Remove" title="Remove" className="p-2 rounded-full text-slate-600 hover:bg-black/5"><X className="w-4 h-4" /></button>
                  </>
                ) : (
                  <span className="flex items-center gap-2 text-slate-700"><Loader2 className="w-4 h-4 animate-spin" />Sending {Math.min(p.done + 1, p.files.length)} of {p.files.length}…</span>
                )}
              </div>
            </>
          ), p.key))}
        </div>
      </div>
      {error && <p role="alert" className="shrink-0 px-4 py-2 text-sm text-rose-700 bg-rose-50" data-testid="site-error">{error}</p>}
      <div className="shrink-0 px-2 pb-2 pt-1 md:px-3 md:pb-3" style={{ background: wallpaperCss(wallpaper) }}>
        <div className="bg-white border border-slate-200/70 rounded-[26px] shadow-sm flex items-center gap-1 pl-4 pr-1.5 py-1.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void write()}
            disabled={!posts?.length}
            maxLength={2000}
            placeholder={posts?.length ? `Write about ${posts[0].project_name}…` : 'Send photos first'}
            aria-label="Message to the photo team"
            data-testid="site-text"
            className="flex-1 min-w-0 h-10 bg-transparent outline-none text-base md:text-[15px] text-slate-900 placeholder:text-slate-500"
          />
          <button type="button" onClick={() => files.current?.click()} aria-label="Choose photos" title="Choose photos" data-testid="site-attach" className="p-2.5 rounded-full text-slate-600 hover:bg-slate-100"><Paperclip className="w-5 h-5" /></button>
          {text.trim() ? (
            <button type="button" onClick={() => void write()} disabled={busy} aria-label="Send" title="Send" className="w-11 h-11 rounded-full bg-blue-600 text-white flex items-center justify-center disabled:opacity-60"><Send className="w-5 h-5" /></button>
          ) : (
            <button type="button" onClick={() => (wantsPhoneCamera() ? phoneCamera.current?.click() : navigator.mediaDevices?.getUserMedia ? setCamera(true) : files.current?.click())} aria-label="Take a photo" title="Take a photo" data-testid="site-camera" className="w-11 h-11 rounded-full bg-blue-600 text-white flex items-center justify-center"><Camera className="w-5 h-5" /></button>
          )}
        </div>
      </div>
      <input ref={files} type="file" accept={PHOTO_TYPES} multiple hidden data-testid="site-files" onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ''; }} />
      <input ref={phoneCamera} type="file" accept={PHOTO_TYPES} capture="environment" hidden data-testid="site-camera-input" onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ''; }} />
      {camera && (
        <ChatCamera canVideo={false} canRatio={user.role === 'superadmin' || !!user.can_set_chat_camera_ratio} roomName="Project Photos" onClose={() => setCamera(false)} onGallery={() => { setCamera(false); files.current?.click(); }} onUnavailable={(why) => { setCamera(false); setError(why); }}
          onSend={(file, caption) => { setCamera(false); const old = drafts || []; setDrafts([...old, { key: `c${Date.now()}`, file, caption: caption || old[0]?.caption || '' }]); }} />
      )}
      {drafts && (
        <ChatAttachPreview
          drafts={drafts}
          roomName="Project Photos"
          accept={PHOTO_TYPES}
          onChange={change}
          onCancel={async () => { if (await confirmDialog(`Discard ${drafts.length === 1 ? 'this photo' : `these ${drafts.length} photos`}?`)) setDrafts(null); }}
          onSend={post}
          canEdit={user.role === 'superadmin' || !!user.can_edit_chat_photos}
          aboveSend={(dark) => (
            <button type="button" onClick={() => setPicking(true)} data-testid="site-project-bar" className={`w-full text-left flex items-center gap-2.5 h-[52px] rounded-[18px] px-3.5 border-[1.5px] border-[#f97316] ${dark ? 'bg-[#2a2320] text-[#ffffff]' : 'bg-white text-slate-900'}`}>
              <Building2 className="w-[18px] h-[18px] shrink-0" />
              <span className="min-w-0 flex-1">
                <span className={`block text-xs leading-[14px] ${dark ? 'text-[#d8c6bb]' : 'text-slate-600'}`}>Project</span>
                <span className="block text-base leading-5 font-bold truncate">{project ? project.name : 'Choose the project'}</span>
              </span>
              <span className={`text-sm font-semibold ${dark ? 'text-[#ffb27a]' : 'text-[#b4470b]'}`}>{project ? 'Change' : 'Choose'}</span>
            </button>
          )}
        />
      )}
      {picking && <ProjectSheet token={token} selected={project?.id} onPick={(p) => { setProject(p); setPicking(false); }} onClose={() => setPicking(false)} />}
      {view != null && <ChatImageViewer token={token} images={items} startId={view} onClose={() => setView(null)} onDelete={(id) => deletePhoto(token, shown, id, (s) => { setError(s); if (s) setView(null); })} />}
    </>
  );
};

export const SitePhotos: React.FC<{ token: string; user: User; me: SiteMe | null; onBack: () => void; target: number | null; onTargetDone: () => void }> = ({ token, user, me, onBack, target, onTargetDone }) => {
  const [sending, setSending] = useState(false);
  useBackButtonClose(true, onBack);
  useBackButtonClose(sending, () => setSending(false));
  // Seen while it is open and on screen.
  const unread = me?.unread || 0;
  useEffect(() => {
    if (!unread) return;
    const seen = () => document.visibilityState === 'visible' && void siteCall(token, '/seen', 'POST', {}).then(siteChanged).catch(() => {});
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [unread, token]);
  if (!me) return <div className="flex-1 p-6 text-sm text-slate-500">Loading…</div>;
  if (!me.team || sending) return <SenderView token={token} user={user} picture={me.picture} onBack={me.team ? () => setSending(false) : onBack} backOnPc={me.team} />;
  return (
    <React.Suspense fallback={<div className="flex-1 p-6 text-sm text-slate-500">Loading…</div>}>
      <SitePhotosTeam token={token} user={user} me={me} onBack={onBack} onSend={me.send ? () => setSending(true) : undefined} target={target} onTargetDone={onTargetDone} />
    </React.Suspense>
  );
};
