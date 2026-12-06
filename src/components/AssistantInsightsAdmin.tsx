/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> MIS -> Assistant Insights (module "assistant_insights";
// Superadmin always). How the CredenceHR AI Assistant is doing over the last
// 1 / 7 / 30 / 90 days, for the active company: questions per day, which
// engine answered (Gemini / local / cache) and why Gemini didn't, the tools
// used most, the questions it could not answer, the answers people gave a 👎,
// and each Gemini key's state today (by number only). Only the questions are
// kept — never the answers — and only for ASSISTANT_LOG_DAYS (90) days.

import React, { useCallback, useEffect, useState } from 'react';
import { Sparkles, Loader2, RefreshCw, ThumbsDown, HelpCircle, KeyRound } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { formatDate } from '../lib/formatDate';

type Row = {
  id: number;
  question: string;
  engine: string;
  fallback: string | null;
  tools: string | null;
  outcome: string;
  feedback: number | null;
  feedback_note: string | null;
  created_at: string;
  user_name: string | null;
};
type Insights = {
  days: number;
  log_days: number;
  engine_now: 'gemini' | 'local';
  totals: Record<string, number>;
  by_day: { day: string; total: number; gemini: number; local: number; cache: number; not_answered: number }[];
  fallbacks: { reason: string; n: number }[];
  tools: { tool: string; n: number }[];
  unanswered: Row[];
  disliked: Row[];
  keys: { key: string; in_use: boolean; resting_until: string | null; calls_today: number; quota_hits_today: number; last_quota_at: string | null }[];
};

const FALLBACK: Record<string, string> = {
  quota: 'Gemini quota ran out',
  keys_resting: 'Every key resting',
  no_key: 'No Gemini key set',
  timeout: 'Gemini too slow',
  error: 'Gemini error',
  local_first: 'Answered here first (no call needed)',
  widened: 'Asked again with every tool'
};
const OUTCOME: Record<string, string> = {
  no_match: 'Not understood',
  no_tool: 'Answered without data',
  failed: 'Data could not be read',
  no_access: 'No access',
  answered: 'Answered'
};
const time = (s: string) => new Date(String(s).replace(' ', 'T')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const when = (s: string) => `${formatDate(s)} ${time(s)}`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

const Stat: React.FC<{ label: string; value: React.ReactNode; sub?: string; tone?: string }> = ({ label, value, sub, tone }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-3">
    <div className="text-xs text-slate-500">{label}</div>
    <div className={`text-xl font-semibold ${tone || 'text-slate-900'}`}>{value}</div>
    {sub && <div className="text-[11px] text-slate-500">{sub}</div>}
  </div>
);

const QuestionList: React.FC<{ rows: Row[]; empty: string; testid: string }> = ({ rows, empty, testid }) =>
  rows.length ? (
    <ul className="divide-y divide-slate-100" data-testid={testid}>
      {rows.map((r) => (
        <li key={r.id} className="py-2.5">
          <div className="text-sm text-slate-900 break-words">{r.question}</div>
          <div className="mt-0.5 text-[11px] text-slate-500 flex flex-wrap gap-x-2">
            <span>{r.user_name || '—'}</span>
            <span>{when(r.created_at)}</span>
            <span>{OUTCOME[r.outcome] || r.outcome}</span>
            <span>{r.engine === 'gemini' ? 'Gemini' : r.engine === 'cache' ? 'Cache' : `Local${r.fallback ? ` (${FALLBACK[r.fallback] || r.fallback})` : ''}`}</span>
            {r.tools && <span className="font-mono">{r.tools}</span>}
          </div>
          {r.feedback_note && <div className="mt-1 text-xs text-rose-700">“{r.feedback_note}”</div>}
        </li>
      ))}
    </ul>
  ) : (
    <p className="py-6 text-center text-sm text-slate-500">{empty}</p>
  );

export const AssistantInsightsAdmin: React.FC<{ token: string }> = ({ token }) => {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<Insights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'unanswered' | 'disliked'>('unanswered');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/assistant/insights?days=${days}`), { headers: { Authorization: `Bearer ${token}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not load Assistant Insights');
      setData(d);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [days, token]);
  useEffect(() => void load(), [load]);

  const t = data?.totals || {};
  const notAnswered = (t.no_match || 0) + (t.no_tool || 0);
  const maxDay = Math.max(1, ...(data?.by_day || []).map((d) => d.total));

  return (
    <div className="space-y-4" data-testid="assistant-insights">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2"><Sparkles className="w-5 h-5 text-indigo-600" /> Assistant Insights</h2>
        <div className="flex gap-1 ml-auto">
          {[1, 7, 30, 90].map((d) => (
            <button key={d} type="button" data-testid={`insights-days-${d}`} onClick={() => setDays(d)} className={`px-3 py-1.5 rounded-full text-sm border ${days === d ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}>
              {d === 1 ? 'Today' : `${d} days`}
            </button>
          ))}
          <button type="button" onClick={load} aria-label="Refresh" className="p-2 rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && <p className="rounded-xl bg-rose-50 text-rose-700 text-sm px-3 py-2">{error}</p>}
      {loading && !data && <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2" data-testid="insights-totals">
            <Stat label="Questions" value={t.total || 0} sub={`${t.people || 0} people`} />
            <Stat label="Answered by Gemini" value={pct(t.gemini || 0, t.total || 0)} sub={`${t.gemini || 0} · Local ${t.local || 0} · Cache ${t.cache || 0}`} />
            <Stat label="Not answered" value={notAnswered} sub={pct(notAnswered, t.total || 0)} tone={notAnswered ? 'text-amber-700' : undefined} />
            <Stat label="👍 / 👎" value={`${t.up || 0} / ${t.down || 0}`} sub={`No access ${t.no_access || 0} · Errors ${t.failed || 0}`} />
          </div>

          <div className="grid md:grid-cols-2 gap-3">
            <section className="rounded-2xl border border-slate-200 bg-white p-3">
              <h3 className="text-sm font-semibold text-slate-900 mb-2">Questions per day</h3>
              {data.by_day.length ? (
                <ul className="space-y-1.5" data-testid="insights-by-day">
                  {data.by_day.map((d) => (
                    <li key={d.day} className="text-xs">
                      <div className="flex justify-between text-slate-600"><span>{formatDate(d.day)}</span><span>{d.total}{d.not_answered ? ` · ${d.not_answered} not answered` : ''}</span></div>
                      <div className="mt-0.5 h-2 rounded-full bg-slate-100 overflow-hidden flex" title={`Gemini ${d.gemini} · Local ${d.local} · Cache ${d.cache}`}>
                        <div className="bg-indigo-500" style={{ width: `${(d.gemini / maxDay) * 100}%` }} />
                        <div className="bg-amber-400" style={{ width: `${(d.local / maxDay) * 100}%` }} />
                        <div className="bg-emerald-400" style={{ width: `${(d.cache / maxDay) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-4 text-center text-sm text-slate-500">No questions yet.</p>
              )}
              <p className="mt-2 text-[11px] text-slate-500 flex gap-3">
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-indigo-500 inline-block" /> Gemini</span>
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-amber-400 inline-block" /> Local</span>
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-emerald-400 inline-block" /> Cache</span>
              </p>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-3 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2 flex items-center gap-1.5"><KeyRound className="w-4 h-4 text-slate-500" /> Gemini keys today</h3>
                <p className="text-xs text-slate-600 mb-2">Answering now with: <b data-testid="insights-engine-now">{data.engine_now === 'gemini' ? 'Gemini' : 'Local engine'}</b></p>
                {data.keys.length ? (
                  <ul className="divide-y divide-slate-100 text-xs" data-testid="insights-keys">
                    {data.keys.map((k) => (
                      <li key={k.key} className="py-1.5 flex flex-wrap gap-x-3 items-center">
                        <span className="font-medium text-slate-800">{k.key}</span>
                        <span className={k.resting_until ? 'text-amber-700' : k.in_use ? 'text-emerald-700' : 'text-slate-500'}>
                          {k.resting_until ? `Resting until ${time(k.resting_until)}` : k.in_use ? 'In use' : 'Ready'}
                        </span>
                        <span className="text-slate-500">{k.calls_today} calls</span>
                        {k.quota_hits_today > 0 && <span className="text-rose-700">quota ran out {k.quota_hits_today}×</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">No Gemini key is set — the local engine answers everything.</p>
                )}
                <p className="mt-1 text-[11px] text-slate-400">Counted since the server last started.</p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-1">Gemini skipped, missed or asked twice</h3>
                {data.fallbacks.length ? (
                  <ul className="text-xs text-slate-700 space-y-0.5" data-testid="insights-fallbacks">
                    {data.fallbacks.map((f) => <li key={f.reason} className="flex justify-between"><span>{FALLBACK[f.reason] || f.reason}</span><span>{f.n}</span></li>)}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">Gemini answered every question in one go.</p>
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-1">Most used</h3>
                {data.tools.length ? (
                  <ul className="text-xs text-slate-700 space-y-0.5" data-testid="insights-tools">
                    {data.tools.slice(0, 10).map((x) => <li key={x.tool} className="flex justify-between"><span className="font-mono">{x.tool}</span><span>{x.n}</span></li>)}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">Nothing yet.</p>
                )}
              </div>
            </section>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-3">
            <div className="flex gap-1 mb-1">
              <button type="button" data-testid="insights-tab-unanswered" onClick={() => setTab('unanswered')} className={`px-3 py-1.5 rounded-full text-sm border flex items-center gap-1.5 ${tab === 'unanswered' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}>
                <HelpCircle className="w-4 h-4" /> Could not answer ({data.unanswered.length})
              </button>
              <button type="button" data-testid="insights-tab-disliked" onClick={() => setTab('disliked')} className={`px-3 py-1.5 rounded-full text-sm border flex items-center gap-1.5 ${tab === 'disliked' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}>
                <ThumbsDown className="w-4 h-4" /> 👎 answers ({data.disliked.length})
              </button>
            </div>
            {tab === 'unanswered' ? (
              <QuestionList rows={data.unanswered} testid="insights-unanswered" empty="Nothing it couldn't answer in this period." />
            ) : (
              <QuestionList rows={data.disliked} testid="insights-disliked" empty="No 👎 in this period." />
            )}
          </section>
          <p className="text-[11px] text-slate-400">Only the questions are kept, never the answers, and only for {data.log_days} days.</p>
        </>
      )}
    </div>
  );
};
