/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calendar (28 Dec 2026): the month's meeting schedule, laid out like
// the printed notice (Friday first). On a computer it opens from the bar on the
// left, under Mail; on a phone from the top of the chat list. Server and
// permissions: MeetingCalendar.ts (users.can_view_chat_calendar to see it,
// users.can_manage_chat_calendar to set meetings).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Copy, Loader2, MoreVertical, Pencil, Plus, Printer, X } from 'lucide-react';
import { MailPopup as Popup, ghostBtn, inputCls, labelCls, primaryBtn } from '../mail/MailPopup';
import { SearchSelect } from '../Combobox';
import { apiUrl } from '../../lib/api';
import { confirmDialog } from '../../lib/confirmDialog';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { MONTHS, WEEK, type CalendarMonth, type Meeting, addMonths, column, dayOf, longDate, monthTitle, time12, weeksOf } from '../../lib/meetingCalendar';
import { canPrintHere, printMonth } from '../../lib/printCalendar';

/** What a tapped notification asks for: one meeting, or a whole month ("2027-01"). */
export interface CalendarTarget {
  meetingId?: number;
  month?: string;
}
type Dept = { id: number; name: string; label: string };
interface Form {
  id?: number;
  title: string;
  all: boolean;
  departments: { id: number; name: string }[];
  date: string;
  start: string;
  end: string;
  place: string;
  note: string;
  weekly: boolean;
}

const pill = 'h-10 px-4 rounded-full border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap inline-flex items-center gap-2';
const strong = 'liquid-glass-button h-10 px-4 rounded-full text-sm font-semibold whitespace-nowrap inline-flex items-center gap-2 disabled:opacity-60';
const round = 'w-10 h-10 rounded-full flex items-center justify-center text-slate-600 hover:bg-slate-100 shrink-0';
const whoFor = (m: { all: boolean; departments: { name: string }[] }) => (m.all ? 'All departments' : m.departments.map((d) => d.name).join(', ') || 'No department');

export const ChatCalendar: React.FC<{ token: string; onBack: () => void; target?: CalendarTarget | null; onTargetDone?: () => void }> = ({ token, onBack, target, onTargetDone }) => {
  const [month, setMonth] = useState<string | null>(null); // null = this month, by the server's clock
  const [data, setData] = useState<CalendarMonth | null>(null);
  const [day, setDay] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [cancelling, setCancelling] = useState<Meeting | null>(null);
  const seq = useRef(0);
  // The day to land on once the month asked for has come.
  const landOn = useRef<string | null>(null);

  const call = useCallback(
    async (path: string, method = 'GET', body?: unknown) => {
      const r = await fetch(apiUrl(`/api/calendar${path}`), { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), { code: d.code });
      return d;
    },
    [token]
  );
  const load = useCallback(
    async (m: string | null) => {
      const mine = ++seq.current;
      setLoading(true);
      try {
        const d: CalendarMonth = await call(m ? `?month=${m}` : '');
        if (mine !== seq.current) return;
        setData(d);
        setError('');
        const land = landOn.current;
        landOn.current = null;
        setDay((cur) => (land && land.startsWith(d.month) ? land : cur.startsWith(d.month) ? cur : d.today.startsWith(d.month) ? d.today : `${d.month}-01`));
      } catch (e: any) {
        if (mine === seq.current) setError(navigator.onLine === false ? 'No connection. The calendar opens when you are online again.' : e.message);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [call]
  );
  useEffect(() => void load(month), [load, month]);
  // Someone may have changed it while this window was in the background.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && void load(month);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
    };
  }, [load, month]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(t);
  }, [notice]);
  useBackButtonClose(true, onBack);
  useBackButtonClose(menu, () => setMenu(false));

  const goTo = useCallback(
    (date: string) => {
      landOn.current = date;
      setDay(date);
      if (data?.month === dayOf(date).month) landOn.current = null;
      setMonth(dayOf(date).month);
    },
    [data?.month]
  );
  useEffect(() => {
    if (!target) return;
    onTargetDone?.();
    if (target.month) setMonth(target.month);
    else if (target.meetingId)
      call(`/meetings/${target.meetingId}`)
        .then((m: Meeting) => {
          goTo(m.date);
          if (month === dayOf(m.date).month) void load(month);
        })
        .catch((e) => setNotice(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const shown = month || data?.month || '';
  const ready = !!data && data.month === shown;
  const manage = !!data?.can_manage;
  const mine = (m: Meeting) => m.all || m.departments.some((d) => data?.my_departments.includes(d.id));
  const on = (d: string) => (ready ? data!.meetings.filter((m) => m.date === d) : []);
  const today = data?.today || '';

  const act = async (fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    try {
      setNotice(await fn());
      await load(month);
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  };
  const share = () =>
    act(async () => {
      const d = await call(`/months/${shown}/share`, 'POST');
      return d.told ? `${monthTitle(shown)} is shared. Everyone who can see the calendar is told.` : `${monthTitle(shown)} is shared.`;
    });
  const copy = () => {
    setMenu(false);
    void act(async () => {
      const d = await call(`/months/${shown}/copy`, 'POST');
      return `${d.copied} ${d.copied === 1 ? 'meeting' : 'meetings'} copied.${d.skipped.length ? ` Not copied (holiday, or no such day this month): ${d.skipped.join(', ')}.` : ''}`;
    });
  };
  const print = () => {
    setMenu(false);
    if (ready) void printMonth(data!);
  };
  const add = () => setForm({ title: '', all: false, departments: [], date: day || `${shown}-01`, start: '09:30', end: '10:30', place: '', note: '', weekly: false });
  const edit = (m: Meeting) => setForm({ id: m.id, title: m.title, all: m.all, departments: m.departments, date: m.date, start: m.start, end: m.end || '', place: m.place, note: m.note, weekly: false });
  const saved = (date: string, text: string) => {
    setForm(null);
    setCancelling(null);
    setNotice(text);
    goTo(date);
    if (dayOf(date).month === shown) void load(shown);
  };

  const cell = (d: string) => {
    const list = on(d);
    const holiday = ready ? data!.holidays[d] : undefined;
    const isToday = d === today;
    const picked = d === day;
    const room = list.length > 3 ? 2 : 3;
    return (
      <button
        key={d}
        type="button"
        onClick={() => setDay(d)}
        onDoubleClick={() => manage && add()}
        aria-pressed={picked}
        aria-label={`${longDate(d)}${holiday ? `, ${holiday}` : ''}, ${list.length} ${list.length === 1 ? 'meeting' : 'meetings'}`}
        data-testid="cal-day"
        data-date={d}
        className={`min-w-0 flex flex-col text-left max-md:h-[52px] max-md:items-center max-md:rounded-2xl max-md:pt-1 max-md:gap-0.5 md:p-1.5 md:gap-1 md:border-l md:first:border-l-0 border-slate-200 hover:bg-slate-50 ${holiday ? 'md:bg-slate-100/70' : ''} ${picked ? 'md:ring-2 md:ring-inset md:ring-violet-500' : ''}`}
      >
        <span className="flex items-center gap-2 min-w-0 max-md:contents">
          <span className={`w-[30px] h-[30px] md:w-[26px] md:h-[26px] shrink-0 rounded-full flex items-center justify-center text-[15px] md:text-[13px] font-semibold ${isToday ? 'bg-violet-600 text-white' : holiday ? 'text-slate-500' : 'text-slate-800'} ${picked ? 'max-md:ring-2 max-md:ring-violet-500 max-md:ring-offset-2' : ''}`}>{+d.slice(8)}</span>
          {holiday && <span className="hidden md:block flex-1 min-w-0 truncate text-right pr-1 text-xs text-slate-500">{holiday}</span>}
        </span>
        {list.slice(0, room).map((m) => (
          <span
            key={m.id}
            title={`${time12(m.start)} ${m.title}`}
            className={`hidden md:block truncate rounded-lg px-2 py-[3px] text-[13px] leading-[18px] ${m.cancelled ? 'line-through text-slate-500 bg-slate-50' : mine(m) ? 'bg-violet-100 text-violet-800 font-semibold' : 'bg-slate-100 text-slate-700 font-medium'}`}
          >
            {m.title}
          </span>
        ))}
        {list.length > room && <span className="hidden md:block pl-2 text-xs text-slate-500">+{list.length - room} more</span>}
        <span className="md:hidden flex gap-[3px] h-1.5">
          {list.filter((m) => !m.cancelled).slice(0, 3).map((m) => (
            <i key={m.id} className={`w-1.5 h-1.5 rounded-full ${mine(m) ? 'bg-violet-600' : 'bg-slate-400'}`} />
          ))}
        </span>
      </button>
    );
  };

  const count = ready ? data!.meetings.length : 0;
  const dayList = on(day);
  const canPrint = canPrintHere() && ready && (data!.shared || manage);
  const canCopy = manage && ready && !data!.shared && !count;
  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-white text-slate-800 text-sm" data-testid="chat-calendar">
      <div className="flex items-center gap-0 md:gap-1.5 px-2 md:px-5 pt-2.5 md:pt-3.5 pb-1.5 md:pb-3">
        <button type="button" onClick={onBack} aria-label="Back" className={`${round} md:hidden`}><ArrowLeft className="w-5 h-5" /></button>
        <button type="button" onClick={() => setMonth(addMonths(shown, -1))} disabled={!shown} aria-label="Previous month" className={round}><ChevronLeft className="w-5 h-5" /></button>
        <h2 aria-live="polite" className="flex-1 md:flex-none md:min-w-[190px] text-center md:text-left font-bold text-slate-900 text-lg md:text-[22px] md:leading-8 md:pl-1">{shown ? monthTitle(shown) : 'Calendar'}</h2>
        <button type="button" onClick={() => setMonth(addMonths(shown, 1))} disabled={!shown} aria-label="Next month" className={round}><ChevronRight className="w-5 h-5" /></button>
        <button type="button" onClick={() => today && goTo(today)} className={`${pill} max-md:hidden ml-1`}>Today</button>
        {loading && data && <Loader2 className="w-4 h-4 animate-spin text-slate-400 hidden md:block ml-2" aria-label="Loading" />}
        <span className="hidden md:block flex-1" />
        <div className={`relative ${canPrint || canCopy ? '' : 'md:hidden'}`}>
          <button type="button" onClick={() => setMenu((v) => !v)} aria-label="More options" aria-haspopup="menu" aria-expanded={menu} data-testid="cal-menu" className={round}><MoreVertical className="w-5 h-5" /></button>
          {menu && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setMenu(false)} />
              <div className="absolute right-0 top-full mt-1 w-56 z-30">
                <div role="menu" className="liquid-glass solid-pop liquid-glass-in rounded-[22px] p-1.5">
                  {(
                    [
                      ['Today', CalendarDays, () => { setMenu(false); if (today) goTo(today); }, true],
                      ['Print the month', Printer, print, canPrint],
                      ['Copy last month', Copy, copy, canCopy]
                    ] as [string, React.ComponentType<{ className?: string }>, () => void, boolean][]
                  )
                    .filter((x) => x[3])
                    .map(([label, Icon, run]) => (
                      <button key={label} type="button" role="menuitem" onClick={run} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-left hover:bg-slate-100 ${label === 'Today' ? 'md:hidden' : ''}`}>
                        <Icon className="w-[18px] h-[18px] text-slate-500" /> {label}
                      </button>
                    ))}
                </div>
              </div>
            </>
          )}
        </div>
        {manage && (
          <button type="button" onClick={add} data-testid="cal-new" className={`${strong} max-md:hidden`}><Plus className="w-[18px] h-[18px]" /> New meeting</button>
        )}
      </div>

      {notice && (
        <div role="status" data-testid="cal-notice" className="mx-3 md:mx-5 mb-2 md:mb-3 rounded-3xl bg-slate-800 text-white pl-5 pr-2 py-2 flex items-center gap-2">
          <span className="flex-1 min-w-0">{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss" className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"><X className="w-4 h-4" /></button>
        </div>
      )}
      {error && (
        <div role="alert" className="mx-3 md:mx-5 mb-2 md:mb-3 rounded-3xl bg-rose-50 text-rose-800 pl-5 pr-2 py-2 flex items-center gap-3">
          <span className="flex-1 min-w-0">{error}</span>
          <button type="button" onClick={() => void load(month)} className={pill}>Try again</button>
        </div>
      )}
      {ready && !data!.shared && (
        <div data-testid="cal-unshared" className="mx-3 md:mx-5 mb-2 md:mb-3 rounded-3xl bg-violet-50 text-violet-900 pl-5 pr-2 py-2 min-h-[56px] flex items-center gap-3">
          <span className="flex-1 min-w-0">
            {!manage ? `The schedule for ${monthTitle(shown)} is not out yet.` : count ? `${count} ${count === 1 ? 'meeting' : 'meetings'}. Only people who can set meetings see this month until you share it.` : 'Nothing set for this month yet.'}
          </span>
          {manage && (count ? <button type="button" onClick={share} disabled={busy} data-testid="cal-share" className={strong}>Share</button> : <button type="button" onClick={copy} disabled={busy} data-testid="cal-copy" className={pill}>Copy last month</button>)}
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col md:flex-row max-md:overflow-y-auto max-md:pb-24">
        <div className="md:flex-1 min-w-0 flex flex-col px-2.5 md:px-5 pb-2 md:pb-5 md:overflow-auto">
          <div className="grid grid-cols-7 text-xs font-semibold text-slate-500">
            {WEEK.map((w) => (
              <div key={w} className="py-1.5 text-center md:text-left md:px-2.5"><abbr title={w} className="no-underline">{w.slice(0, 3)}</abbr></div>
            ))}
          </div>
          <div className={`md:flex-1 md:min-h-[520px] flex flex-col md:border border-slate-200 md:rounded-[18px] md:overflow-hidden transition-opacity ${ready ? '' : 'opacity-50'}`}>
            {shown &&
              weeksOf(shown).map((w, i) => (
                <div key={i} className="grid grid-cols-7 md:flex-1 md:min-h-[92px] md:border-t md:first:border-t-0 border-slate-200">
                  {w.map((d, j) => (d ? cell(d) : <div key={`e${j}`} className="md:border-l md:first:border-l-0 border-slate-200 md:bg-slate-50/60" />))}
                </div>
              ))}
          </div>
        </div>

        <aside className="md:w-[300px] lg:w-[320px] shrink-0 border-t md:border-t-0 md:border-l border-slate-200 px-[18px] md:px-5 py-4 md:pt-1.5 md:overflow-y-auto">
          {day && day.startsWith(shown) && (
            <>
              <h3 className="text-base font-bold text-slate-900" data-testid="cal-day-title">{day === today ? 'Today, ' : ''}{longDate(day, day !== today)}</h3>
              {ready && data!.holidays[day] && <p className="text-slate-500">{data!.holidays[day]}</p>}
              {ready && !dayList.length && (data!.shared || manage) && <p className="py-3 text-slate-500">No meetings</p>}
              <ul>
                {dayList.map((m) => (
                  <li key={m.id} data-testid="cal-item" className="flex gap-3 py-3.5 border-t first:border-t-0 border-slate-100">
                    <div className="w-[66px] shrink-0 tabular-nums">
                      <div className="font-semibold">{time12(m.start)}</div>
                      {m.end && <div className="text-slate-500">{time12(m.end)}</div>}
                    </div>
                    <div className="flex-1 min-w-0 break-words">
                      <div className={`text-[15px] font-semibold ${m.cancelled ? 'line-through text-slate-500' : 'text-slate-900'}`}>{m.title}</div>
                      <div className="text-slate-500">{whoFor(m)}</div>
                      {m.place && <div className="text-slate-500">{m.place}</div>}
                      {m.note && <div className="whitespace-pre-line mt-0.5">{m.note}</div>}
                      {m.cancelled && <div className="font-semibold text-rose-700">Cancelled: {m.cancel_reason}</div>}
                    </div>
                    {manage && !m.cancelled && (
                      <button type="button" onClick={() => edit(m)} aria-label={`Edit ${m.title}`} className={`${round} -mt-2 -mr-2.5`}><Pencil className="w-[18px] h-[18px]" /></button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {ready && data!.next && (
            <div className="mt-4 pt-4 border-t border-slate-200" data-testid="cal-next">
              <div className="text-xs font-semibold text-slate-500 mb-1">Your next meeting</div>
              <button type="button" onClick={() => goTo(data!.next!.date)} className="text-left hover:underline font-semibold text-slate-900 break-words">{data!.next.title}</button>
              <div className="text-slate-500">{longDate(data!.next.date)}, {time12(data!.next.start)}</div>
            </div>
          )}
        </aside>
      </div>
      {manage && (
        <button type="button" onClick={add} aria-label="New meeting" className="md:hidden liquid-glass-button !absolute right-4 bottom-[calc(1.25rem+var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] z-10 w-14 h-14 rounded-full flex items-center justify-center"><Plus className="w-6 h-6" /></button>
      )}
      {form && <MeetingForm key={form.id || 'new'} initial={form} call={call} shared={!!data?.shared && ready} onClose={() => setForm(null)} onSaved={saved} onCancelMeeting={(id) => { const m = data?.meetings.find((x) => x.id === id); if (m) { setForm(null); setCancelling(m); } }} />}
      {cancelling && <CancelMeeting meeting={cancelling} call={call} onClose={() => setCancelling(null)} onDone={(text) => saved(cancelling.date, text)} />}
    </div>
  );
};

type Call = (path: string, method?: string, body?: unknown) => Promise<any>;

const MeetingForm: React.FC<{ initial: Form; call: Call; shared: boolean; onClose: () => void; onSaved: (date: string, text: string) => void; onCancelMeeting: (id: number) => void }> = ({ initial, call, shared, onClose, onSaved, onCancelMeeting }) => {
  const [f, setF] = useState(initial);
  const [depts, setDepts] = useState<Dept[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The title follows the first department until it is written by hand.
  const own = useRef(!!initial.title);
  const set = (x: Partial<Form>) => {
    setError('');
    setF((p) => ({ ...p, ...x }));
  };
  useEffect(() => {
    call('/departments').then(setDepts).catch((e) => setError(e.message));
  }, [call]);
  const close = async () => {
    if (JSON.stringify(f) !== JSON.stringify(initial) && !(await confirmDialog('Close without saving?', { confirmLabel: 'Close', cancelLabel: 'Keep writing' }))) return;
    onClose();
  };
  const pick = (v: string) => {
    if (!v) return;
    const d = depts?.find((x) => String(x.id) === v);
    const next = v === 'all' ? { all: true, departments: [] } : d ? { all: false, departments: [...f.departments, { id: d.id, name: d.label }] } : null;
    if (!next) return;
    set({ ...next, ...(own.current || f.title ? {} : { title: v === 'all' ? '' : `${d!.name} meeting` }) });
  };
  const save = async (anyway = false): Promise<void> => {
    if (busy && !anyway) return;
    if (!f.title.trim()) return setError('Give the meeting a title.');
    if (!f.all && !f.departments.length) return setError('Pick at least one department.');
    if (!f.date) return setError('Pick a date.');
    if (!f.start) return setError('Pick a start time.');
    if (f.end && f.end <= f.start) return setError('The end time must be after the start time.');
    setBusy(true);
    setError('');
    try {
      const d = await call(f.id ? `/meetings/${f.id}` : '/meetings', f.id ? 'PUT' : 'POST', { ...f, departments: f.departments.map((x) => x.id), anyway });
      const n = d.ids?.length || 1;
      onSaved(f.date, `${n > 1 ? `${n} meetings saved.` : 'Saved.'}${d.told ? ` ${f.all ? 'Everyone' : f.departments.map((x) => x.name).join(', ')} will be told.` : ''}`);
    } catch (e: any) {
      if (e.code === 'CHECK_FIRST') {
        if (await confirmDialog(`${e.message} Save it anyway?`, { confirmLabel: 'Save anyway', cancelLabel: 'Go back', tone: 'default' })) return save(true);
      } else setError(e.message);
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!f.id || !(await confirmDialog(`Remove ${initial.title}? This month is not shared yet, so nobody else has seen it.`, { confirmLabel: 'Remove', tone: 'danger' }))) return;
    try {
      await call(`/meetings/${f.id}`, 'DELETE');
      onSaved(initial.date, 'Removed.');
    } catch (e: any) {
      setError(e.message);
    }
  };
  const left = (depts || []).filter((d) => !f.departments.some((x) => x.id === d.id));
  return (
    <Popup
      title={f.id ? 'Edit meeting' : 'New meeting'}
      size="md"
      onClose={() => void close()}
      footer={
        <>
          {f.id && (
            <button type="button" onClick={() => (shared ? onCancelMeeting(f.id!) : void remove())} className="mr-auto px-3 py-2 rounded-full text-sm font-semibold text-rose-700 hover:bg-rose-50">{shared ? 'Cancel meeting' : 'Remove'}</button>
          )}
          <button type="button" onClick={() => void save()} disabled={busy} data-testid="cal-save" className={primaryBtn}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save</button>
        </>
      }
    >
      <div className="space-y-3" data-testid="cal-form">
        <div>
          <span className={labelCls}>Departments</span>
          {(f.all || f.departments.length > 0) && (
            <div className="flex flex-wrap gap-1.5 mb-1.5">
              {(f.all ? [{ id: 0, name: 'All departments' }] : f.departments).map((d) => (
                <span key={d.id} className="h-8 pl-3 pr-1 rounded-full bg-violet-100 text-violet-800 text-sm font-semibold inline-flex items-center gap-0.5 max-w-full">
                  <span className="truncate">{d.name}</span>
                  <button type="button" aria-label={`Remove ${d.name}`} onClick={() => set(f.all ? { all: false } : { departments: f.departments.filter((x) => x.id !== d.id) })} className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"><X className="w-3.5 h-3.5" /></button>
                </span>
              ))}
            </div>
          )}
          {!f.all && (
            <SearchSelect value="" onChange={(e) => pick(e.target.value)} disabled={!depts} aria-label="Add a department" className={inputCls}>
              <option value="">{depts ? (f.departments.length ? '— Add another department —' : '— Type to search a department —') : '— Loading… —'}</option>
              {!f.departments.length && <option value="all">All departments</option>}
              {left.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </SearchSelect>
          )}
        </div>
        <div>
          <label className={labelCls} htmlFor="cal-title">Title</label>
          <input id="cal-title" value={f.title} maxLength={150} onChange={(e) => { own.current = !!e.target.value; set({ title: e.target.value }); }} placeholder="Design meeting" className={inputCls} />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-[1.4fr_1fr_1fr] gap-2.5">
          <div className="max-sm:col-span-2">
            <label className={labelCls} htmlFor="cal-date">Date</label>
            <input id="cal-date" type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cal-start">Starts</label>
            <input id="cal-start" type="time" value={f.start} onChange={(e) => set({ start: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cal-end">Ends</label>
            <input id="cal-end" type="time" value={f.end} onChange={(e) => set({ end: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={labelCls} htmlFor="cal-place">Place</label>
          <input id="cal-place" value={f.place} maxLength={150} onChange={(e) => set({ place: e.target.value })} placeholder="Meeting room 1" className={inputCls} />
        </div>
        {!f.id && f.date && (
          <div>
            <span className={labelCls}>Repeat in {MONTHS[+f.date.slice(5, 7) - 1]}</span>
            <div className="liquid-glass-inset rounded-full p-1 flex gap-1">
              {([false, true] as const).map((w) => (
                <button key={String(w)} type="button" aria-pressed={f.weekly === w} onClick={() => set({ weekly: w })} className={`flex-1 h-9 rounded-full text-sm font-semibold ${f.weekly === w ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>{w ? `Every ${WEEK[column(f.date)]}` : 'Once'}</button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className={labelCls} htmlFor="cal-note">Note</label>
          <textarea id="cal-note" rows={2} value={f.note} maxLength={1000} onChange={(e) => set({ note: e.target.value })} className={`${inputCls} resize-none`} />
        </div>
        {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}
      </div>
    </Popup>
  );
};

const CancelMeeting: React.FC<{ meeting: Meeting; call: Call; onClose: () => void; onDone: (text: string) => void }> = ({ meeting, call, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (!reason.trim()) return setError('Write why it is cancelled.');
    setBusy(true);
    try {
      const d = await call(`/meetings/${meeting.id}/cancel`, 'POST', { reason });
      onDone(`Cancelled.${d.told ? ` ${meeting.all ? 'Everyone' : whoFor(meeting)} will be told.` : ''}`);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="Cancel this meeting?"
      size="md"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose}>Back</button>
          <button type="button" onClick={() => void go()} disabled={busy} data-testid="cal-cancel" className="rounded-full px-5 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-60">Cancel meeting</button>
        </>
      }
    >
      <p className="text-sm text-slate-700 mb-3">{meeting.title}, {longDate(meeting.date)}, {time12(meeting.start)}. It stays on the calendar as cancelled, with your reason.</p>
      <label className={labelCls} htmlFor="cal-reason">Reason</label>
      <input id="cal-reason" value={reason} maxLength={300} autoFocus onChange={(e) => { setError(''); setReason(e.target.value); }} onKeyDown={(e) => e.key === 'Enter' && void go()} placeholder="Moved to next week" className={inputCls} />
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{error}</p>}
    </Popup>
  );
};
