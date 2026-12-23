package com.mprtracker.app;

import android.content.Context;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import io.socket.client.Ack;
import io.socket.client.IO;
import io.socket.client.Socket;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.Camera2Enumerator;
import org.webrtc.CameraVideoCapturer;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSink;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;
import org.webrtc.audio.JavaAudioDeviceModule;

// The phone's own call engine for a one-to-one chat call answered from the
// incoming-call screen (IncomingCallActivity / the call notification) — the
// app does not have to open, like WhatsApp.
//
// It speaks the same protocol as the page (CallLayer.tsx / CallRoutes.ts) on
// its own Socket.IO connection, signed in with the token the app saved for the
// notification buttons (ChatNotify.token):
//
//   connect -> call:accept {callId}            (ack ok / error)
//   caller  -> call:signal {sdp: offer}        -> we answer: call:signal {sdp: answer}
//   both    -> call:signal {candidate}         ICE candidates
//   we      -> call:signal {restart: true}     media dropped: the caller restarts ICE
//   call:ended / call:taken                    -> over
//   reconnect -> call:rejoin {callId}          network blip
//   Hang up -> call:end {callId}
//
// The media: microphone (and the front camera for a video call) through the
// WebRTC library (org.webrtc), straight to the other phone or through the
// server's TURN relay (GET /api/calls/ice-servers). One call at a time;
// NativeCallService keeps it running, NativeCallActivity shows it.
final class NativeCallEngine {

    interface Listener {
        void onState(String state, String text);   // "connecting" | "active" | "reconnecting" | "ended"
        void onRemoteVideo(boolean on);
    }

    private static final String TAG = "NativeCall";
    private static NativeCallEngine current;

    static synchronized NativeCallEngine current() {
        return current;
    }

    final String callId;
    final String peerName;
    String peerId;   // for the photo on the call screen (CallFace)
    final boolean video;
    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Listener listener;

    private Socket socket;
    private EglBase egl;
    private PeerConnectionFactory factory;
    private PeerConnection pc;
    private AudioSource audioSource;
    private AudioTrack audioTrack;
    private VideoSource videoSource;
    private VideoTrack videoTrack;
    private VideoTrack remoteVideo;
    private CameraVideoCapturer capturer;
    private SurfaceTextureHelper textureHelper;
    private VideoSink localSink;
    private VideoSink remoteSink;
    private final List<IceCandidate> pendingIce = new ArrayList<>();
    private boolean remoteSet = false;
    private boolean accepted = false;
    private volatile boolean over = false;
    private String state = "connecting";
    private String stateText = "Connecting…";
    long startedAt = 0;
    private boolean muted = false;
    private boolean speaker;
    private boolean cameraOn = true;
    private Runnable giveUp;

    private NativeCallEngine(Context context, String callId, String peerName, boolean video) {
        this.app = context.getApplicationContext();
        this.callId = callId;
        this.peerName = peerName;
        this.video = video;
        this.speaker = video;
    }

    static synchronized NativeCallEngine start(Context context, String callId, String peerName, boolean video) {
        if (current != null && !current.over) return current.callId.equals(callId) ? current : null;
        current = new NativeCallEngine(context, callId, peerName, video);
        current.begin();
        return current;
    }

    EglBase egl() {
        return egl;
    }

    String state() {
        return state;
    }

    String stateText() {
        return stateText;
    }

    boolean isMuted() {
        return muted;
    }

    boolean isSpeaker() {
        return speaker;
    }

    boolean isCameraOn() {
        return cameraOn;
    }

    boolean hasRemoteVideo() {
        return remoteVideo != null;
    }

    void setListener(Listener l) {
        listener = l;
        if (l != null) {
            l.onState(state, stateText);
            l.onRemoteVideo(remoteVideo != null);
        }
    }

    // ---- set-up ----------------------------------------------------------

    private void begin() {
        egl = EglBase.create();
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions());
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(JavaAudioDeviceModule.builder(app).setUseHardwareAcousticEchoCanceler(true).setUseHardwareNoiseSuppressor(true).createAudioDeviceModule())
            .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
            .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()))
            .createPeerConnectionFactory();
        MediaConstraints audio = new MediaConstraints();
        audio.mandatory.add(new MediaConstraints.KeyValuePair("googEchoCancellation", "true"));
        audio.mandatory.add(new MediaConstraints.KeyValuePair("googNoiseSuppression", "true"));
        audioSource = factory.createAudioSource(audio);
        audioTrack = factory.createAudioTrack("credence-audio", audioSource);
        if (video) startCamera();
        routeAudio(true);
        // A call that never gets going (no network, the caller hung up while
        // this phone was answering) ends by itself.
        giveUp = () -> {
            if (!"active".equals(state)) finish("Couldn't connect the call", true);
        };
        main.postDelayed(giveUp, 30000);
        new Thread(this::connect, "native-call").start();
    }

    private void startCamera() {
        try {
            Camera2Enumerator en = new Camera2Enumerator(app);
            String name = null;
            for (String n : en.getDeviceNames()) if (en.isFrontFacing(n)) { name = n; break; }
            if (name == null && en.getDeviceNames().length > 0) name = en.getDeviceNames()[0];
            if (name == null) { cameraOn = false; return; }
            capturer = en.createCapturer(name, null);
            textureHelper = SurfaceTextureHelper.create("credence-camera", egl.getEglBaseContext());
            videoSource = factory.createVideoSource(false);
            capturer.initialize(textureHelper, app, videoSource.getCapturerObserver());
            capturer.startCapture(640, 480, 24);
            videoTrack = factory.createVideoTrack("credence-video", videoSource);
        } catch (Exception e) {
            Log.w(TAG, "camera", e);
            cameraOn = false;
        }
    }

    private void connect() {
        String base = ChatNotify.baseUrl(app);
        if (base == null || base.isEmpty()) base = IncomingCall.serverBase(app);
        String token = ChatNotify.token(app);
        if (base == null || token == null) {
            finish("Sign in to the app to take calls", true);
            return;
        }
        if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        final List<PeerConnection.IceServer> ice = iceServers(base, token);
        if (over) return;
        main.post(() -> makePc(ice));
        try {
            IO.Options o = IO.Options.builder()
                .setAuth(Collections.singletonMap("token", token))
                .setTransports(new String[] { io.socket.engineio.client.transports.WebSocket.NAME, io.socket.engineio.client.transports.Polling.NAME })
                .setReconnection(true)
                .setReconnectionDelay(1000)
                .setReconnectionDelayMax(5000)
                .build();
            socket = IO.socket(URI.create(base), o);
        } catch (Exception e) {
            finish("Couldn't connect the call", true);
            return;
        }
        socket.on(Socket.EVENT_CONNECT, a -> main.post(this::onConnected));
        socket.on("call:signal", a -> {
            JSONObject d = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : null;
            if (d != null && callId.equals(d.optString("callId"))) main.post(() -> onSignal(d.optJSONObject("data")));
        });
        socket.on("call:ended", a -> {
            JSONObject d = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : null;
            if (d != null && callId.equals(d.optString("callId"))) main.post(() -> finish(endedText(d.optString("reason")), false));
        });
        socket.on("call:taken", a -> {
            JSONObject d = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : null;
            if (d != null && callId.equals(d.optString("callId"))) main.post(() -> finish("Answered on another device", false));
        });
        socket.on("call:peer-away", a -> main.post(() -> {
            if ("active".equals(state)) setState("reconnecting", "Reconnecting…");
        }));
        socket.on("call:peer-back", a -> main.post(() -> {
            if ("reconnecting".equals(state) && mediaUp()) setState("active", "");
        }));
        socket.connect();
    }

    private static String endedText(String reason) {
        switch (reason == null ? "" : reason) {
            case "declined": return "Call declined";
            case "missed": return "No answer";
            case "busy": return "Busy";
            case "disconnected": return "Call dropped";
            default: return "Call ended";
        }
    }

    private List<PeerConnection.IceServer> iceServers(String base, String token) {
        List<PeerConnection.IceServer> out = new ArrayList<>();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + "/api/calls/ice-servers").openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            if (c.getResponseCode() == 200) {
                StringBuilder sb = new StringBuilder();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = r.readLine()) != null) sb.append(line);
                }
                JSONArray arr = new JSONObject(sb.toString()).optJSONArray("iceServers");
                for (int i = 0; arr != null && i < arr.length(); i++) {
                    JSONObject s = arr.getJSONObject(i);
                    List<String> urls = new ArrayList<>();
                    Object u = s.opt("urls");
                    if (u instanceof JSONArray) for (int k = 0; k < ((JSONArray) u).length(); k++) urls.add(((JSONArray) u).getString(k));
                    else if (u != null) urls.add(String.valueOf(u));
                    if (urls.isEmpty()) continue;
                    PeerConnection.IceServer.Builder b = PeerConnection.IceServer.builder(urls);
                    if (s.has("username")) b.setUsername(s.optString("username"));
                    if (s.has("credential")) b.setPassword(s.optString("credential"));
                    out.add(b.createIceServer());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "ice servers", e);
        } finally {
            if (c != null) c.disconnect();
        }
        if (out.isEmpty()) out.add(PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer());
        return out;
    }

    private void makePc(List<PeerConnection.IceServer> ice) {
        if (over || pc != null) return;
        PeerConnection.RTCConfiguration cfg = new PeerConnection.RTCConfiguration(ice);
        cfg.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        cfg.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
        pc = factory.createPeerConnection(cfg, new PcObserver());
        if (pc == null) {
            finish("Couldn't start the call", true);
            return;
        }
        pc.addTrack(audioTrack, Collections.singletonList("credence"));
        if (videoTrack != null) pc.addTrack(videoTrack, Collections.singletonList("credence"));
    }

    private void onConnected() {
        if (over) return;
        if (!accepted) {
            JSONObject d = new JSONObject();
            try { d.put("callId", callId); } catch (Exception ignored) {}
            socket.emit("call:accept", new Object[] { d }, (Ack) a -> {
                JSONObject r = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : null;
                main.post(() -> {
                    if (r != null && r.optBoolean("ok")) accepted = true;
                    else finish(r != null && r.has("error") ? r.optString("error") : "This call has ended.", false);
                });
            });
        } else {
            // Back after a network drop: still in the call?
            JSONObject d = new JSONObject();
            try { d.put("callId", callId); } catch (Exception ignored) {}
            socket.emit("call:rejoin", new Object[] { d }, (Ack) a -> {
                JSONObject r = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : null;
                main.post(() -> {
                    if (r == null || !r.optBoolean("ok")) finish("Call dropped", false);
                    else if (!mediaUp()) askRestart();
                });
            });
        }
    }

    // ---- signalling --------------------------------------------------------

    private void onSignal(JSONObject data) {
        if (data == null || over || pc == null) return;
        JSONObject sdp = data.optJSONObject("sdp");
        if (sdp != null) {
            String type = sdp.optString("type");
            SessionDescription desc = new SessionDescription(SessionDescription.Type.fromCanonicalForm(type), sdp.optString("sdp"));
            pc.setRemoteDescription(new Sdp() {
                @Override
                public void onSetSuccess() {
                    main.post(() -> {
                        remoteSet = true;
                        for (IceCandidate c : pendingIce) pc.addIceCandidate(c);
                        pendingIce.clear();
                        if ("offer".equals(type)) answer();
                    });
                }
            }, desc);
            return;
        }
        JSONObject cand = data.optJSONObject("candidate");
        if (cand != null && cand.has("candidate")) {
            IceCandidate c = new IceCandidate(cand.optString("sdpMid", "0"), cand.optInt("sdpMLineIndex", 0), cand.optString("candidate"));
            if (remoteSet) pc.addIceCandidate(c);
            else pendingIce.add(c);
        }
        // {screen: bool} — the other person shares their screen: it arrives as a video track (onTrack).
    }

    private void answer() {
        if (pc == null || over) return;
        pc.createAnswer(new Sdp() {
            @Override
            public void onCreateSuccess(SessionDescription d) {
                main.post(() -> pc.setLocalDescription(new Sdp() {
                    @Override
                    public void onSetSuccess() {
                        main.post(() -> {
                            SessionDescription l = pc.getLocalDescription();
                            if (l == null) return;
                            try {
                                JSONObject s = new JSONObject().put("type", l.type.canonicalForm()).put("sdp", l.description);
                                signal(new JSONObject().put("sdp", s));
                            } catch (Exception ignored) {}
                        });
                    }
                }, d));
            }
        }, new MediaConstraints());
    }

    private void signal(JSONObject data) {
        if (socket == null) return;
        try {
            socket.emit("call:signal", new JSONObject().put("callId", callId).put("data", data));
        } catch (Exception ignored) {}
    }

    private void askRestart() {
        try { signal(new JSONObject().put("restart", true)); } catch (Exception ignored) {}
    }

    private boolean mediaUp() {
        if (pc == null) return false;
        PeerConnection.IceConnectionState s = pc.iceConnectionState();
        return s == PeerConnection.IceConnectionState.CONNECTED || s == PeerConnection.IceConnectionState.COMPLETED;
    }

    private class PcObserver implements PeerConnection.Observer {
        @Override public void onSignalingChange(PeerConnection.SignalingState s) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState s) {
            main.post(() -> {
                if (over) return;
                if (s == PeerConnection.IceConnectionState.CONNECTED || s == PeerConnection.IceConnectionState.COMPLETED) {
                    if (startedAt == 0) startedAt = System.currentTimeMillis();
                    main.removeCallbacks(giveUp);
                    setState("active", "");
                } else if (s == PeerConnection.IceConnectionState.DISCONNECTED || s == PeerConnection.IceConnectionState.FAILED) {
                    if (startedAt > 0) {
                        setState("reconnecting", "Reconnecting…");
                        askRestart();
                        main.removeCallbacks(giveUp);
                        giveUp = () -> {
                            if (!mediaUp()) hangUp("Call dropped");
                        };
                        main.postDelayed(giveUp, 30000);
                    }
                }
            });
        }
        @Override public void onIceConnectionReceivingChange(boolean b) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState s) {}
        @Override public void onIceCandidate(IceCandidate c) {
            main.post(() -> {
                try {
                    signal(new JSONObject().put("candidate", new JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)));
                } catch (Exception ignored) {}
            });
        }
        @Override public void onIceCandidatesRemoved(IceCandidate[] c) {}
        @Override public void onAddStream(MediaStream s) {}
        @Override public void onRemoveStream(MediaStream s) {}
        @Override public void onDataChannel(DataChannel d) {}
        @Override public void onRenegotiationNeeded() {}
        @Override public void onAddTrack(RtpReceiver r, MediaStream[] s) {}
        @Override public void onTrack(RtpTransceiver t) {
            MediaStreamTrack track = t.getReceiver().track();
            if (track instanceof VideoTrack) {
                main.post(() -> {
                    remoteVideo = (VideoTrack) track;
                    if (remoteSink != null) remoteVideo.addSink(remoteSink);
                    if (listener != null) listener.onRemoteVideo(true);
                });
            }
        }
    }

    private abstract static class Sdp implements SdpObserver {
        @Override public void onCreateSuccess(SessionDescription d) {}
        @Override public void onSetSuccess() {}
        @Override public void onCreateFailure(String e) { Log.w(TAG, "sdp create " + e); }
        @Override public void onSetFailure(String e) { Log.w(TAG, "sdp set " + e); }
    }

    // ---- controls ----------------------------------------------------------

    void attach(VideoSink local, VideoSink remote) {
        if (localSink != null && videoTrack != null) videoTrack.removeSink(localSink);
        if (remoteSink != null && remoteVideo != null) remoteVideo.removeSink(remoteSink);
        localSink = local;
        remoteSink = remote;
        if (local != null && videoTrack != null) videoTrack.addSink(local);
        if (remote != null && remoteVideo != null) remoteVideo.addSink(remote);
    }

    void setMuted(boolean on) {
        muted = on;
        if (audioTrack != null) audioTrack.setEnabled(!on);
    }

    void setSpeaker(boolean on) {
        speaker = on;
        AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        if (am != null) am.setSpeakerphoneOn(on);
    }

    void setCamera(boolean on) {
        cameraOn = on;
        if (videoTrack != null) videoTrack.setEnabled(on);
    }

    void flipCamera() {
        if (capturer != null) capturer.switchCamera(null);
    }

    private void routeAudio(boolean on) {
        AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            if (on) {
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                am.setSpeakerphoneOn(speaker);
            } else {
                am.setSpeakerphoneOn(false);
                am.setMode(AudioManager.MODE_NORMAL);
            }
        } catch (Exception ignored) {}
    }

    private void setState(String s, String text) {
        state = s;
        stateText = text;
        if (listener != null) listener.onState(s, text);
        NativeCallService.update(app);
    }

    void hangUp(String text) {
        if (over) return;
        if (socket != null && socket.connected()) {
            try { socket.emit("call:end", new JSONObject().put("callId", callId)); } catch (Exception ignored) {}
        }
        finish(text == null ? "Call ended" : text, false);
    }

    private void finish(String text, boolean tellServer) {
        if (over) return;
        if (tellServer && socket != null && socket.connected()) {
            try { socket.emit("call:end", new JSONObject().put("callId", callId)); } catch (Exception ignored) {}
        }
        over = true;
        main.removeCallbacks(giveUp);
        setState("ended", text);
        // Give the last emit a moment to leave before the connection closes.
        main.postDelayed(this::release, 600);
    }

    boolean isOver() {
        return over;
    }

    private void release() {
        try { if (socket != null) { socket.off(); socket.disconnect(); } } catch (Exception ignored) {}
        try { if (capturer != null) { capturer.stopCapture(); capturer.dispose(); } } catch (Exception ignored) {}
        try { if (pc != null) pc.dispose(); } catch (Exception ignored) {}
        try { if (videoSource != null) videoSource.dispose(); } catch (Exception ignored) {}
        try { if (audioSource != null) audioSource.dispose(); } catch (Exception ignored) {}
        try { if (textureHelper != null) textureHelper.dispose(); } catch (Exception ignored) {}
        try { if (factory != null) factory.dispose(); } catch (Exception ignored) {}
        try { if (egl != null) egl.release(); } catch (Exception ignored) {}
        socket = null;
        pc = null;
        capturer = null;
        routeAudio(false);
        NativeCallService.stop(app);
        synchronized (NativeCallEngine.class) {
            if (current == this) current = null;
        }
    }
}
