/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A voice message in a chat bubble, WhatsApp-style: a play button, the voice's
// own shape as a waveform (tap or drag along it to jump), the time, and a
// speed button (1x → 1.5x → 2x, remembered). Only one voice plays at a time.
//
// The audio is fetched with the sign-in (an <audio src> cannot send one) and
// played by a plain <audio> element, so the browser keeps the voice's pitch at
// 1.5x / 2x. The waveform and the true length come from decoding the same file
// with Web Audio — a recording made in a browser (webm) has no length of its
// own and cannot always be jumped around in, so the decoded length is used.
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Download, Loader2, Mic, Pause, Play } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { saveBlobCrossPlatform } from '../../lib/saveFile';
import { sizeText } from './ChatFileCard';

const BARS = 36;
const SPEEDS = [1, 1.5, 2] as const;
const SPEED_KEY = 'chr_voice_speed';

let sharedCtx: AudioContext | null = null;
function audioContext(): AudioContext | null {
  try {
    const C = window.AudioContext || (window as any).webkitAudioContext;
    if (!C) return null;
    if (!sharedCtx) sharedCtx = new C();
    return sharedCtx;
  } catch {
    return null;
  }
}

/** The voice's loudness over time as BARS values 0..1 (0.12..1 once shaped), and its length in seconds. */
export async function analyseVoice(blob: Blob): Promise<{ peaks: number[]; seconds: number } | null> {
  const ctx = audioContext();
  if (!ctx) return null;
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = buf.getChannelData(0);
    const size = Math.max(1, Math.floor(data.length / BARS));
    const step = Math.max(1, Math.floor(size / 200));
    const raw: number[] = [];
    for (let i = 0; i < BARS; i++) {
      let peak = 0;
      for (let j = i * size; j < Math.min(data.length, (i + 1) * size); j += step) peak = Math.max(peak, Math.abs(data[j]));
      raw.push(peak);
    }
    const top = Math.max(...raw, 0.0001);
    return { peaks: raw.map((v) => Math.max(0.12, v / top)), seconds: buf.duration };
  } catch {
    return null;
  }
}

export const formatVoiceTime = (s: number) => {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

let playing: HTMLAudioElement | null = null;
// The speed is one setting for every voice message on screen (and remembered).
const readSpeed = (): number => {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return (SPEEDS as readonly number[]).includes(v) ? v : 1;
  } catch {
    return 1;
  }
};
let speedNow = readSpeed();
const speedWatchers = new Set<() => void>();
const setSpeedEverywhere = (v: number) => {
  speedNow = v;
  try {
    localStorage.setItem(SPEED_KEY, String(v));
  } catch {
    // not remembered, still applied
  }
  speedWatchers.forEach((w) => w());
};
const useSpeed = () =>
  useSyncExternalStore(
    (cb) => {
      speedWatchers.add(cb);
      return () => void speedWatchers.delete(cb);
    },
    () => speedNow
  );

export const VoiceNote: React.FC<{ token: string; messageId: number; mine: boolean }> = ({ token, messageId, mine }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const speed = useSpeed();
  const audioRef = useRef<HTMLAudioElement>(null);
  const barsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let off = false;
    let objectUrl: string | null = null;
    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/chat/messages/${messageId}/attachment`), { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok || off) return;
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        if (off) return;
        setUrl(objectUrl);
        const a = await analyseVoice(blob);
        if (!off && a) {
          setPeaks(a.peaks);
          setSeconds(a.seconds);
        }
      } catch {
        // offline / gone: the bubble stays a placeholder
      }
    })();
    return () => {
      off = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, messageId]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed, url]);
  useEffect(
    () => () => {
      if (playing === audioRef.current) playing = null;
    },
    []
  );

  const length = seconds || (audioRef.current && Number.isFinite(audioRef.current.duration) ? audioRef.current.duration : 0);
  const shape = useMemo(() => peaks || Array.from({ length: BARS }, (_, i) => 0.25 + 0.2 * Math.abs(Math.sin(i * 1.3))), [peaks]);
  const ratio = length ? Math.min(1, now / length) : 0;

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      if (playing && playing !== a) playing.pause();
      playing = a;
      a.playbackRate = speed;
      void a.play().catch(() => setIsPlaying(false));
    } else a.pause();
  };
  const cycleSpeed = () => {
    setSpeedEverywhere(SPEEDS[(SPEEDS.indexOf(speed as any) + 1) % SPEEDS.length]);
  };
  const seekTo = (clientX: number) => {
    const a = audioRef.current;
    const box = barsRef.current?.getBoundingClientRect();
    if (!a || !box || !length) return;
    const r = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    a.currentTime = r * length;
    setNow(a.currentTime);
  };

  if (!url) {
    return (
      <div className="flex items-center gap-2 w-60 h-11 bg-black/5 rounded-full animate-pulse px-3" data-testid="chat-voice-loading">
        <Mic className="w-3.5 h-3.5 text-slate-400" />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 w-60 max-w-full" data-testid="chat-voice">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setNow(0);
        }}
        onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
        className="w-9 h-9 shrink-0 rounded-full bg-[rgb(var(--g-accent-rgb,127,0,255))] text-white flex items-center justify-center"
      >
        {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
      </button>
      <div className="flex-1 min-w-0">
        <div
          ref={barsRef}
          role="slider"
          aria-label="Voice message position"
          aria-valuemin={0}
          aria-valuemax={Math.round(length)}
          aria-valuenow={Math.round(now)}
          tabIndex={0}
          data-testid="chat-voice-wave"
          className="flex items-center gap-[2px] h-8 cursor-pointer touch-none select-none"
          onPointerDown={(e) => {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            seekTo(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.buttons) seekTo(e.clientX);
          }}
          onKeyDown={(e) => {
            const a = audioRef.current;
            if (!a || !length) return;
            if (e.key === 'ArrowRight') a.currentTime = Math.min(length, a.currentTime + 2);
            if (e.key === 'ArrowLeft') a.currentTime = Math.max(0, a.currentTime - 2);
          }}
        >
          {shape.map((h, i) => (
            <span
              key={i}
              data-testid="chat-voice-bar"
              style={{ height: `${Math.round(h * 100)}%`, minHeight: 3 }}
              className={`flex-1 rounded-full ${i / BARS < ratio ? 'bg-[rgb(var(--g-accent-rgb,127,0,255))]' : mine ? 'bg-slate-400/60' : 'bg-slate-300'}`}
            />
          ))}
        </div>
        <div className="text-[10px] text-slate-500 tabular-nums" data-testid="chat-voice-time">
          {formatVoiceTime(isPlaying || now > 0 ? now : length)}
        </div>
      </div>
      <button
        type="button"
        onClick={cycleSpeed}
        aria-label={`Playback speed ${speed}x`}
        title="Playback speed"
        data-testid="chat-voice-speed"
        className="shrink-0 min-w-[2.25rem] px-1.5 py-1 rounded-full bg-black/10 text-[11px] font-bold text-slate-700 tabular-nums"
      >
        {speed}x
      </button>
    </div>
  );
};

// An audio file someone sent (📎 -> Audio): the same player, with the file's name, size and a download button.
// A small one is fetched at once; a big one only when Play is pressed, so opening a chat does not download an hour of
// sound. Its shape is worked out only for a short one: decoding takes about 20 MB of memory for each minute.
const FETCH_AT_ONCE = 1024 * 1024;
const SHAPE_UP_TO = 3 * 60;
const FLAT = Array.from({ length: BARS }, () => 0.22);

export const AudioFile: React.FC<{ token: string; messageId: number; mine: boolean; name: string; bytes?: number | null }> = ({ token, messageId, mine, name, bytes }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const speed = useSpeed();
  const audioRef = useRef<HTMLAudioElement>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const file = useRef<Promise<Blob> | null>(null);
  const alive = useRef(true);
  const wantPlay = useRef(false);

  const fetchFile = () => {
    if (!file.current) {
      file.current = fetch(apiUrl(`/api/chat/messages/${messageId}/attachment`), { headers: { Authorization: `Bearer ${token}` } }).then((r) => {
        if (!r.ok) throw new Error('gone');
        return r.blob();
      });
      file.current.then(
        (b) => alive.current && setUrl(URL.createObjectURL(b)),
        () => (file.current = null) // the next press tries again
      );
    }
    return file.current;
  };
  useEffect(() => {
    alive.current = true;
    if (bytes && bytes <= FETCH_AT_ONCE) fetchFile().catch(() => {});
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed, url]);

  const start = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.playbackRate = speed;
    void a.play().catch(() => setIsPlaying(false));
  };
  const toggle = async () => {
    setNote('');
    const a = audioRef.current;
    if (a) return a.paused ? start() : a.pause();
    wantPlay.current = true;
    setLoading(true);
    try {
      await fetchFile();
    } catch {
      wantPlay.current = false;
      if (alive.current) setNote('Could not get it. Try again.');
    } finally {
      if (alive.current) setLoading(false);
    }
  };
  const save = async () => {
    setNote('');
    try {
      await saveBlobCrossPlatform(await fetchFile(), name);
    } catch {
      if (alive.current) setNote('Could not get it. Try again.');
    }
  };
  const loaded = async () => {
    const a = audioRef.current;
    if (!a) return;
    if (Number.isFinite(a.duration)) setSeconds(a.duration);
    if (wantPlay.current) {
      wantPlay.current = false;
      start();
    }
    if (Number.isFinite(a.duration) && a.duration <= SHAPE_UP_TO && file.current) {
      const v = await analyseVoice(await file.current);
      if (v && alive.current) setPeaks(v.peaks);
    }
  };
  const seekTo = (clientX: number) => {
    const a = audioRef.current;
    const box = barsRef.current?.getBoundingClientRect();
    if (!a || !box || !seconds) return;
    a.currentTime = Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * seconds;
    setNow(a.currentTime);
  };
  const ratio = seconds ? Math.min(1, now / seconds) : 0;
  return (
    <div className="w-[270px] max-w-full" data-testid="chat-audio-file">
      {url && (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onLoadedMetadata={() => void loaded()}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            setIsPlaying(false);
            setNow(0);
          }}
          onError={() => setNote('This device can’t play it. Download it instead.')}
          onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
        />
      )}
      <div className="flex items-center gap-2.5">
        <button type="button" onClick={() => void toggle()} disabled={loading} aria-label={isPlaying ? `Pause ${name}` : `Play ${name}`} className="w-10 h-10 shrink-0 rounded-full bg-[rgb(var(--g-accent-rgb,127,0,255))] text-white flex items-center justify-center">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
        <div className="flex-1 min-w-0">
          <div
            ref={barsRef}
            role="slider"
            aria-label="Position"
            aria-valuemin={0}
            aria-valuemax={Math.round(seconds)}
            aria-valuenow={Math.round(now)}
            tabIndex={0}
            className="flex items-center gap-[2px] h-7 cursor-pointer touch-none select-none"
            onPointerDown={(e) => {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              seekTo(e.clientX);
            }}
            onPointerMove={(e) => {
              if (e.buttons) seekTo(e.clientX);
            }}
            onKeyDown={(e) => {
              const a = audioRef.current;
              if (!a || !seconds) return;
              if (e.key === 'ArrowRight') a.currentTime = Math.min(seconds, a.currentTime + 5);
              if (e.key === 'ArrowLeft') a.currentTime = Math.max(0, a.currentTime - 5);
            }}
          >
            {(peaks || FLAT).map((h, i) => (
              <span key={i} style={{ height: `${Math.round(h * 100)}%`, minHeight: 3 }} className={`flex-1 rounded-full ${i / BARS < ratio ? 'bg-[rgb(var(--g-accent-rgb,127,0,255))]' : mine ? 'bg-slate-400/60' : 'bg-slate-300'}`} />
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-slate-500 tabular-nums" data-testid="chat-audio-time">
            <span>{seconds ? formatVoiceTime(now) : ''}</span>
            <span>{seconds ? formatVoiceTime(seconds) : ''}</span>
          </div>
        </div>
      </div>
      <div className="mt-1.5 pt-1.5 border-t border-black/5 flex items-center gap-1.5">
        <span className="flex-1 min-w-0">
          <span className="block text-[13px] font-medium text-slate-900 truncate" title={name}>{name}</span>
          {!!bytes && <span className="block text-[11px] text-slate-500 tabular-nums">{sizeText(bytes)}</span>}
        </span>
        <button type="button" onClick={() => setSpeedEverywhere(SPEEDS[(SPEEDS.indexOf(speed as any) + 1) % SPEEDS.length])} aria-label={`Playback speed ${speed}x`} title="Playback speed" className="shrink-0 min-w-[2.25rem] px-1.5 py-1 rounded-full bg-black/10 text-[11px] font-bold text-slate-700 tabular-nums">
          {speed}x
        </button>
        <button type="button" onClick={() => void save()} aria-label={`Download ${name}`} title="Download" className="shrink-0 p-1.5 rounded-full text-slate-600 hover:bg-black/5">
          <Download className="w-4 h-4" />
        </button>
      </div>
      {note && <p className="text-[11px] text-rose-600 mt-1" role="alert">{note}</p>}
    </div>
  );
};
