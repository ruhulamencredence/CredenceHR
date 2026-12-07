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


# Round 2 (analysis 2026-12-02, after Round 1 was built)

Same rules as Round 1: permission-gated from day one, liquid-glass popups, docs in step, nothing goes to
`deployed-live` until asked. Found by reading the code (not by running it) — "not found" means a search turned
nothing up.

## R2-A. Risk and reliability (do these first)
- [x] A1 (2026-12-02, not live) DONE: streamed to `uploads/chat/tmp`, size cap while it arrives, checks before the file is read; RSS growth for 3 x 45 MB 257 MB -> 29 MB. Test `chat-upload-limits.cjs`. Not done: resume of a cut upload; the rest of the old JSON+base64 path still reads in memory (small, legacy). Also fixed: every file-send failure used to read "No connection". -- Original finding: uploads are held whole in server RAM (`express.raw`, up to 50 MB each in `ChatRoutes.ts`): 20-30 people sending
      video at once costs ~1-1.5 GB. Stream to disk instead (also fixes memory for every other attachment). No resume.
- [x] A2 (2026-12-02, not live) PHOTOS DONE: JPEG/PNG/WebP > 300 KB go up at max 2048 px, JPEG 85% (11.6 MB -> 1.7 MB measured), GIF/small/other files untouched, metadata (GPS) dropped. Test `chat-photo-compress.cjs`. NOT done: video thumbnail / duration / compression; no "send original" choice; HEIC not decoded by the browser so sent as is. -- Original finding: photos are sent at full size (no client-side resize/compress found); video has no thumbnail / duration / compression.
- [x] A3 (2026-12-03, not live) DONE: every waiting item (text, picked photo/file as the Blob itself, poll, location, contact) is kept in IndexedDB and sent when the app opens again — even before Chat is opened; same `client_id` = never twice; 7-day expiry; the old localStorage copy is moved over; localStorage fallback for text/rich where IndexedDB is missing. Test `chat-outbox-persist.cjs`. Not tested: the fallback path, a real phone being killed mid-upload.
- [x] A4 (2026-12-02, not live) DONE: 4000 letters (REST, socket, edit; counter in the box), 40 messages / 10 s and 15 files / min per account (429 RATE_LIMITED, tap-to-retry, `CHAT_SEND_PER_10S` / `CHAT_UPLOAD_PER_MIN`). Per server process. Test `chat-upload-limits.cjs`. -- Original finding: No message-length cap and no per-user send rate limit found (only translate has one) — spam / a bug can flood a chat.
- [x] A5 (2026-12-03, not live) DECIDED + DONE: FULLTEXT was tried on MariaDB 10.11 and rejected — it finds nothing in Bangla text, no mid-word matches, nothing under 3 letters (server setting). LIKE measured on 1,000,000 messages: 0.12-0.19 s across 40 chats, 0.005 s inside one chat, worst case 2.7 s (member of 500 chats, no hit). Added instead: a database-side time limit (`CHAT_SEARCH_SECONDS`, default 5 s) -> 503 `SEARCH_TOO_SLOW` and a clear message in the list. Test `chat-search-guard.cjs` (normal + slow modes). Revisit only if chats reach tens of millions of rows (then a separate search index/engine, not FULLTEXT).
- [~] A6 (2026-12-03, not live) FIRST STEP DONE: the pure helpers and message-bubble pieces (text with links / @mentions, link card, video, photo, albums) moved to `chat/ChatMessageParts.tsx`, and the new-chat pickers (people, group / community, link group) to `chat/NewChatModals.tsx` — moved word for word, no behaviour change; `ChatPanel.tsx` 3,907 -> 3,339 lines. The chat component itself (the rest) is still one large function: splitting it further means moving shared state into hooks, which is where behaviour can change, so it is left for a step where each piece can be tested on its own.

## R2-B. Daily use still behind WhatsApp / Telegram
- [x] B1 (2026-12-03, not live) DONE: `GET /api/chat/rooms/:id/unread-marker`, "N unread messages" line, the thread starts there (earlier pages loaded up to 10), ↓ button. Test `chat-unread-divider.cjs`. Not done: no "jump to first unread" button once you have scrolled away (only the ↓ to the newest); the line is not kept after the chat is closed.
- [x] B2 (2026-12-03, not live) DONE: switch `Chat: select several messages` (`can_select_chat_messages`, off by default); "Select" in the message menu → tick rows (max 20) → Copy / Star / Forward / Delete for me. Only forwarding together is a new server capability (`POST /api/chat/messages/forward-many`, ≤20 messages × ≤5 chats, gated on the server, polls/locations/contacts/deleted skipped and counted); the rest loop over the existing per-message routes. Test `chat-multiselect.cjs`.
- [x] B3 (2026-12-03, not live) DONE: switch `Chat: photo albums` (`can_view_chat_albums`, off by default). Display only, decided in the client from the messages on screen (same sender, ≤2 min apart, no reply, no caption except the last, ≤10, ≥2) — no schema/server change, every photo stays its own message (own menu, star, reactions, viewer). Grid of 2–4 tiles with +N. Test `chat-albums.cjs`. Known limit: grouping is by time, not an explicit album id, so two separate sends within 2 minutes look like one album.
- [x] B4 (2026-12-03, not live) DONE: switch `Chat: @all in groups` (`can_mention_all_chat`, off by default), decided on the server when the message is stored (group only, 10/hour, not forwarded), pings everyone incl. muted, highlighted. Tests `chat-mention-all.cjs` + `chat-mention-all-who.ts`. Not tested: the real push on a phone.
- [x] B5 (2026-12-03, not live) PARTLY DONE: switch `Chat: notification options` (`can_use_chat_notify_options`, off by default) → (1) push to the author when someone reacts (`notifyReaction`, decided on the server, 10-min dedupe per person+message, not for own message / muted / Mentions-only chats), (2) per-group "Mentions only" (`chat_room_settings.notify_mode`, `PUT /api/chat/rooms/:id/notify-mode`, enforced in the push filter). Test `chat-notify-options.cjs` + `.ts`.
      B5b (2026-12-06, not live) BUILT, compile-checked only: Android app draws chat notifications itself — one per chat (a conversation that grows), all chats under one group header, **Reply** box and **Mark read** button, **Notification sound** per chat (group/contact info → opens the phone's own settings for that chat's channel; "Use default" removes it). Same switch (`can_use_chat_notify_options`). Server: `chat_push_tokens.native_chat` (set by the new app with `native:true`), `splitChatTokens` → such phones + the switch get a data-only `chat_message` push, everyone else the old notification; reactions stay plain. Android: `ChatNotify.java`, `ChatActionReceiver.java`, `ChatNotifyPlugin.java`, `LiveWakeMessagingService` routes `chat_message`. Test `chat-native-notify.cjs` + `.ts` (registration, the split, the exact Reply / Mark read requests, web unaffected); `./gradlew :app:compileDebugJavaWithJavac` passes. **Not proved: anything on a phone** — needs the new APK + checklist rows 33a–33h. Known limits: needs Android 8+ for a sound per chat; reading the chat on another device does not clear the phone's notification; the notification shows nothing while the app is on screen (as before).
- [~] B6 Voice-note transcription (**done**, switch `can_transcribe_chat`); stickers / GIF **not done** (outside service, licensing — low priority for a company).
- [x] B7 (2026-12-03, not live) DONE: reply threads — switch `Chat: reply threads` (`can_use_chat_threads`, off by default) → "N replies" under a message opens a sheet with the message + all replies (and replies to replies) and a box to answer there; replies are ordinary `reply_to_id` replies, no schema change, nothing stored. `GET /api/chat/messages/:id/thread` + `reply_count` on history. Test `chat-threads.cjs`. Known limit: replies that are photos/voice show as a label (📷 Photo), not the media; no live update of an open thread from other people's replies except when this chat gets a new message.
- [x] FIX (2026-12-03, not live) from the full chat analysis: group Members list had no search / paging / ID line → search by name, Employee ID, designation, department, 50 at a time, second line under the name; `@` list the same and Bangla names can be typed (was ASCII only); @mention is stored by member id (`payload.mentions`, checked on the server) so two people with one name are told apart; hand-typed names: longest first, a shared name is never guessed. Tests `chat-members-mentions.cjs` + `chat-mentions-who.ts`. Old apps (no ids) fall back to the hand-typed rules. The highlight inside a message is still by name text (two namesakes both look highlighted).

## R2-C. HR / company specific (where we can beat WhatsApp)
- [x] C1 (2026-12-03, not live) DONE. Decisions (owner): only the HR/Admin module sees reports; kept until handled + 1 year. Built: switch `Chat: report a message` (`can_report_chat_messages`, off by default) → "Report to HR" in the message menu; Admin module `chat_reports` (layers `read`, explicit `report_resolve`) → queue Open/Resolved/Dismissed, snapshot + 5 messages each side, note required to resolve/dismiss, every open/change in `chat_audit`, handled reports erased after 365 days, 10 reports/hour/account. Test `chat-reports.cjs` + `chat-reports-sweep.ts`. (No block feature — at work the report path matters more.)
      Decisions recorded for C2 (owner): acknowledge is optional per notice (sender ticks "Needs acknowledgement"); C5 (owner): off by default, per-account switch, only the messages the requester could see (unread, max ~200), nothing stored, not in held / disappearing chats.
- [x] C2 (2026-12-03, not live) DONE as "path 3" (owner's choice): the Notices module already does audience / read count / acknowledge / push / popup / email / reminders, so nothing is copied into chat. Switch `Chat: Notices` (`can_view_chat_notices`, off by default) → a bell button with the unread count in the chat list header; its popup is the Notice Board's own list (`/api/notices/board`, `/seen`, `/ack`), so read counts stay in Notices; no new API, no chat message / room, no second push. Test `chat-notices.cjs`. NOT done on purpose: posting a copy into a chat (path 1/2 — double alerts, replies would not match acknowledgement).
- (old text) C2 Announcements: send to all staff / a department / a project, count "read", optional "I acknowledge". Decision needed:
      is acknowledge mandatory for some notices?
- [x] C3 (2026-12-03, not live) DONE: switch `Chat: group join controls` (`can_use_chat_join_controls`, off by default) → link expiry (1 d / 7 d / 30 d / never; an expired link is dead for everyone) and "Approve new members" (`join_approval`, `chat_join_requests`, admin list + approve/decline, 24 h cool-off after a decline, approval off admits the waiting). Existing links stay without expiry until an admin sets one. Test `chat-join-controls.cjs`.
- [x] C4 (2026-12-03, not live) DONE: switch `Chat: department / project groups` (`can_use_chat_linked_groups`, off by default) → a group admin links a group to a department (active employees) or a project (Project Access); people with Chat follow it on link, on "Sync now" and every 10 min. Only sync-added members (`auto_linked`) are removed; hand-added members and admins stay; someone who left on purpose (`chat_link_optout`) is not put back; Unlink always allowed. Test `chat-linked-groups.cjs`.
- [x] C5 (2026-12-03, not live) DONE: switch `Chat: AI summary of unread messages` (`can_summarize_chat`, off by default) → "Summarize with AI" under the unread line (3+ unread); only text the person could see (latest 200 after the unread point), people sent as P1/P2 and names put back, nothing stored, no legal-hold / disappearing chats, 6 a minute. Test `chat-summary.cjs` against a stubbed AI service (real Gemini not called).
- [ ] C5 AI summary of unread / yesterday's decisions (switch-gated; privacy decision first).

- [x] WA-1 (2026-12-06, not live) DONE, asked by the owner from a WhatsApp screenshot: (1) day dividers in a chat (Today / Yesterday / weekday within a week / `dd-Mon-yyyy`) + a floating day pill while scrolling + the same day words on the chat list — no switch (display of dates already shown); (2) a **Groups** chip next to All / Unread / Favorites — switch `Chat: Groups filter` (`can_use_chat_groups_filter`, off by default), no new API; (3) a **Communities** section — switch `Chat: Communities` (`can_view_chat_communities`, off by default): computer left bar (Chats / Communities), phone bottom-bar tab, each community with its groups; groups not joined show name + member count only with Join / Ask to join (`GET /api/chat/communities/:id/groups`, `POST …/groups/:groupId/join`, server-checked: switch, community member, group under that community, join approval respected). Test `docs/test-logs/2026-12-06/scripts/chat-days-groups-communities.cjs` (45 checks).

- [x] FIX (2026-12-07) Search found nothing on live ("No messages found" for a caption that exists): `SET STATEMENT … FOR` is MariaDB-only; on a database that refuses it the query failed and the page showed the failure as "nothing found". Now falls back once to the MySQL `MAX_EXECUTION_TIME` hint; failures show their reason; a slower older answer no longer replaces the newest.

## R2-D. Built but still unproven
[~] D (2026-12-03) PARTLY DONE: no phone or attached computer was available to the build session, so a real-phone pass is NOT done. Done instead: a phone-sized, touch-emulated smoke test (`chat-mobile-smoke.cjs`, Pixel 7 + iPhone 14 profiles — layout, popups inside the screen, tap size, no page errors); it found one real problem (the "N replies" link was 17 px tall, now 34 px). The checklist for a person with real phones is `docs/plans/chat-real-phone-checklist.md` (33 rows). Nothing goes live until it is run.
Real phone for voice, camera, location, calls, push · real Gemini for translate · real internet for link preview · a real
LiveKit server (ports, TLS, load) · poll anonymous / end time · live location · last-seen exceptions · Chat Data: second
approver, employee self-export, audit copy of edits.

Order agreed: A1 + A2 + A4 first, then B1 / B4 / B2 / B3, then C1 / C2 (after the two decisions), A6 along the way, a real-phone pass
before any of it goes live.
