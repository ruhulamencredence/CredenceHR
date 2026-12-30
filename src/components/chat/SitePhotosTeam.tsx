/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Project Photos for the photo team (see SitePhotos.tsx, SitePhotoRoutes.ts): the day with every project, one project day
// by day, the report, and who is in the team / which projects need photos every day.

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, Camera, Check, ChevronLeft, ChevronRight, CornerDownRight, Download, FileSpreadsheet, FolderInput, Loader2, Paperclip, RotateCw, Search, Trash2, Users, X } from 'lucide-react';
import type { User } from '../../types';
import { apiUrl } from '../../lib/api';
import { confirmDialog } from '../../lib/confirmDialog';
import { formatDate } from '../../lib/formatDate';
import { saveBlobCrossPlatform } from '../../lib/saveFile';
import { cancelSending, sendAgain, sendingPosts, sendReplyPhotos, siteCall, siteChanged, SITE_PHOTOS_CHANGED, watchSending, type SiteDeletion, type SiteMe, type SitePost, type SiteProject } from '../../lib/sitePhotos';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { SearchSelect } from '../Combobox';
import { MailPopup as Popup, inputCls, labelCls } from '../mail/MailPopup';
import { ChatAttachPreview, type AttachDraft } from './ChatAttachPreview';
import { ChatImageViewer } from './ChatImageViewer';
import { dayLabel, listTimeLabel, timeOnly } from './ChatMessageParts';
import { DeleteBtn, deleteCaption, deletePhoto, deletePost, deleteReply, oneCaption, orangeBtn, PaneHeader, PHOTO_TYPES, photos, ProjectSheet, SiteThumb, StatusPill, viewerItems, whiteBtn } from './SitePhotos';

interface DayRow extends SiteProject {
  count: number;
  photos: number[];
  senders: string[];
  at: string | null;
  instead_of: string;
  usual: string;
  last: { at: string; name: string } | null;
  status: SitePost['status'] | null;
  handler: string;
  reminded: { at: string; name: string } | null;
}
interface Day { date: string; today: string; off: string | null; rows: DayRow[]; totals: { projects: number; received: number; missing: number; done: number } }
type Show = 'all' | 'received' | 'missing' | 'done';

const shift = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const dayWord = (d: string) => {
  const w = dayLabel(`${d}T12:00:00`);
  const f = formatDate(d);
  return w === f ? f : `${w} · ${f}`;
};
const useReload = (load: () => void) =>
  useEffect(() => {
    load();
    const seen = () => document.visibilityState === 'visible' && load();
    window.addEventListener(SITE_PHOTOS_CHANGED, load);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener(SITE_PHOTOS_CHANGED, load);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [load]);
const hasWords = (text: string, hay: string) => text.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.toLowerCase().includes(w));

const SearchBox: React.FC<{ value: string; onChange: (v: string) => void; label: string; className?: string }> = ({ value, onChange, label, className = '' }) => (
  <label className={`h-[38px] px-3 rounded-xl bg-white border border-slate-200 focus-within:border-blue-500 flex items-center gap-2 ${className}`}>
    <Search className="w-4 h-4 shrink-0 text-slate-500" />
    <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="flex-1 min-w-0 bg-transparent outline-none text-base md:text-sm text-slate-900 placeholder:text-slate-500" />
  </label>
);

export const SitePhotosTeam: React.FC<{ token: string; user: User; me: SiteMe; onBack: () => void; onSend?: () => void; target: number | null; onTargetDone: () => void }> = ({ token, user, me, onBack, onSend, target, onTargetDone }) => {
  const [date, setDate] = useState<string | null>(null); // null = today, by the server's clock
  const [data, setData] = useState<Day | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [open, setOpen] = useState<number | null>(null);
  const [popup, setPopup] = useState<'members' | 'report' | null>(null);
  const [reminding, setReminding] = useState(0);
  const [team, setTeam] = useState('');
  const calendar = React.useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (target == null) return;
    if (target) setOpen(target);
    onTargetDone();
  }, [target, onTargetDone]);
  const seq = React.useRef(0);
  const load = useCallback(() => {
    const mine = ++seq.current;
    siteCall<Day>(token, `/day${date ? `?date=${date}` : ''}`)
      .then((d) => mine === seq.current && (setData(d), setError('')))
      .catch((e) => mine === seq.current && setError(e.message));
  }, [token, date]);
  useReload(load);
  const loadTeam = useCallback(() => {
    siteCall(token, '/settings').then((d) => setTeam(d.team.map((p: any) => (p.id === user.id ? 'You' : p.name)).sort((a: string) => (a === 'You' ? -1 : 0)).join(', '))).catch(() => {});
  }, [token, user.id]);
  useEffect(loadTeam, [loadTeam, popup]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 6000);
    return () => clearTimeout(t);
  }, [note]);

  const today = data?.today || '';
  const at = date || data?.date || today;
  const rows = useMemo(
    () => (data?.rows || []).filter((r) => (show === 'received' ? r.count > 0 : show === 'missing' ? !r.count : show === 'done' ? r.status === 'done' && r.count > 0 : true) && hasWords(text, `${r.name} ${r.place} ${r.senders.join(' ')} ${r.usual}`)),
    [data, show, text]
  );
  const remind = async (r: DayRow) => {
    setReminding(r.id);
    try {
      const { person } = await siteCall(token, `/remind/${r.id}`);
      if (!person) return setNote(`Nobody who can send photos is known for ${r.name} yet. Turn on “Chat: Project Photos — send” for them in Module Access.`);
      if (!(await confirmDialog(`Remind ${person.name} to send today’s photos of ${r.name}?`, { confirmLabel: 'Remind' }))) return;
      await siteCall(token, `/remind/${r.id}`, 'POST', {});
      setNote(`${person.name} has been reminded.`);
      load();
    } catch (e: any) {
      setNote(e.message);
      load();
    } finally {
      setReminding(0);
    }
  };

  if (open) return <ProjectView token={token} user={user} picture={me.picture} id={open} onBack={() => setOpen(null)} />;
  const tile = (k: Show, n: number, label: string, color: string) => (
    <button key={k} type="button" onClick={() => setShow(show === k ? 'all' : k)} aria-pressed={show === k} data-testid={`site-tile-${k}`} className={`min-w-0 flex flex-col justify-start text-left rounded-2xl border px-2.5 py-2 md:px-4 md:py-2.5 bg-white ${show === k && k !== 'all' ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200'}`}>
      <span className={`block text-[22px] md:text-2xl leading-7 font-bold ${color}`}>{n}</span>
      <span className="block text-[12.5px] md:text-[13px] leading-4 text-slate-600">{label}</span>
    </button>
  );
  return (
    <>
      <PaneHeader token={token} picture={me.picture} title="Project Photos" sub={`Team inbox${team ? ` · ${team}` : ''}`} onBack={onBack}>
        {onSend && <button type="button" onClick={onSend} aria-label="Send photos" title="Send photos" data-testid="site-go-send" className={`${whiteBtn} max-lg:px-2.5`}><Camera className="w-[18px] h-[18px]" /><span className="max-lg:hidden">Send photos</span></button>}
        <button type="button" onClick={() => setPopup('members')} aria-label="Members" title="Members" className={`${whiteBtn} max-lg:px-2.5`}><Users className="w-[18px] h-[18px]" /><span className="max-lg:hidden">Members</span></button>
        <button type="button" onClick={() => setPopup('report')} aria-label="Report" title="Report" className={`${whiteBtn} max-lg:px-2.5`}><FileSpreadsheet className="w-[18px] h-[18px]" /><span className="max-lg:hidden">Report</span></button>
      </PaneHeader>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 md:px-5 py-3.5" data-testid="site-team">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <button type="button" onClick={() => setDate(shift(at, -1))} disabled={!at} aria-label="Previous day" className={`${whiteBtn} !px-2.5`}><ChevronLeft className="w-[18px] h-[18px]" /></button>
          <span className="relative">
            <button type="button" onClick={() => { try { calendar.current?.showPicker(); } catch { calendar.current?.focus(); } }} className={whiteBtn} data-testid="site-date">{at ? dayWord(at) : '…'}</button>
            <input ref={calendar} type="date" value={at} max={today} onChange={(e) => setDate(e.target.value && e.target.value !== today ? e.target.value : null)} aria-label="Choose a day" tabIndex={-1} className="absolute inset-0 opacity-0 pointer-events-none" />
          </span>
          <button type="button" onClick={() => setDate(shift(at, 1) >= today ? null : shift(at, 1))} disabled={!at || at >= today} aria-label="Next day" className={`${whiteBtn} !px-2.5`}><ChevronRight className="w-[18px] h-[18px]" /></button>
          <span className="flex-1 max-md:hidden" />
          <SearchBox value={text} onChange={setText} label="Search project or person" className="w-full md:w-64" />
        </div>
        {note && <p role="status" className="mb-3 rounded-xl bg-sky-50 text-sky-900 text-sm px-3.5 py-2.5" data-testid="site-note">{note}</p>}
        {error && <p role="alert" className="mb-3 rounded-xl bg-rose-50 text-rose-800 text-sm px-3.5 py-2.5">{error}</p>}
        {!data && !error && <Loader2 className="w-6 h-6 mx-auto my-10 text-slate-500 animate-spin" />}
        {data && data.date === at && (
          <>
            {data.off && <p className="mb-3 rounded-xl bg-slate-100 text-slate-700 text-sm px-3.5 py-2.5" data-testid="site-off">{data.off}: no photos are expected this day.</p>}
            <div className="grid grid-cols-4 gap-2 md:gap-2.5 mb-3">
              {tile('all', data.totals.projects, 'Projects', 'text-slate-900')}
              {tile('received', data.totals.received, 'Received', 'text-emerald-700')}
              {tile('missing', data.totals.missing, 'Not received', 'text-rose-700')}
              {tile('done', data.totals.done, 'Done', 'text-slate-900')}
            </div>
            <div className="rounded-[18px] border border-slate-200 bg-white overflow-hidden divide-y divide-slate-100">
              {!rows.length && <p className="px-4 py-8 text-center text-sm text-slate-600">{data.rows.length ? 'Nothing here.' : data.off ? 'No photos came this day.' : 'No project needs photos. Choose them in Members.'}</p>}
              {rows.map((r) => (
                <div key={r.id} onClick={() => setOpen(r.id)} data-testid="site-row" className={`cursor-pointer px-3.5 md:px-4 py-2.5 min-h-[62px] flex flex-wrap items-center gap-x-3 gap-y-1 ${r.count ? 'hover:bg-slate-50' : 'bg-rose-50/60 hover:bg-rose-50'}`}>
                  <div className="min-w-0 flex-1 md:flex-none md:w-[26%]">
                    <button type="button" className="block text-left text-[15px] leading-5 font-semibold text-slate-900 break-words">{r.name}</button>
                    {r.place && <p className="text-[13px] leading-[18px] text-slate-600 truncate">{r.place}</p>}
                  </div>
                  <div className="flex gap-1 w-[124px] shrink-0 max-md:order-3">
                    {r.photos.map((id) => <SiteThumb key={id} token={token} id={id} className="w-9 h-9 rounded-[9px]" />)}
                    {!r.count && <span className="text-[13px] text-slate-600">No photo</span>}
                  </div>
                  <div className="min-w-0 flex-1 max-md:order-4 text-sm leading-5 text-slate-900">
                    {r.count ? (
                      <>
                        <p className="break-words">{r.senders.join(', ')} <span className="text-slate-600">· {photos(r.count)}</span></p>
                        <p className="text-[13px] leading-[18px] text-slate-600">{[r.instead_of && `in place of ${r.instead_of}`, r.at && timeOnly(r.at)].filter(Boolean).join(' · ')}</p>
                      </>
                    ) : (
                      <>
                        {r.usual && <p className="text-slate-700">Usually {r.usual}</p>}
                        <p className="text-[13px] leading-[18px] text-slate-600">{r.reminded ? `Reminded ${r.reminded.name}, ${timeOnly(r.reminded.at)}` : r.last ? `Last photos: ${dayLabel(r.last.at)}, ${timeOnly(r.last.at)}` : 'No photos yet'}</p>
                      </>
                    )}
                  </div>
                  <span aria-hidden className="md:hidden order-2 basis-full h-0" />
                  <div className="shrink-0 max-md:order-1">
                    {r.count && r.status ? <StatusPill status={r.status} handler={r.handler} /> : at === today ? (
                      <button type="button" disabled={reminding === r.id} onClick={(e) => { e.stopPropagation(); void remind(r); }} className={whiteBtn}><Bell className="w-[18px] h-[18px]" />Remind</button>
                    ) : <span className="rounded-full px-2.5 py-1 text-[12.5px] font-semibold bg-rose-100 text-rose-800">Not received</span>}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {popup === 'members' && <Settings token={token} me={me} onClose={() => setPopup(null)} />}
      {popup === 'report' && <Report token={token} today={today} onClose={() => setPopup(null)} />}
    </>
  );
};

// ---- one project, day by day ----
const ProjectView: React.FC<{ token: string; user: User; picture: number | null; id: number; onBack: () => void }> = ({ token, user, picture, id, onBack }) => {
  const [data, setData] = useState<any>(null);
  const [span, setSpan] = useState(1); // how many two-week pages
  const [error, setError] = useState('');
  const [view, setView] = useState<number | null>(null);
  const [moving, setMoving] = useState<SitePost | null>(null);
  const [zip, setZip] = useState(false);
  useBackButtonClose(true, onBack);
  const load = useCallback(async () => {
    try {
      let out: any = null;
      let to = '';
      for (let i = 0; i < span; i++) {
        const d = await siteCall(token, `/project/${id}${to ? `?to=${to}` : ''}`);
        out = out ? { ...out, from: d.from, older: d.older, days: [...out.days, ...d.days] } : d;
        to = shift(d.from, -1);
      }
      setData(out);
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }, [token, id, span]);
  const again = useCallback(() => void load(), [load]);
  useReload(again);
  const posts: SitePost[] = useMemo(() => (data?.days || []).flatMap((d: any) => d.posts), [data]);
  const items = useMemo(() => viewerItems(posts), [posts]);
  const act = async (fn: () => Promise<any>) => {
    setError('');
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    }
    siteChanged();
  };
  const p: SiteProject | undefined = data?.project;
  return (
    <>
      <PaneHeader token={token} picture={picture} fixedPicture title={p?.name || 'Project Photos'} sub={['Project Photos', p?.place].filter(Boolean).join(' · ')} onBack={onBack} backOnPc>
        {posts.length > 0 && <button type="button" onClick={() => setZip(true)} aria-label="Download all" title="Download all" className={`${whiteBtn} max-lg:px-2.5`}><Download className="w-[18px] h-[18px]" /><span className="max-lg:hidden">Download all</span></button>}
      </PaneHeader>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 md:px-5 py-3.5 space-y-3" data-testid="site-project-view">
        {error && <p role="alert" className="rounded-xl bg-rose-50 text-rose-800 text-sm px-3.5 py-2.5" data-testid="site-project-error">{error}</p>}
        {!data && !error && <Loader2 className="w-6 h-6 mx-auto my-10 text-slate-500 animate-spin" />}
        {data && !data.days.length && <p className="rounded-[18px] border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-600">No photos of this project in the last two weeks.</p>}
        {data?.days.map((d: any) =>
          d.posts.length ? (
            d.posts.map((o: SitePost) => (
              <div key={o.id} className="rounded-[18px] border border-slate-200 bg-white px-3.5 md:px-4 py-3.5" data-testid="site-post">
                <div className="flex flex-wrap items-center gap-2 mb-2.5">
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="text-[15px] leading-5 font-semibold text-slate-900">{dayWord(d.date)}</p>
                    <p className="text-[13px] leading-[18px] text-slate-600">{[`${o.sender_name}, ${timeOnly(o.created_at)}`, o.instead_of && `in place of ${o.instead_of}`, photos(o.photos.length)].filter(Boolean).join(' · ')}</p>
                  </div>
                  {o.status !== 'new' && <StatusPill status={o.status} handler={o.handler} />}
                  {o.status === 'new' && <button type="button" onClick={() => void act(() => siteCall(token, `/posts/${o.id}/status`, 'PUT', { status: 'working' }))} className={whiteBtn}>I’ll handle it</button>}
                  {o.status === 'working' && o.handled_by !== user.id && <button type="button" onClick={async () => { if (await confirmDialog(`${o.handler} is on it. Take it over?`)) void act(() => siteCall(token, `/posts/${o.id}/status`, 'PUT', { status: 'working', take_over: true })); }} className={whiteBtn}>Take over</button>}
                  {o.status !== 'done' && <button type="button" onClick={() => void act(() => siteCall(token, `/posts/${o.id}/status`, 'PUT', { status: 'done' }))} className={orangeBtn}><Check className="w-[18px] h-[18px]" />Mark done</button>}
                  {o.status === 'done' && <button type="button" onClick={() => void act(() => siteCall(token, `/posts/${o.id}/status`, 'PUT', { status: 'new' }))} className={whiteBtn}>Open again</button>}
                  <button type="button" onClick={() => setMoving(o)} aria-label="Move to project" title="Move to another project" className={`${whiteBtn} max-xl:px-2.5`}><FolderInput className="w-[18px] h-[18px]" /><span className="max-xl:hidden">Move to project</span></button>
                  <button type="button" onClick={() => void deletePost(token, o, setError)} aria-label="Delete this post" title="Delete this post" className={`${whiteBtn} !px-2.5 hover:text-rose-700`}><Trash2 className="w-[18px] h-[18px]" /></button>
                </div>
                <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(130px,1fr))]">
                  {o.photos.map((f) => <SiteThumb key={f} token={token} id={f} onClick={() => setView(-f)} className="w-full aspect-[4/3] rounded-xl" />)}
                </div>
                {o.note && (
                  <div className="mt-2.5 flex items-start gap-1">
                    <p className="min-w-0 text-[15px] leading-snug text-slate-900 whitespace-pre-wrap break-words">{o.note}</p>
                    <DeleteBtn label="Delete text" onClick={() => void deleteCaption(token, o, setError)} className="-my-1" />
                  </div>
                )}
                <Replies token={token} user={user} post={o} onError={setError} onOpen={(f) => setView(-f)} />
              </div>
            ))
          ) : (
            <div key={d.date} className="rounded-[18px] border border-slate-200 bg-white px-4 py-3 flex items-center gap-3" data-testid="site-missing-day">
              <div className="flex-1 min-w-0">
                <p className="text-[15px] leading-5 font-semibold text-slate-900">{dayWord(d.date)}</p>
                <p className="text-[13px] leading-[18px] text-slate-600">{d.date === data.today ? 'No photo yet' : 'No photo came'}</p>
              </div>
              <span className="rounded-full px-2.5 py-1 text-[12.5px] font-semibold bg-rose-100 text-rose-800 whitespace-nowrap">Not received</span>
            </div>
          )
        )}
        {data?.older && <button type="button" onClick={() => setSpan(span + 1)} className={`${whiteBtn} mx-auto !flex`}>Older days</button>}
      </div>
      {moving && (
        <ProjectSheet token={token} title="Move to which project?" selected={moving.project_id} onClose={() => setMoving(null)}
          onPick={(to) => { const o = moving; setMoving(null); if (to.id !== o.project_id) void act(() => siteCall(token, `/posts/${o.id}/project`, 'PUT', { project_id: to.id })); }} />
      )}
      {zip && p && <ZipPopup token={token} project={p} from={data.from} to={data.today} onClose={() => setZip(false)} />}
      {view != null && items.length > 0 && <ChatImageViewer token={token} images={items} startId={view} onClose={() => setView(null)} onDelete={(f) => deletePhoto(token, posts, f, (s) => { setError(s); if (s) setView(null); })} />}
    </>
  );
};

const MAX_REPLY_PHOTOS = 10; // SITE_PHOTO_LIMITS.replyPhotos
const Replies: React.FC<{ token: string; user: User; post: SitePost; onError: (s: string) => void; onOpen: (file: number) => void }> = ({ token, user, post, onError, onOpen }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<AttachDraft[] | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const sending = useSyncExternalStore(watchSending, sendingPosts).filter((p) => p.userId === user.id && p.replyTo === post.id);
  const isPhoto = (f: File) => PHOTO_TYPES.split(',').includes(f.type);
  const add = (list: File[]) => {
    const ok = list.filter(isPhoto);
    if (ok.length < list.length) onError('Only photos (JPEG, PNG, WebP) can be sent here.');
    if (!ok.length) return;
    const caption = drafts?.[0]?.caption ?? text;
    change([...(drafts || []), ...ok.map((file, i) => ({ key: `r${Date.now()}-${i}`, file, caption }))]);
  };
  const change = (next: AttachDraft[]) => {
    if (next.length > MAX_REPLY_PHOTOS) onError(`Up to ${MAX_REPLY_PHOTOS} photos in a reply.`);
    setDrafts(next.length ? oneCaption(drafts || next, next).slice(0, MAX_REPLY_PHOTOS) : null);
  };
  const sendPhotos = (list: AttachDraft[]) => {
    if (!list.every((d) => isPhoto(d.file))) return onError('Only photos (JPEG, PNG, WebP) can be sent here.');
    onError('');
    sendReplyPhotos(token, user.id, post.id, (list[0]?.caption || '').trim(), list.map((d) => d.file));
    setDrafts(null);
    setText('');
  };
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await siteCall(token, `/posts/${post.id}/replies`, 'POST', { text });
      setText('');
      onError('');
    } catch (e: any) {
      onError(e.message);
    }
    setBusy(false);
    siteChanged();
  };
  return (
    <div className="mt-3 pt-3 border-t border-slate-100">
      {post.replies.map((r) => (
        <div key={r.id} className="mb-2.5 text-sm">
          <p className="flex flex-wrap items-center gap-x-1.5"><b className="font-semibold text-slate-900">{r.name}</b> <span className="text-[13px] text-slate-600">{listTimeLabel(r.created_at)}{listTimeLabel(r.created_at) !== timeOnly(r.created_at) ? `, ${timeOnly(r.created_at)}` : ''}</span><DeleteBtn label={r.photos.length ? 'Delete this reply' : 'Delete message'} onClick={() => void deleteReply(token, r, onError)} className="-my-1" /></p>
          {r.photos?.length > 0 && <div className="flex flex-wrap gap-2 my-1.5">{r.photos.map((f) => <SiteThumb key={f} token={token} id={f} onClick={() => onOpen(f)} className="w-[138px] aspect-[4/3] rounded-xl" />)}</div>}
          {r.body && (
            <div className="flex items-start gap-1">
              <p className="min-w-0 text-slate-900 whitespace-pre-wrap break-words">{r.body}</p>
              {r.photos.length > 0 && <DeleteBtn label="Delete text" onClick={() => void deleteReply(token, r, onError, true)} className="-my-1" />}
            </div>
          )}
        </div>
      ))}
      {sending.map((p) => (
        <div key={p.key} className="mb-2.5 text-sm" data-testid="site-reply-sending">
          <div className="flex flex-wrap gap-2 my-1.5">{p.files.map((f) => <img key={f.url} src={f.url} alt="" className="w-[138px] aspect-[4/3] rounded-xl object-cover opacity-70" />)}</div>
          {p.note && <p className="text-slate-900 whitespace-pre-wrap break-words">{p.note}</p>}
          {p.error ? (
            <div className="mt-1 flex items-center gap-2">
              <span className="text-rose-700">Not sent. {p.error}</span>
              <button type="button" onClick={() => sendAgain(token, p.key)} className={whiteBtn}><RotateCw className="w-4 h-4" />Try again</button>
              <button type="button" onClick={() => cancelSending(p.key)} aria-label="Remove" title="Remove" className="p-2 rounded-full text-slate-600 hover:bg-black/5"><X className="w-4 h-4" /></button>
            </div>
          ) : (
            <p className="mt-1 flex items-center gap-2 text-slate-700"><Loader2 className="w-4 h-4 animate-spin" />Sending {Math.min(p.done + 1, p.files.length)} of {p.files.length}…</p>
          )}
        </div>
      ))}
      <div className="flex gap-2" onPaste={(e) => { const l = (Array.from(e.clipboardData.files) as File[]).filter((f) => f.type.startsWith('image/')); if (l.length && post.sender_id) { e.preventDefault(); add(l); } }}>
        <button type="button" onClick={() => files.current?.click()} disabled={!post.sender_id} aria-label="Add photos" title="Add photos (or Ctrl + V)" data-testid="site-reply-attach" className={`${whiteBtn} !px-0 w-[38px] shrink-0`}><Paperclip className="w-[18px] h-[18px]" /></button>
        <input ref={files} type="file" accept={PHOTO_TYPES} multiple hidden data-testid="site-reply-files" onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ''; }} />
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void send()} maxLength={2000} disabled={!post.sender_id} placeholder={`Reply to ${post.sender_name}…`} aria-label={`Reply to ${post.sender_name}`} data-testid="site-reply-box" className="flex-1 min-w-0 h-[38px] rounded-xl border border-slate-200 bg-white px-3.5 text-base md:text-sm text-slate-900 placeholder:text-slate-500 outline-none focus:border-blue-500" />
        <button type="button" onClick={() => void send()} disabled={!text.trim() || busy} className={orangeBtn}>Send</button>
      </div>
      {drafts && <ChatAttachPreview drafts={drafts} roomName={post.sender_name} accept={PHOTO_TYPES} onChange={change} onCancel={async () => { if (await confirmDialog(`Discard ${drafts.length === 1 ? 'this photo' : `these ${drafts.length} photos`}?`)) setDrafts(null); }} onSend={sendPhotos} canEdit={user.role === 'superadmin' || !!user.can_edit_chat_photos} />}
    </div>
  );
};

const Dates: React.FC<{ from: string; to: string; max: string; onChange: (from: string, to: string) => void }> = ({ from, to, max, onChange }) => (
  <div className="grid grid-cols-2 gap-3">
    <label className={labelCls}>From<input type="date" value={from} max={max} onChange={(e) => onChange(e.target.value, to)} className={inputCls} /></label>
    <label className={labelCls}>To<input type="date" value={to} max={max} onChange={(e) => onChange(from, e.target.value)} className={inputCls} /></label>
  </div>
);

const ZipPopup: React.FC<{ token: string; project: SiteProject; from: string; to: string; onClose: () => void }> = ({ token, project, from: f0, to: t0, onClose }) => {
  const [from, setFrom] = useState(f0);
  const [to, setTo] = useState(t0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const get = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await fetch(apiUrl(`/api/site-photos/project/${project.id}/zip?from=${from}&to=${to}`), { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The download failed. Try again.');
      await saveBlobCrossPlatform(await r.blob(), `${project.name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')}_${from}_to_${to}.zip`);
      onClose();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup title="Download photos" icon={<Download className="w-4 h-4" />} size="md" onClose={onClose}
      footer={<button type="button" onClick={() => void get()} disabled={busy || !from || !to} className="liquid-glass-button rounded-full h-10 px-5 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60">{busy && <Loader2 className="w-4 h-4 animate-spin" />}{busy ? 'Making the ZIP…' : 'Download ZIP'}</button>}>
      <p className="text-sm text-slate-700 mb-3">All photos of {project.name} between these dates, in one ZIP with a folder for each day.</p>
      <Dates from={from} to={to} max={t0} onChange={(a, b) => { setFrom(a); setTo(b); }} />
      {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
    </Popup>
  );
};

const Report: React.FC<{ token: string; today: string; onClose: () => void }> = ({ token, today, onClose }) => {
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!from || !to) return;
    let live = true;
    siteCall(token, `/report?from=${from}&to=${to}`).then((d) => live && (setData(d), setError(''))).catch((e) => live && (setData(null), setError(e.message)));
    return () => { live = false; };
  }, [token, from, to]);
  const senders = (r: any) => r.senders.map((s: any) => `${s.name} (${s.days})`).join(', ');
  const excel = async () => {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.json_to_sheet(data.rows.map((r: any) => ({ Project: r.name, Place: r.place, 'Days needed': r.needed, 'Days received': r.received, 'Days missed': r.missed.length, Photos: r.photos, 'Sent by (days)': senders(r), 'Missed dates': r.missed.map((d: string) => formatDate(d)).join(', ') })));
    ws['!cols'] = [28, 28, 12, 13, 12, 9, 44, 60].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Project Photos');
    await saveBlobCrossPlatform(new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Project-Photos_${from}_to_${to}.xlsx`);
  };
  return (
    <Popup title="Project Photos report" icon={<FileSpreadsheet className="w-4 h-4" />} size="xl" onClose={onClose}
      footer={<button type="button" onClick={() => void excel().catch((e) => setError(e.message))} disabled={!data?.rows.length} className="liquid-glass-button rounded-full h-10 px-5 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60"><Download className="w-4 h-4" />Export to Excel</button>}>
      <Dates from={from} to={to} max={today} onChange={(a, b) => { setFrom(a); setTo(b); }} />
      {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
      {!data && !error && <p className="mt-3 text-sm text-slate-600">Loading…</p>}
      {data && (
        <div className="mt-3 liquid-glass-inset rounded-[20px] overflow-x-auto" data-testid="site-report">
          <table className="w-full text-sm text-slate-900">
            <thead><tr className="text-left text-[13px] text-slate-700">{['Project', 'Received', 'Missed', 'Photos', 'Sent by (days)'].map((h) => <th key={h} className="px-3.5 py-2.5 font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
            <tbody>
              {data.rows.map((r: any) => (
                <tr key={r.id} className="border-t border-slate-200/70 align-top">
                  <td className="px-3.5 py-2.5 font-semibold min-w-[140px]">{r.name}</td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">{r.received} of {Math.max(r.needed, r.received)} days</td>
                  <td className={`px-3.5 py-2.5 ${r.missed.length ? 'text-rose-700 font-semibold' : ''}`} title={r.missed.map((d: string) => formatDate(d)).join(', ')}>{r.missed.length}</td>
                  <td className="px-3.5 py-2.5">{r.photos}</td>
                  <td className="px-3.5 py-2.5 min-w-[160px]">{senders(r) || '—'}</td>
                </tr>
              ))}
              {!data.rows.length && <tr><td colSpan={5} className="px-3.5 py-6 text-center text-slate-600">Nothing in these dates.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </Popup>
  );
};

// ---- the delete log (manage): who deleted what, with the text and the photos themselves ----
const WHAT: Record<SiteDeletion['kind'], string> = { post: 'a whole post', photo: 'a photo', text: 'a caption', reply: 'a reply', reply_text: 'the text of a reply', picture: 'the picture of Project Photos' };
const DeleteLog: React.FC<{ token: string }> = ({ token }) => {
  const [rows, setRows] = useState<SiteDeletion[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (before = 0) => {
    setBusy(true);
    try {
      const d = await siteCall<{ rows: SiteDeletion[]; more: boolean }>(token, `/deletions${before ? `?before=${before}` : ''}`);
      setRows((cur) => (before ? [...(cur || []), ...d.rows] : d.rows));
      setMore(d.more);
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  }, [token]);
  useEffect(() => void load(), [load]);
  const when = (d: string) => `${formatDate(d)}, ${timeOnly(d)}`;
  const items = useMemo(() => (rows || []).flatMap((d) => d.photos.map((id, i) => ({ id: -id, sender_id: null, sender_name: d.owner || 'Photo', created_at: d.sent_at || d.at, filename: `${d.project || 'Project Photos'} deleted ${i + 1}.jpg`, caption: d.body, batch: null }))), [rows]);
  return (
    <>
      <p className="text-sm text-slate-700 mb-3">What was deleted, by whom and when. Only people who manage Project Photos see this.</p>
      {error && <p role="alert" className="mb-3 text-sm text-rose-700">{error}</p>}
      {!rows && !error && <p className="text-sm text-slate-600">Loading…</p>}
      {rows && (
        <ul className="liquid-glass-inset rounded-[20px] px-4 divide-y divide-slate-200/70" data-testid="site-delete-log">
          {!rows.length && <li className="py-4 text-sm text-slate-700">Nothing has been deleted.</li>}
          {rows.map((d) => (
            <li key={d.id} className="py-3">
              <p className="text-[15px] leading-5 text-slate-900 break-words"><b className="font-semibold">{d.by}</b> deleted {WHAT[d.kind] || 'something'}</p>
              <p className="text-[13px] leading-[18px] text-slate-700">{when(d.at)}</p>
              <p className="text-[13px] leading-[18px] text-slate-700 break-words">{[d.project, `${d.kind === 'picture' ? 'set' : 'sent'} by ${d.owner || 'a former account'}${d.sent_at ? `, ${when(d.sent_at)}` : ''}`].filter(Boolean).join(' · ')}</p>
              {d.body && <p className="mt-1.5 text-sm text-slate-900 whitespace-pre-wrap break-words">“{d.body}”</p>}
              {d.photos.length > 0 && <div className="flex flex-wrap gap-1.5 mt-2">{d.photos.map((f) => <SiteThumb key={f} token={token} id={f} label="Open deleted photo" onClick={() => setView(-f)} className="w-[72px] h-[54px] rounded-lg" />)}</div>}
              {d.replies.map((r, i) => <p key={i} className="mt-1.5 text-[13px] text-slate-700 whitespace-pre-wrap break-words"><b className="font-semibold">{r.name}:</b> {[r.body, r.photos ? photos(r.photos) : ''].filter(Boolean).join(' · ')}</p>)}
            </li>
          ))}
        </ul>
      )}
      {more && rows && <button type="button" disabled={busy} onClick={() => void load(rows[rows.length - 1].id)} className={`${whiteBtn} mt-3`}>Older</button>}
      {view != null && <ChatImageViewer token={token} images={items} startId={view} onClose={() => setView(null)} />}
    </>
  );
};

// ---- the team, and which projects need photos every day ----
const Settings: React.FC<{ token: string; me: SiteMe; onClose: () => void }> = ({ token, me, onClose }) => {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'team' | 'projects' | 'log'>('team');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => siteCall(token, '/settings').then(setData).catch((e) => setError(e.message)), [token]);
  useEffect(() => void load(), [load]);
  const act = async (path: string, body: unknown) => {
    setError('');
    try {
      await siteCall(token, path, 'PUT', body);
    } catch (e: any) {
      setError(e.message);
    }
    await load();
    siteChanged();
  };
  const line = (p: any) => [p.code, p.designation, p.department].filter(Boolean).join(' · ');
  const projects: SiteProject[] = (data?.projects || []).filter((p: SiteProject) => hasWords(text, `${p.name} ${p.place}`));
  const all = projects.length > 0 && projects.every((p) => p.daily);
  return (
    <Popup title="Project Photos" icon={<Users className="w-4 h-4" />} size="md" onClose={onClose}
      head={me.manage ? (
        <div className="px-5 pb-3"><div className="liquid-glass-inset rounded-full p-1 flex gap-1" role="tablist">
          {([['team', 'Photo team'], ['projects', 'Daily projects'], ['log', 'Delete log']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`flex-1 h-9 rounded-full text-sm font-semibold ${tab === k ? 'liquid-glass-button' : 'text-slate-700'}`}>{l}</button>)}
        </div></div>
      ) : undefined}>
      {error && <p role="alert" className="mb-3 text-sm text-rose-700">{error}</p>}
      {!data && !error && tab !== 'log' && <p className="text-sm text-slate-600">Loading…</p>}
      {tab === 'log' && me.manage && <DeleteLog token={token} />}
      {data && tab === 'team' && (
        <>
          <p className="text-sm text-slate-700 mb-3">These people see every project’s photos from their own accounts.</p>
          {me.manage && (
            <SearchSelect value="" onChange={(e) => e.target.value && void act(`/team/${e.target.value}`, { on: true })} aria-label="Add to the photo team" className={inputCls}>
              <option value="">— Add someone to the team —</option>
              {data.people.map((p: any) => <option key={p.id} value={p.id}>{[p.name, line(p)].filter(Boolean).join(' · ')}</option>)}
            </SearchSelect>
          )}
          <ul className="mt-3 liquid-glass-inset rounded-[20px] px-4 divide-y divide-slate-200/70" data-testid="site-team-list">
            {!data.team.length && <li className="py-4 text-sm text-slate-700">Nobody is in the team yet.</li>}
            {data.team.map((p: any) => (
              <li key={p.id} className="py-2.5 flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] leading-5 font-semibold text-slate-900">{p.name}{p.manager && <span className="font-normal text-slate-600"> · Manages</span>}</span>
                  {line(p) && <span className="block text-[13px] text-slate-700">{line(p)}</span>}
                </span>
                {me.manage && !p.manager && <button type="button" aria-label={`Remove ${p.name}`} title="Remove from the team" onClick={async () => { if (await confirmDialog(`Remove ${p.name} from the photo team? They will no longer see the project photos.`)) void act(`/team/${p.id}`, { on: false }); }} className="liquid-glass-chip p-2 rounded-full text-rose-700"><Trash2 className="w-4 h-4" /></button>}
              </li>
            ))}
          </ul>
          {me.manage && <p className="mt-3 flex gap-2 text-[13px] text-slate-700"><CornerDownRight className="w-4 h-4 shrink-0" /><span>{data.senders ? `${data.senders} ${data.senders === 1 ? 'person' : 'people'} can send photos.` : 'Nobody can send photos yet.'} Turn it on for others in Admin Panel → Users → Module Access: “Chat: Project Photos — send”.</span></p>}
        </>
      )}
      {data && tab === 'projects' && (
        <>
          <p className="text-sm text-slate-700 mb-3">Ticked projects need photos every working day. The others are never shown as “Not received”; photos of them can still be sent.</p>
          <div className="flex gap-2">
            <SearchBox value={text} onChange={setText} label="Search project" className="flex-1 min-w-0" />
            <button type="button" disabled={!projects.length} onClick={() => void act('/daily', { project_ids: projects.map((p) => p.id), daily: !all })} className={whiteBtn}>{all ? 'Untick all' : 'Tick all'}</button>
          </div>
          <ul className="mt-3 liquid-glass-inset rounded-[20px] px-4 divide-y divide-slate-200/70" data-testid="site-daily-list">
            {projects.map((p) => (
              <li key={p.id}><label className="py-2.5 flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={p.daily} onChange={(e) => void act('/daily', { project_ids: [p.id], daily: e.target.checked })} className="w-[18px] h-[18px] shrink-0 accent-blue-600" />
                <span className="min-w-0"><span className="block text-[15px] leading-5 font-semibold text-slate-900 break-words">{p.name}</span>{p.place && <span className="block text-[13px] text-slate-700 truncate">{p.place}</span>}</span>
              </label></li>
            ))}
            {!projects.length && <li className="py-4 text-sm text-slate-700">No project matches.</li>}
          </ul>
        </>
      )}
    </Popup>
  );
};
