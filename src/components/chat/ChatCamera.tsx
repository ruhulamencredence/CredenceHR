/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> camera button (phone): a camera inside Chat, like WhatsApp's.
// The photo is a real one from the camera, not a frame of the preview, and the
// screen shows exactly what will be on it (lib/chatCameraShot.ts, 30 Dec 2026).
// Tap the shutter for a photo; hold it for a video (only for accounts that may
// send videos), slide up while holding to keep recording hands-free. Then a
// preview: rotate / crop / draw on a photo, a caption, Send. If the camera
// can't be opened (no permission, old phone) the caller falls back to the
// phone's own photo camera. Nothing is uploaded until Send (the normal chat
// upload, which shrinks photos first).

import { useKeyboardGap } from '../../lib/useKeyboardInset';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Zap, ZapOff, RefreshCcw, Image as ImageIcon, Send, RotateCw, Crop, Pencil, Undo2, Check, Loader2 } from 'lucide-react';
import { cameraPhoto } from '../../lib/imageCompress';
import { STATUS_LAYER, StatusIconsFor } from '../../lib/statusBarIcons';
import { RATIOS, readyToShoot, savedRatio, saveRatio, shootPhoto, streamSize, wantsPhoneCamera, type Ratio } from '../../lib/chatCameraShot';

const MAX_VIDEO_SECONDS = 60;
const HOLD_MS = 280;
// Android's web view draws its own grey ▶ picture on a <video> that has no
// poster and no frame yet; an empty poster keeps the screen black instead.
const NO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

type Shot = { kind: 'photo'; canvas: HTMLCanvasElement } | { kind: 'video'; blob: Blob; url: string };

const stamp = () => {
  const t = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
};
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function videoMime(): string {
  const list = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return list.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(t)) || '';
}

export const ChatCamera: React.FC<{
  canVideo: boolean;
  /** users.can_set_chat_camera_ratio — the 4:3 / 16:9 / 1:1 choice; without it 4:3. */
  canRatio: boolean;
  roomName: string;
  onClose: () => void;
  onSend: (file: File, caption: string) => void;
  onGallery: () => void;
  onUnavailable: (reason: string) => void;
  /** Words already in the message box. */
  startCaption?: string;
}> = ({ canVideo, canRatio, roomName, onClose, onSend, onGallery, onUnavailable, startCaption = '' }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const holdTimer = useRef<number | null>(null);
  const startY = useRef(0);
  const tickRef = useRef<number | null>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [ready, setReady] = useState(false);
  const [picked, setPicked] = useState<Ratio>(savedRatio);
  const ratio: Ratio = canRatio ? picked : '4:3';
  // The preview's own size, as the phone is held.
  const [seen, setSeen] = useState({ w: 3, h: 4 });
  // The photo is being taken (a real one needs a moment).
  const [taking, setTaking] = useState(false);
  const goneRef = useRef(false);
  // The camera gave no real photo: said over the preview.
  const [poor, setPoor] = useState(false);
  const [torchOk, setTorchOk] = useState(false);
  const [torch, setTorch] = useState(false);
  const [recording, setRecording] = useState(false);
  const [locked, setLocked] = useState(false);
  const [secs, setSecs] = useState(0);
  const [shot, setShot] = useState<Shot | null>(null);
  const [caption, setCaption] = useState(startCaption);
  // While a caption is typed: the keyboard's height (the video preview ends above it).
  const kb = useKeyboardGap();

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    micRef.current?.getTracks().forEach((t) => t.stop());
    micRef.current = null;
  }, []);

  // Open (or re-open after a flip / after the preview) the camera.
  useEffect(() => {
    if (shot) return;
    let cancelled = false;
    setReady(false);
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera API');
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, ...streamSize() },
          audio: false
        });
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        streamRef.current = s;
        const v = videoRef.current;
        if (v) {
          v.srcObject = s;
          await v.play().catch(() => {});
        }
        const track = s.getVideoTracks()[0];
        readyToShoot(track);
        const caps: any = (track as any)?.getCapabilities?.() || {};
        setTorchOk(!!caps.torch);
        setTorch(false);
        setReady(true);
      } catch (e: any) {
        if (!cancelled) onUnavailable(e?.name === 'NotAllowedError' ? 'Camera permission is off for this app.' : 'This phone could not open the camera here.');
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, shot]);

  useEffect(
    () => {
      goneRef.current = false;
      return () => {
        goneRef.current = true;
        if (holdTimer.current) window.clearTimeout(holdTimer.current);
        if (tickRef.current) window.clearInterval(tickRef.current);
        try {
          recRef.current?.state === 'recording' && recRef.current.stop();
        } catch {
          /* closing */
        }
        stopStream();
      };
    },
    [stopStream]
  );

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as any] });
      setTorch(!torch);
    } catch {
      setTorchOk(false);
    }
  };

  const takePhoto = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || taking) return;
    setTaking(true);
    const got = await shootPhoto(v, streamRef.current?.getVideoTracks()[0], ratio, facing === 'user').catch(() => null);
    if (goneRef.current) return;
    setTaking(false);
    if (got) {
      setPoor(!got.real && wantsPhoneCamera());
      setShot({ kind: 'photo', canvas: got.canvas });
    } else void v.play().catch(() => {});
  };

  const startRecording = async () => {
    const s = streamRef.current;
    if (!s) return;
    let tracks = [...s.getVideoTracks()];
    // A video stays 1080p, as before; the photo's preview is larger than that.
    const size = tracks[0]?.applyConstraints?.({ width: { ideal: 1920 }, height: { ideal: 1080 } }).catch(() => {});
    try {
      micRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      tracks = [...tracks, ...micRef.current.getAudioTracks()];
    } catch {
      // no microphone: a silent video is still a video
    }
    await size;
    const mime = videoMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(new MediaStream(tracks), { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 2_500_000 });
    } catch {
      return;
    }
    chunksRef.current = [];
    rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
    rec.onstop = () => {
      if (tickRef.current) window.clearInterval(tickRef.current);
      micRef.current?.getTracks().forEach((t) => t.stop());
      micRef.current = null;
      setRecording(false);
      setLocked(false);
      const blob = new Blob(chunksRef.current, { type: (rec.mimeType || 'video/webm').split(';')[0] });
      if (blob.size > 0) setShot({ kind: 'video', blob, url: URL.createObjectURL(blob) });
    };
    recRef.current = rec;
    rec.start(500);
    setSecs(0);
    setRecording(true);
    const t0 = Date.now();
    tickRef.current = window.setInterval(() => {
      const s2 = (Date.now() - t0) / 1000;
      setSecs(s2);
      if (s2 >= MAX_VIDEO_SECONDS) stopRecording();
    }, 200);
  };
  const stopRecording = () => {
    try {
      if (recRef.current?.state === 'recording') recRef.current.stop();
    } catch {
      setRecording(false);
    }
  };

  // Shutter: tap = photo, hold = video, slide up = keep recording.
  const onDown = (e: React.PointerEvent) => {
    if (!ready || taking) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (recording && locked) {
      stopRecording();
      return;
    }
    startY.current = e.clientY;
    if (canVideo) holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      startRecording();
    }, HOLD_MS);
  };
  const onMove = (e: React.PointerEvent) => {
    if (recording && !locked && startY.current - e.clientY > 70) setLocked(true);
  };
  const onUp = () => {
    if (holdTimer.current) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
      void takePhoto();
      return;
    }
    if (!canVideo && !recording) {
      if (ready) void takePhoto();
      return;
    }
    if (recording && !locked) stopRecording();
  };

  // Send was tapped: making the photo file takes a moment on a phone, and each
  // further tap in that time used to send the photo once more. The ref stops a
  // tap that comes before the screen has redrawn.
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  // The photo's file is made while the person looks at it and writes the caption, so Send has nothing left to wait for.
  const made = useRef<{ canvas: HTMLCanvasElement; file: Promise<File | null> } | null>(null);
  const photoFile = (canvas: HTMLCanvasElement) => {
    if (made.current?.canvas !== canvas) made.current = { canvas, file: cameraPhoto(canvas, `IMG-${stamp()}.jpg`).catch(() => null) };
    return made.current.file;
  };
  const photo = shot?.kind === 'photo' ? shot.canvas : null;
  useEffect(() => {
    if (!photo) return void (made.current = null);
    // After the preview is on the screen.
    const t = setTimeout(() => void photoFile(photo), 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo]);

  const retake = () => {
    if (sent.current) return;
    if (shot?.kind === 'video') URL.revokeObjectURL(shot.url);
    setShot(null);
    setCaption('');
  };

  const send = () => {
    if (!shot || sent.current) return;
    sent.current = true;
    setSending(true);
    if (shot.kind === 'video') {
      const ext = shot.blob.type.includes('mp4') ? 'mp4' : 'webm';
      onSend(new File([shot.blob], `VID-${stamp()}.${ext}`, { type: shot.blob.type || `video/${ext}` }), caption.trim());
      return;
    }
    void photoFile(shot.canvas).then(
      (b) => {
        if (b) return onSend(b, caption.trim());
        // No file could be made (memory): Send can be tapped again.
        made.current = null;
        sent.current = false;
        setSending(false);
      }
    );
  };

  const chip = 'liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-white';

  if (shot) {
    return shot.kind === 'photo' ? (
      <PhotoEditor
        canvas={shot.canvas}
        note={poor ? "This phone's camera gave no full photo here. For a clear one, close this and tap Camera again." : ''}
        onChange={(c) => setShot({ kind: 'photo', canvas: c })}
        roomName={roomName}
        caption={caption}
        setCaption={setCaption}
        onBack={retake}
        onSend={send}
        sending={sending}
      />
    ) : (
      <div data-kb-self="" className="fixed inset-0 z-[220] bg-black flex flex-col" style={kb.gap ? { paddingBottom: kb.gap } : undefined} data-testid="chat-camera-preview">
        <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />
        <div className="flex-1 min-h-0 pt-[max(4.5rem,var(--native-safe-area-inset-top,env(safe-area-inset-top,0px)))] pb-36 flex">
          <video src={shot.url} poster={NO_POSTER} className="w-full h-full object-contain" controls autoPlay playsInline />
        </div>
        <div className="absolute top-0 inset-x-0 p-4 pt-[max(1rem,var(--native-safe-area-inset-top,env(safe-area-inset-top,0px)))]">
          <button type="button" aria-label="Retake" onClick={retake} className={chip}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <SendBar roomName={roomName} caption={caption} setCaption={setCaption} onSend={send} sending={sending} />
      </div>
    );
  }

  const shape = recording ? seen.w / seen.h : seen.w > seen.h ? RATIOS[ratio] : 1 / RATIOS[ratio];
  // A shorter picture sits above the buttons; a 16:9 one needs the whole height.
  const room = shape < 0.7 ? '0px' : '14vh';

  return (
    <div className="fixed inset-0 z-[220] bg-black select-none touch-none" data-testid="chat-camera">
      <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />
      {/* The box has the photo's own shape: what is in it is what is sent. While recording it is the video's. */}
      <div className="absolute inset-0 flex items-center justify-center" style={{ paddingBottom: room }}>
        <div className="relative overflow-hidden" data-testid="chat-camera-frame" style={{ aspectRatio: String(shape), width: `min(100vw, calc((100vh - ${room}) * ${shape}))` }}>
          <video
            ref={videoRef}
            poster={NO_POSTER}
            playsInline
            muted
            onLoadedMetadata={(e) => setSeen({ w: e.currentTarget.videoWidth || 3, h: e.currentTarget.videoHeight || 4 })}
            onResize={(e) => e.currentTarget.videoWidth && setSeen({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
            data-testid="chat-camera-view"
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${ready ? 'opacity-100' : 'opacity-0'} ${facing === 'user' ? '-scale-x-100' : ''}`}
          />
        </div>
      </div>
      <div className="absolute top-0 inset-x-0 p-4 pt-[max(1rem,var(--native-safe-area-inset-top,env(safe-area-inset-top,0px)))] flex justify-between items-center">
        <button type="button" aria-label="Close camera" onClick={onClose} className={chip}>
          <X className="w-5 h-5" />
        </button>
        {recording ? (
          <span className="px-3 py-1 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5" data-testid="chat-camera-timer">
            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
            {fmt(secs)} / {fmt(MAX_VIDEO_SECONDS)}
          </span>
        ) : (
          <span />
        )}
        {torchOk && facing === 'environment' ? (
          <button type="button" aria-label={torch ? 'Flash off' : 'Flash on'} onClick={toggleTorch} className={chip}>
            {torch ? <Zap className="w-5 h-5" /> : <ZapOff className="w-5 h-5" />}
          </button>
        ) : (
          <span className="w-10" />
        )}
      </div>
      <div className="absolute bottom-0 inset-x-0 pb-[max(2rem,var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] pt-6 bg-gradient-to-t from-black/60 to-transparent">
        {recording && !locked && <p className="text-center text-white/80 text-[11px] mb-2">↑ slide up to keep recording</p>}
        {canRatio && !recording && (
          <div className="flex justify-center gap-2 mb-3" role="group" aria-label="Photo ratio">
            {(Object.keys(RATIOS) as Ratio[]).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={r === ratio}
                disabled={taking}
                data-testid={`chat-camera-ratio-${r}`}
                onClick={() => {
                  setPicked(r);
                  saveRatio(r);
                }}
                className={`min-w-[52px] px-3 py-1.5 rounded-full text-xs font-semibold ${r === ratio ? 'bg-white text-black' : 'bg-black/45 text-white'}`}
              >
                {r}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center justify-around">
          <button type="button" aria-label="Gallery" onClick={onGallery} disabled={recording} className={`${chip} disabled:opacity-30`}>
            <ImageIcon className="w-5 h-5" />
          </button>
          <button
            type="button"
            aria-label={canVideo ? 'Shutter: tap for photo, hold for video' : 'Take photo'}
            data-testid="chat-camera-shutter"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onContextMenu={(e) => e.preventDefault()}
            className={`rounded-full flex items-center justify-center transition-all ${recording ? 'w-[92px] h-[92px] border-[6px] border-white/70' : 'w-[76px] h-[76px] border-[5px] border-white'}`}
            style={recording ? { background: `conic-gradient(#e11d48 0 ${(secs / MAX_VIDEO_SECONDS) * 360}deg, transparent 0)` } : undefined}
          >
            <span className={recording ? 'w-11 h-11 rounded-xl bg-rose-600' : `w-[58px] h-[58px] rounded-full bg-white ${taking ? 'animate-pulse opacity-50' : ''}`} />
          </button>
          <button
            type="button"
            aria-label="Switch camera"
            disabled={recording || taking}
            onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
            className={`${chip} disabled:opacity-30`}
          >
            <RefreshCcw className="w-5 h-5" />
          </button>
        </div>
        <p className="text-center text-white/90 text-[11px] mt-3">
          {recording ? (locked ? 'Tap the button to stop' : 'Release to stop') : taking ? 'Hold still…' : canVideo ? 'Tap for photo · hold for video' : 'Tap for photo'}
        </p>
      </div>
    </div>
  );
};

const SendBar: React.FC<{ roomName: string; caption: string; setCaption: (v: string) => void; onSend: () => void; sending: boolean }> = ({ roomName, caption, setCaption, onSend, sending }) => {
  // The keyboard covers the bottom of the screen: the caption sits right above it. The screen
  // around it is marked data-kb-self, else index.css lifts it too and the caption ends up
  // twice as high, in the middle of the photo or off its top.
  const kb = useKeyboardGap();
  // The box grows with what is typed (up to 4 lines), so the whole caption stays in sight.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 100) + 2}px`;
  }, [caption]);
  return (
  <div className="absolute bottom-0 inset-x-0 p-3 pb-[max(1.5rem,var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] bg-gradient-to-t from-black/75 to-transparent space-y-2" style={kb.open ? { bottom: kb.gap, paddingBottom: 12 } : undefined}>
    <div className="flex">
      <textarea
        ref={box}
        rows={1}
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        maxLength={4000}
        aria-label="Caption"
        placeholder="Add a caption…"
        className="flex-1 min-w-0 resize-none rounded-[22px] px-4 py-2.5 text-sm leading-5 text-white placeholder-white/70 bg-white/15 border border-white/30 backdrop-blur focus:outline-none"
      />
    </div>
    {/* As in the attach preview: who it goes to, then Send. */}
    <div className="flex gap-3 items-center justify-between">
      <span className="min-w-0 truncate rounded-full bg-[#1f2024] text-[#ffffff] text-[13px] px-3.5 py-1.5">{roomName}</span>
      <button type="button" aria-label={sending ? 'Sending' : 'Send'} onClick={onSend} disabled={sending} data-testid="chat-camera-send" className="liquid-glass-button rounded-full w-11 h-11 flex items-center justify-center shrink-0">
        {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
      </button>
    </div>
  </div>
  );
};

// Photo preview: rotate, crop, draw — each works on a canvas copy.
const PhotoEditor: React.FC<{
  note: string;
  canvas: HTMLCanvasElement;
  onChange: (c: HTMLCanvasElement) => void;
  roomName: string;
  caption: string;
  setCaption: (v: string) => void;
  onBack: () => void;
  onSend: () => void;
  sending: boolean;
}> = ({ note, canvas, onChange, roomName, caption, setCaption, onBack, onSend, sending }) => {
  const [mode, setMode] = useState<'view' | 'crop' | 'draw'>('view');
  // While the caption is typed the photo is centred in the room above the keyboard.
  const kb = useKeyboardGap();
  const viewRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [crop, setCrop] = useState({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const drag = useRef<{ corner: string; sx: number; sy: number; start: typeof crop } | null>(null);
  const strokes = useRef<{ x: number; y: number }[][]>([]);
  const [strokeCount, setStrokeCount] = useState(0);
  const drawing = useRef(false);

  // Paint the picture (and the strokes being drawn) into the view canvas.
  const paint = useCallback(() => {
    const v = viewRef.current;
    if (!v) return;
    v.width = canvas.width;
    v.height = canvas.height;
    const ctx = v.getContext('2d')!;
    ctx.drawImage(canvas, 0, 0);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(4, canvas.width / 140);
    for (const s of strokes.current) {
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    }
  }, [canvas]);
  useEffect(paint, [paint, strokeCount, mode]);

  const rotate = () => {
    const c = document.createElement('canvas');
    c.width = canvas.height;
    c.height = canvas.width;
    const ctx = c.getContext('2d')!;
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(canvas, 0, 0);
    onChange(c);
  };

  const applyCrop = () => {
    const sx = Math.round(crop.x * canvas.width);
    const sy = Math.round(crop.y * canvas.height);
    const w = Math.max(8, Math.round(crop.w * canvas.width));
    const h = Math.max(8, Math.round(crop.h * canvas.height));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(canvas, sx, sy, w, h, 0, 0, w, h);
    setMode('view');
    setCrop({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    onChange(c);
  };

  const applyDraw = () => {
    if (strokes.current.length && viewRef.current) {
      const c = document.createElement('canvas');
      c.width = viewRef.current.width;
      c.height = viewRef.current.height;
      c.getContext('2d')!.drawImage(viewRef.current, 0, 0);
      strokes.current = [];
      setStrokeCount(0);
      onChange(c);
    }
    setMode('view');
  };

  const toImage = (e: React.PointerEvent) => {
    const r = viewRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
  };

  const onCropDown = (corner: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { corner, sx: e.clientX, sy: e.clientY, start: crop };
  };
  const onCropMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const r = viewRef.current?.getBoundingClientRect();
    if (!d || !r) return;
    const dx = (e.clientX - d.sx) / r.width;
    const dy = (e.clientY - d.sy) / r.height;
    let { x, y, w, h } = d.start;
    const min = 0.1;
    if (d.corner === 'move') {
      x = Math.min(1 - w, Math.max(0, x + dx));
      y = Math.min(1 - h, Math.max(0, y + dy));
    } else {
      if (d.corner.includes('l')) {
        const nx = Math.min(x + w - min, Math.max(0, x + dx));
        w += x - nx;
        x = nx;
      }
      if (d.corner.includes('r')) w = Math.min(1 - x, Math.max(min, w + dx));
      if (d.corner.includes('t')) {
        const ny = Math.min(y + h - min, Math.max(0, y + dy));
        h += y - ny;
        y = ny;
      }
      if (d.corner.includes('b')) h = Math.min(1 - y, Math.max(min, h + dy));
    }
    setCrop({ x, y, w, h });
  };

  const chip = 'liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-white';
  const aspect = `${canvas.width} / ${canvas.height}`;

  return (
    <div
      data-kb-self=""
      className="fixed inset-0 z-[220] bg-black flex items-center justify-center"
      style={mode === 'view' && kb.gap ? { paddingBottom: kb.gap } : undefined}
      data-testid="chat-camera-preview"
    >
      <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />
      <div ref={boxRef} className="relative max-w-full max-h-full" style={{ aspectRatio: aspect, width: `min(100vw, calc((100vh - ${mode === 'view' ? kb.gap : 0}px) * ${canvas.width / canvas.height}))` }}>
        <canvas
          ref={viewRef}
          className="w-full h-full block touch-none"
          onPointerDown={(e) => {
            if (mode !== 'draw') return;
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
            drawing.current = true;
            strokes.current.push([toImage(e)]);
            setStrokeCount(strokes.current.length);
          }}
          onPointerMove={(e) => {
            if (mode !== 'draw' || !drawing.current) return;
            strokes.current[strokes.current.length - 1].push(toImage(e));
            paint();
          }}
          onPointerUp={() => (drawing.current = false)}
        />
        {mode === 'crop' && (
          <div className="absolute inset-0 touch-none" onPointerMove={onCropMove} onPointerUp={() => (drag.current = null)}>
            <div
              className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
              style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}
              onPointerDown={onCropDown('move')}
            >
              {['tl', 'tr', 'bl', 'br'].map((c) => (
                <span
                  key={c}
                  onPointerDown={onCropDown(c)}
                  className="absolute w-7 h-7 rounded-full bg-white/90 border-2 border-orange-500"
                  style={{ [c[0] === 't' ? 'top' : 'bottom']: -14, [c[1] === 'l' ? 'left' : 'right']: -14 } as any}
                />
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="absolute top-0 inset-x-0 p-4 pt-[max(1rem,var(--native-safe-area-inset-top,env(safe-area-inset-top,0px)))] flex justify-between">
        {mode === 'view' ? (
          <>
            <button type="button" aria-label="Retake" onClick={onBack} className={chip}>
              <X className="w-5 h-5" />
            </button>
            <div className="flex gap-2">
              <button type="button" aria-label="Rotate" onClick={rotate} className={chip}>
                <RotateCw className="w-5 h-5" />
              </button>
              <button type="button" aria-label="Crop" onClick={() => setMode('crop')} className={chip}>
                <Crop className="w-5 h-5" />
              </button>
              <button type="button" aria-label="Draw" onClick={() => setMode('draw')} className={chip}>
                <Pencil className="w-5 h-5" />
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              aria-label={mode === 'draw' ? 'Undo' : 'Cancel crop'}
              onClick={() => {
                if (mode === 'draw') {
                  strokes.current.pop();
                  setStrokeCount(strokes.current.length);
                } else setMode('view');
              }}
              className={chip}
            >
              {mode === 'draw' ? <Undo2 className="w-5 h-5" /> : <X className="w-5 h-5" />}
            </button>
            <span className="text-white text-sm font-semibold self-center">{mode === 'draw' ? 'Draw on the photo' : 'Drag the corners'}</span>
            <button type="button" aria-label="Done" onClick={mode === 'draw' ? applyDraw : applyCrop} className="liquid-glass-button rounded-full w-10 h-10 flex items-center justify-center">
              <Check className="w-5 h-5" />
            </button>
          </>
        )}
      </div>
      {mode === 'view' && note && (
        <p role="status" data-testid="chat-camera-note" className="absolute inset-x-4 top-[max(4.5rem,calc(var(--native-safe-area-inset-top,env(safe-area-inset-top,0px))+3.75rem))] rounded-2xl bg-black/70 px-4 py-2 text-center text-[13px] text-white">
          {note}
        </p>
      )}
      {mode === 'view' && <SendBar roomName={roomName} caption={caption} setCaption={setCaption} onSend={onSend} sending={sending} />}
    </div>
  );
};
