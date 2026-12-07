# Chat — real-phone checklist (Round 2, item D)

**Why this file exists:** the cloud session that built Chat has no phone and no attached computer, so it can only emulate a phone-sized
screen in Chromium (`docs/test-logs/2026-12-02/scripts/chat-mobile-smoke.cjs`: layout, tap size, popups inside the screen, no page errors —
all pass on Pixel 7 and iPhone 14 profiles). It can **not** prove anything that needs the real device. Those are below. Run them on a
real Android phone (the installed app) and, if staff use iPhones, one iPhone (browser / PWA). Tick each row and write what happened.

**Before you start:** two phones (A and B) with two test accounts in one group and one direct chat. In Module Access turn on for account A the
switches you want to try: Chat: video, polls, location, contact, translate, summary, transcribe, threads, Notices, @all, notification options,
screen share. Nothing here goes live until this list is done (see CLAUDE.md / deploy rule: only on "deployed live e dao").

| # | Check (do it on the phone) | Expected | Pass? / notes |
|---|---|---|---|
| 1 | A sends a text; B has the app **closed** (swiped away) | B gets a push within ~10 s; tapping it opens that chat | |
| 2 | B app in **background** (not closed) | push arrives; no duplicate | |
| 3 | A reacts to B's message (switch "notification options" on for B) | B gets a "reacted" push once (not again within 10 min) | |
| 4 | Group set to **Mentions only** for B; A writes plain text, then `@B` (pick from list) | plain: no push; @B: push even if muted | |
| 5 | A writes `@all` (switch on) | every member gets a push, muted ones too | |
| 6 | Hold the mic button, speak, release | voice message sent, plays on B, waveform shows | |
| 7 | Hold the mic, slide left | recording cancelled, nothing sent | |
| 8 | Slide up to lock, speak 30 s, tap send | sent in full | |
| 9 | Voice message → Transcribe (switch on) | text appears under it. **Check Bangla accuracy, and that Gemini accepts the phone's audio format (audio/webm vs mp4/aac)** — if it errors, tell the developer the exact message | |
| 10 | Camera button → take a photo → add caption → send | arrives compressed (check size), caption shown | |
| 11 | Pick 3 photos at once | arrive as one album bubble (switch "albums" on for B) | |
| 12 | Record a short video and send (switch "video" on) | plays on B; progress bar and cancel work | |
| 13 | Start sending a 30 MB file, then **kill the app** mid-upload, reopen | message is retried/sent once, never twice (outbox) | |
| 14 | Turn on airplane mode, send 3 texts, turn it off | all 3 go, in order, once each | |
| 15 | Share location (one-time) | map card shows; opens the map app | |
| 16 | Live location (if used) for 15 min | B sees it move; stops at the end | |
| 17 | Link in a text (switch "link preview" on) | preview card with title/picture from the real internet | |
| 18 | 1-to-1 voice call A→B, B app closed | B rings (full-screen/CallKit-like), answer, two-way audio, speaker toggle | |
| 19 | 1-to-1 video call, flip camera, mute | works | |
| 20 | Screen share inside a call (switch on) | B sees A's screen | |
| 21 | Group call with 4+ people (mesh) / more if LiveKit is configured | everyone hears everyone; no one stuck on "connecting" on mobile data | |
| 22 | Call on **mobile data on both sides** (no Wi-Fi) | connects (TURN configured?) — if not, see Call-Setup-TURN.md | |
| 23 | Translate a message (switch on) | Bangla ⇄ English reads naturally | |
| 24 | Group with 3+ unread → open → "Summarize with AI" | sensible summary, names put back | |
| 25 | Notices bell (switch on); an unread notice exists | badge count right; open → full notice; "I have read this" counts in Notices report | |
| 26 | Thread: reply to a message twice, open "2 replies" | thread sheet opens, easy to tap, reply from inside works | |
| 27 | Group Info → Members in a big (50+) group | search finds by name / ID / designation; 50 at a time | |
| 28 | `@` list in a group with two people of the same name | told apart by designation; the right one is pinged | |
| 29 | Rotate the phone while a popup is open | popup stays on screen, nothing cut off | |
| 30 | Keyboard open + composer + emoji picker | composer not hidden behind the keyboard | |
| 31 | Back button (Android) inside: popup, group info, thread sheet, chat | closes the top layer first, never leaves the app unexpectedly | |
| 32 | Dark mode / large font setting | text readable, buttons not cut | |
| 33 | (new APK needed, account with "Chat: notification options") App closed, someone writes in a chat | one notification for that chat with **Reply** and **Mark read** | |
| 33a | Three messages in the same chat | still ONE notification, the three lines inside it (group: sender names shown) | |
| 33b | Messages from two chats | two notifications under one "Chat" header | |
| 33c | Reply from the notification | the reply arrives in the chat for the others; the notification shows "You: …"; the chat is read up to that message | |
| 33d | Reply with mobile data off | the notification says "Not sent — open the app to try again" | |
| 33e | Mark read | the notification goes; the chat's unread count in the app is 0 | |
| 33f | Tap the notification | the app opens on that chat; the notification goes | |
| 33g | Group info → Notification sound → pick another tone | the phone's settings page for that chat opens; the next message in that chat plays that tone, other chats the default; "Use default" puts it back | |
| 33h | Same account WITHOUT the switch, or an old APK | plain notification as before (no buttons) — nothing broken | |

## Server-side items that also need a real environment (not a phone)
- Real Gemini key: translate / summary / transcribe (all tested with a stub only).
- A real LiveKit server (ports, TLS, load) before turning on big group calls.
- Chat search on real data size (the 5 s limit has only been fired on a test setting).
- Poll anonymous / end time, last-seen exceptions, Chat Data second approver and self-export.

## How to report
For each failed row: phone model, Android/iOS version, app version, what you did, what happened, a screenshot or screen recording.
