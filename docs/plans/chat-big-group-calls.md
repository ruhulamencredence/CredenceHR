# Chat — bigger group calls (built 2026-12-02, off until LiveKit is configured)

Status: **BUILT 2026-12-02 (plan item 3.1b) with option A (self-hosted LiveKit), switched on only by `.env`.**
Leave `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` empty and nothing changes (mesh, max 8). The
decisions at the end (how big, self-hosted or hosted, the server with UDP ports and bandwidth) are still
management's — the code only needs them answered in `.env`. See "What is built" at the end.

## Where we are

A group call is a **mesh**: every participant keeps one WebRTC connection to every other
participant (`GroupCallLayer.tsx`, `GroupCallRoutes.ts`, `MAX_PARTICIPANTS = 8`). Each
person uploads their picture once per other person. With 8 people that is 7 uploads and 7
downloads per phone — already heavy on mobile data and on a weak phone's CPU. Going above
8 with a mesh would make calls stutter or fail, which is why the limit is there.

## What a bigger call needs: an SFU

A **Selective Forwarding Unit** is a media server: each person sends their picture **once**
to the server, which forwards it to the others. 30–50 people become practical. It also lets
us do things the mesh cannot: record a call, show only the active speakers, adapt quality
per viewer, and keep screen sharing smooth for a large audience.

## Options

| Option | What it is | Good | Costly |
|---|---|---|---|
| **A. LiveKit, self-hosted** (recommended) | Open-source SFU (Go) with a ready JS client. Our server hands each person a short-lived token; the media goes to the LiveKit server. | Mature, active, simplest to integrate; runs on our own server so media stays in-house | One more service to run, secure and update; needs UDP ports and enough bandwidth |
| B. mediasoup inside our Node server | SFU library used as code in our own process | No extra product to install | We write and maintain the signalling and scaling ourselves; a media bug can take the chat server down |
| C. A hosted service (LiveKit Cloud, Twilio, Daily…) | Rent the SFU | No servers to run | Calls leave our network (a privacy / contract decision); per-minute cost |

## What the server must have (for A or B)

- A public IP and a **UDP port range** open (typically 50000–60000) plus TCP/TLS 443 as a
  fallback; the existing TURN setup (`docs/Call-Setup-TURN.md`) stays for users behind strict firewalls.
- **Bandwidth is the limit:** a 720p participant uses roughly 1–2 Mbit/s up and the server
  sends each viewer up to that per visible tile. As a rough guide a 30-person video meeting
  needs a few hundred Mbit/s at the server; audio-only is tiny. Decide the call sizes first.
- CPU is modest for forwarding (no re-encoding), more if recording is added.

## What would change in the app

1. `GroupCallRoutes.ts` keeps starting / joining / ringing calls and the chat log line, but
   instead of relaying offers between phones it asks the SFU for a **room token**
   (a signed, short-lived credential) and returns it to the joining person.
2. `GroupCallLayer.tsx` connects to the SFU with that token instead of building a mesh;
   the tiles, mute, camera, speaker and screen-share buttons stay the same.
3. Who may join stays exactly as today: only chat members, only accounts with Calls
   (`can_use_calls`); screen sharing keeps its own switch (`can_share_screen`), now enforced
   by the SFU token's permissions — which makes the rule **stronger** than it can be in a mesh.
4. One-to-one calls stay peer to peer (they do not need an SFU).

## Rough size

| Step | Size |
|---|---|
| Install LiveKit on a test server, token endpoint, join from a web page | 2–3 days |
| Switch `GroupCallLayer` to it, keep every existing control, tests | 4–5 days |
| Raise the limit, speaker view / paging for many tiles | 2 days |
| Production rollout: ports, TLS, monitoring, firewall notes, docs | 2 days |

## Decisions needed

- [ ] Do we need calls bigger than 8? How big, and audio only or video too?
- [ ] Self-hosted (A) or hosted (C)? C is faster but puts call media on someone else's servers.
- [ ] Is a server with open UDP ports and the bandwidth above available?
- [ ] Should calls be recordable? (That needs the retention and consent decisions in
      `docs/plans/chat-data-policy.md` first.)


## What is built (2026-12-02)

- `SfuService.ts` — reads `LIVEKIT_*`, makes the 4-hour room token (`gcall-<callId>`, publish mic/camera only,
  screen share only for an account with `can_share_screen`, no data channel).
- `GroupCallRoutes.ts` — `gcall:join` answers with `sfu: {url, token, room, identity}` and an empty
  `participants` when configured; the cap is `GCALL_SFU_MAX` (default 40, 9–200) instead of 8. Who may join,
  ringing, missed-call and chat log line are untouched. One-to-one calls are untouched.
- `GroupCallLayer.tsx` — when the answer has `sfu`, connects with `livekit-client` (loaded only then), publishes
  the existing local mic/camera tracks, shows the others' tiles, screen share as its own tile, mute / camera /
  flip / leave work as before; more than 6 people switch to a scrolling 3-4 column grid. If the connection to the
  media server fails the person leaves the call with a message.
- Test `docs/test-logs/2026-12-02/scripts/chat-sfu-group-call.cjs` against a local LiveKit (`MODE=sfu`: 10 join,
  the 11th refused, token claims, 3 browsers with real video frames, screen tile, leave; `MODE=mesh`: unchanged
  limit of 8 without the media server).

**Not built / not verified:** a real server rollout (UDP ports, TLS, `wss://` reverse proxy, firewall) — only a
local dev LiveKit on one machine was used; no speaker-view / paging beyond a scrolling grid (all tiles stay
subscribed, `adaptiveStream` lowers quality for small tiles); no recording; the Android app was not tried with
the SFU (same `livekit-client` WebRTC engine as the browser, but untested on a phone); a person who loses the
media connection leaves the call instead of reconnecting automatically; load / bandwidth with 30–40 real people
was not measured.
