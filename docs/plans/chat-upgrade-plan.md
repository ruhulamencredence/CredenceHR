# Chat upgrade plan — closing the gap to WhatsApp / Messenger / Telegram

Status: analysis done 2026-12-02 (read-only code review), work in phases.
Every new thing below follows CLAUDE.md: permission-gated from day one
(layer / Self Service switch; sensitive ones explicit-only), liquid-glass
popups, docs kept in step.

Tick a line when it is built, tested and committed. "Live" is a separate
step: nothing here goes to `deployed-live` until it is asked for.

## What already exists (do not rebuild)

- Rooms: direct / group / community (+ sub-groups), admin/member, invite
  links, group photo + description, "only admins send" / "only admins edit".
- Messages: text, image, file, voice, system; reply, edit, forward, unsend,
  delete-for-me, reactions (who reacted), pins (3), stars, @mention,
  swipe-to-reply, disappearing messages.
- State: double tick + who-read list, typing, online, "About".
- Lists: archive, mute, favourites, labels/folders, unread mark, wallpaper,
  in-chat search.
- Calls: 1-1 audio/video, group (max 8), missed-call log, Android incoming
  screen, iPhone web-push ring, TURN support.
- Push: FCM + web push, @mention beats mute. Files on disk, max 50 MB.

## Gaps found

### A. Big (daily use)
1. No video sending (attach accepts image/pdf/doc/docx/xlsx only; server has a video folder).
2. No camera capture, one file at a time, no caption, no compression.
3. A failed send is silent: text is cleared, no pending / failed / retry, no
   offline outbox, no client id (a retry can double-post).
4. No upload progress / cancel.
5. No search across all chats (messages, files, links).
6. No emoji picker (reaction row has 6 quick emoji only), no stickers/GIF.
7. No link preview.
8. Desktop: Enter does not send (Ctrl/Cmd+Enter does).

### B. Medium (missing features)
poll · location · contact card · voice waveform / speed / hold-to-record ·
round video message · saved drafts per chat · scheduled / silent send ·
last seen · translate · bots / in-chat HR actions.

### C. Calls
no screen share · group call capped at 8 (mesh WebRTC; more needs an SFU) ·
STUN is Google public only (TURN must be configured in `.env`, see
Call-Setup-TURN.md) · no call-back request.

### D. Reliability / scale
- Attachments: the app already sends the raw file as the body (no base64); the server still holds the whole file in RAM and there is no resume.
- No resumable upload.
- History jump loads page after page (slow in rooms with thousands of messages).
- Catch-up after a socket reconnect was missing — fixed in 1.1.
- No per-user send rate limit / spam guard found.
- Push: no reply/mark-read action, no grouping per chat.

### E. Privacy / security (decisions, not just gaps)
No end-to-end encryption (kept on purpose for audit/HR needs — record the
decision). No read-receipt / last-seen privacy switch. No "view once".
No message export / retention policy for compliance.

## Phases

### Phase 1 — trust and daily use (start here)
- [x] 1.1 (2026-12-02, on nice-fermi/funny-lamport, not live) Reliable sending: client id, pending/failed states, tap-to-retry,
      offline outbox, reconnect catch-up, server de-dupe by client id.
      Built: `src/lib/chatOutbox.ts`, `chat_messages.client_id`, test
      `docs/test-logs/2026-12-02/scripts/chat-reliable-send.cjs` (all pass).
      Not covered: a picked file does not survive closing the app; the
      reconnect catch-up reloads the newest 50 messages of the open chat.
- [x] 1.2 (2026-12-02, not live) Video + camera + upload progress/cancel. (several files + captions + paste/drop were done by another session: ChatAttachPreview)
      Permission: Module Access switch `Chat: send videos` (`users.can_send_chat_video`, off by default, Superadmin always) — chosen over a layer because Chat has
      no layer set; same pattern as `can_use_disappearing`. Watching needs nothing.
      Built: message_type `video`, video card (tap = download with % then play), Camera button (phone only), XHR upload with % and Cancel.
      Test: `docs/test-logs/2026-12-02/scripts/chat-video-camera-progress.cjs`.
      Not covered: no video thumbnail/duration on the card, no compression, no resume of a cut upload.
- [x] 1.3 (2026-12-02, not live) per-chat drafts: `src/lib/chatDrafts.ts`, "Draft:" on the chat list, kept across switch/reload/restart, kept through an edit. Device-local (not synced between phone and computer). Test `chat-drafts.cjs`. (Desktop Enter-sends was done by another session.)
- [x] 1.4 (2026-12-02, not live) Search across all chats (messages / files / links): `GET /api/chat/search`, chips under the list's search box, tap = open + jump. Test `chat-global-search.cjs`. Plain LIKE (no full-text index): fine for current volume; a FULLTEXT index is the next step if chats grow to millions of rows.

### Phase 2 — modern feel
- [x] 2.1 (2026-12-02, not live) Emoji picker (message box + "+" more reactions; own ~600-emoji list `src/lib/emojiData.ts`, no package) and link preview (clickable links for everyone; cards behind switch `Chat: link previews` = `users.can_use_link_preview`, off by default; SSRF-guarded `LinkPreviewService.ts`, cache `chat_link_previews`). Tests `chat-emoji-picker.cjs`, `chat-link-preview.cjs`, `tests/link_preview.test.ts`. Not covered: no skin-tone variants; one card per message (first link); no card for our own site; real internet fetch not exercised in the sandbox (parse/redirect/limits tested against a local server with the guard off).
- [x] 2.2 (2026-12-02, not live) Voice: waveform player `VoiceNote.tsx` (real waveform by Web Audio decode, 1x/1.5x/2x shared + remembered, tap/drag to seek, one at a time), hold-to-record with slide-left cancel / slide-up lock / <1 s dropped, live level bars (browser). No new permission, no server change except the audio-vs-video fix below. Test `chat-voice-note.cjs`. Not covered: no level bars on the Android app (plugin gives none); no auto-play of the next voice; not tried on a real phone (touch events are pointer events, tested with a mouse); a voice over several minutes decodes in full (memory).
      Bug found and fixed on the way: the 1.2 video gate treated browser-recorded `voice-message.webm` as video.
- [x] 2.3 (2026-12-02, not live) Poll, location, contact card — each its own Module Access switch (`can_send_chat_poll` / `_location` / `_contact`, off by default); seeing and voting need none. 📎 menu (`AttachMenu`) lists only what is allowed. New `message_type`s poll/location/contact, `chat_messages.payload`, tables `chat_polls` / `chat_poll_options` / `chat_poll_votes`, endpoints `/api/chat/polls/:id{,/vote,/voters,/close}`, live `poll_updated`. Contact card is built by the server from the employee record (cannot be forged); location is one-time (OSM tile map); none can be forwarded. Test `chat-rich-messages.cjs`. Not covered: live location; anonymous polls; poll end time; editing a poll; pending (not yet sent) polls/locations are not kept if the app closes; not tried on a real phone.

### Phase 3 — larger investments
- [x] 3.1 (2026-12-02, not live) Screen share built: switch `Chat: screen sharing` (`can_share_screen`, off by default), one-to-one (audio: added track + renegotiation; video: replaceTrack) and group calls (a person joining mid-share gets it), banner, whole-screen view, server drops the `screen` signal without the switch (media itself is peer to peer). Computers' browsers only (no `getDisplayMedia` in the phone app). Test `chat-screen-share.cjs`. **Bigger group calls (> 8): built afterwards as 3.1b** (LiveKit, env-gated; mesh stays the default) — see `docs/plans/chat-big-group-calls.md`.
- [x] 3.2 Scheduled message, translate, last-seen + read-receipt privacy.
      - [x] scheduled message (2026-12-02, not live): switch `Chat: schedule messages` (`can_schedule_chat_message`), table `chat_scheduled`, 30 s background job with re-checks, 📎 > Schedule message sheet (list / Send now / Cancel). Test `chat-scheduled.cjs`. Text only; max 20 waiting, 1 min to 90 days.
      - [x] last seen + read-receipt privacy (2026-12-02, not live): switch `Chat: last seen & privacy` (`can_use_chat_privacy`, off by default); last seen in the one-to-one header only between two accounts that both have the switch, neither hiding, sharing a chat; My chat profile > Privacy: hide last seen/online and read receipts off — both reciprocal, enforced on the server (presence list/events, `message_read`, receipts, who-read); delivered ticks and the stored reads stay. Test `chat-privacy.cjs`. Not covered: per-person exceptions ("nobody except…"); group-by-group settings; last seen for groups.
      - [x] translate (2026-12-02, not live): switch `Chat: translate messages` (`can_translate_chat`, off by default); Translate in the message menu; ONLY that message's text goes to Gemini (existing Assistant keys), as data between tags; nothing stored; answer shown to the asker only. Test `chat-translate.cjs` with a local stand-in for the AI service. Note: the real Gemini was not called from the sandbox (no key / network) — the request shape and the privacy of what is sent are verified against the stand-in.
- [x] 3.1b (2026-12-02, not live) Bigger group calls through a LiveKit media server — `.env` `LIVEKIT_*` turns it on (off = mesh, max 8, as before); up to `GCALL_SFU_MAX` (40) people, screen-share right inside the token, screen as its own tile. Test `chat-sfu-group-call.cjs` (local LiveKit, real video between 3 browsers). Not done: real server rollout, speaker view, recording, tried on a phone, automatic reconnect.
- [x] 3.3 (2026-12-02, not live) In-chat HR actions — scope chosen with the user: an **Approvals sheet** in Chat (`ChatApprovals.tsx`, button with badge, switch `Chat: approvals` = `users.can_use_chat_approvals`, off by default). Lists the account's own pending approvals (existing `/api/my-approvals`) and approves / rejects leave and timesheet/attendance items through the existing decision endpoints (reject needs a reason); everything else links to the full Approve Application page. No new capability (the existing endpoints enforce who may decide), so the switch only shows the button. Test `chat-approvals.cjs`. Not done: apply for leave from Chat (the leave form has many rules — its own step); approval cards pushed into chat (needs a bot account touching user lists/headcount); quick approve for bill claims, asset/ride requests.
- [x] 3.4 (2026-12-02) Decide + document: written as `docs/plans/chat-data-policy.md` — what the code does today (checked), E2E = No with reasons, retention options + recommendation, export / legal-hold options, a checklist of decisions **still needed from management / HR / legal** (nothing there is switched on). Also fixed a retention gap found while writing it: a scheduled message's waiting copy of the text is now emptied once sent or cancelled. Cross-referenced in 04-security and 05. **Then built the same day (3.4b):** Admin Panel -> Chat Data (Superadmin only) — retention period (off by default, count-confirmed, daily job + Erase now), legal holds (enforced on Unsend / Edit / group delete / disappearing / retention), export of one chat or one person (reason + log), activity log (`chat_audit`). Test `chat-data.cjs`. Not built: second approver, employee self-export, audit copy of edits.

## To verify on the way
image compression · links clickable · draft keeping ·
TURN configured on the live server.
