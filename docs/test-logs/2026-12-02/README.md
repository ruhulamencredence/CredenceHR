# 2 December 2026 — Chat: sending that does not lose a message

`scripts/chat-reliable-send.cjs` (dev server :3200) — two fresh accounts, real browser:

1. offline send: bubble with a clock at once, box cleared, server has nothing yet; back online it goes once, one bubble, the phone-made id is stored
2. same id twice over REST: one row, second answer flagged `duplicate`; no id = old behaviour
3. server says no (admins-only group API 403; a refused send in a chat): "Not sent — Not a member of this room." with Delete, no Retry
4. socket dropped (`engine.close()`), a message arrives meanwhile, it shows up by itself after reconnect
5. a file with a caption (attach preview) goes through the outbox: stored once with an id, one bubble, no clock left

Result: ALL PASS. Screenshots in `shots/`.

## Chat 1.2 — videos, camera, upload progress/cancel

`scripts/chat-video-camera-progress.cjs` — ffmpeg test clip, real browser, CDP upload throttle:

1. API: without the `Chat: send videos` switch a video is refused (403) however labelled (type, MIME, or an `.mp4` called octet-stream); photos still go; with the switch it is stored as `video` (octet-stream `.mp4` → `video/mp4`); non-video with type video → 400
2. UI without the switch: the picker has no `video/*`; a picked video is turned away with a message, no preview
3. UI with the switch: preview → Send → card with the file name → tap → the video plays (duration read)
4. Camera button: visible on a phone, not on a computer; asks for photo or video
5. Slow upload shows a percentage; Cancel removes the message and nothing is stored; re-sent at full speed it is stored once

Result: ALL PASS (and `chat-reliable-send.cjs` still ALL PASS).

## Chat 1.3 — drafts

`scripts/chat-drafts.cjs`: text typed in one chat does not follow into another; the list shows "Draft: …"; kept after a reload; sending or emptying clears it; editing a sent message and cancelling brings the draft back; stored per account id.

Result: ALL PASS (1.1 and 1.2 tests re-run, still ALL PASS).

## Chat 1.4 — search across all chats

`scripts/chat-global-search.cjs`: API — messages/files/links each find their own, Bangla works, only chats the account is in, "Delete for me" / unsent / system notes left out, one letter finds nothing, `%`/`_` not wildcards, another account sees only its own chat, no sign-in = 401. UI — hits under the chat list with the chat's name and the match marked, Files / Links chips, tapping a hit opens the chat with the message in view, "Nothing found.".

Result: ALL PASS (1.1–1.3 tests re-run, still ALL PASS).

## Chat 2.1 — emoji picker, links, link preview cards

- `scripts/chat-emoji-picker.cjs`: smile button opens the picker; emoji goes in at the cursor, picker stays open, Esc / outside closes; Recent first; search ("heart", "invoice"); "+" after the quick reactions opens it in the message menu and the chosen emoji is the reaction; an emoji-only message sends. ALL PASS.
- `scripts/chat-link-preview.cjs`: 403 without the switch, Module Access turns it on; 12 unsafe addresses refused (404) with nothing local opened and nothing cached; a cached preview shows as a card (title, text, picture, site) only for an account with the switch, the link is clickable for both; a dead site leaves no card and is remembered as a miss. ALL PASS.
- `tests/link_preview.test.ts` (`npm run test:link-preview`): blocked/allowed address tables incl. IPv6 and IPv4-mapped, `checkUrl` cases (numeric hosts, ports, credentials, schemes), page reading (OG / Twitter / title, entities), redirect, oversize page and picture, non-HTML, redirect loop; guard on = local server never reached; connect-time lookup refuses private answers. 6/6 pass.
- Bug caught by the test on the way: a shared `/g` regex made the second use of `firstLink` skip the link in the text (stale `lastIndex`).

## Chat 2.2 — voice waveform player, speed, hold-to-record

`scripts/chat-voice-note.cjs` (Chromium with a fake microphone; ffmpeg voice 4 s: quiet 2 s then loud 2 s):

1. Player: 36 bars that follow the voice (quiet start 15 %, loud end 99 %), length 0:04, play/pause, 1.5x and 2x really change the audio (2x moves ~2x real time), tapping 75 % of the waveform jumps to ~3 s, the second voice starts at the same speed, playing one stops the other, speed remembered after a reload.
2. Recording: quick tap keeps recording (Discard/Send bar, live level bars); hold >= 1 s and release sends; slide left = "Release to cancel" and nothing is sent; hold < 1 s dropped with a hint; slide up = "Release to lock", stays recording, then Send.

Result: ALL PASS. Found on the way: `voice-message.webm` (audio/webm) was caught by the 1.2 video gate -> fixed, covered in `chat-video-camera-progress.cjs`.

## Chat 2.3 — poll, location, contact card

`scripts/chat-rich-messages.cjs` (API + two browsers; OSM tiles stubbed):

1. Switches: 403 without each of the three; Module Access turns each on; a new account has none
2. Poll: question/option rules (none, one, duplicates, eleven -> 400), one poll for a retried id, B without a switch can vote, single vs multiple answer, a changed vote moves, outsider 404, bad option 400, voters listed, only the maker (or admin) closes, closed takes no votes, message list carries the poll with B's own pick
3. Location: bad coordinates 400, stored rounded with a readable label
4. Contact: unknown person 404; name/designation/phone come from the employee record even when the request forges them
5. Forward: poll, location, contact -> 400
6. UI: an account without the switches goes straight to the file picker; the 📎 menu lists the four entries; a poll made in one browser is voted in another and the count changes live in the first; View votes; Close poll shows "Poll closed" live and B has no close button; location popup shows the browser's position and a card with an Open map link and tile map; contact picked by typing a name shows name, designation, phone

Result: ALL PASS.

## Chat 3.3 — Approvals sheet in Chat

`scripts/chat-approvals.cjs` (real leave applications through the real reliever step):

1. Switch: a new account has none and no button; Module Access turns it on; a Superadmin has the button without it
2. Approve: the reliever sees a badge of 2, the sheet lists both leave requests (who, what, dates), Approve removes the row, "Approved." shows, and the request really appears in the next approver's own list
3. Reject: no reason -> refused with a hint, nothing decided; with a reason -> "Rejected." and the employee's leave is rejected
4. Empty: "Nothing is waiting for you.", badge gone
5. A bill claim (stubbed list) shows its amount but has no Approve/Reject here, only a link that opens the Approve Application page

Result: ALL PASS.

## Chat 3.2a — scheduled messages

`scripts/chat-scheduled.cjs`: 403 without the switch, Module Access turns it on; too soon / past / >90 days / empty / bad date refused, a chat you are not in and an admins-only group refused, the time is kept as the instant asked, list and cancel are the maker's only, 20 waiting is the limit and cancelled ones are never sent; Send now sends at once; the background job sends what is due once (`client_id sched-<id>`) and marks a send the sender may no longer make as failed with the reason; UI: text from the box prefilled, listed, box cleared, appears live in the other browser when due.

Result: ALL PASS.

## Chat 3.2b — last seen and read-receipt privacy

`scripts/chat-privacy.cjs` (API, real sockets, browser): 403 without the switch and nothing changes; last seen shows only between two switch accounts, not for a no-switch account or a stranger, hiding is both ways and unhiding brings it back; the online list leaves a hidden account out and a hiding account's own list is empty; receipts off: no live "read" to the other side, ticks show delivered but not read, "who read" omits the person, their own read is still stored, and it is reciprocal; an account without the switch is unaffected; UI: header "last seen today at …", Privacy toggles in My chat profile save at once and exist only with the switch.

Result: ALL PASS.

## Chat 3.4 — encryption / retention / export decisions

Document: `docs/plans/chat-data-policy.md` (no feature). Found while writing it and fixed: `chat_scheduled.content` kept the text of a scheduled message after it was sent / cancelled (so Unsend did not really erase it); it is now emptied. `scripts/chat-scheduled.cjs` checks both cases (sent, cancelled).

## Chat 3.1 — screen sharing in calls

`scripts/chat-screen-share.cjs` (Chromium with fake camera, microphone and screen; sockets for the gate): the server drops `screen:true` from an account without the switch and lets it through from one with it, in one-to-one and group calls, while ordinary signals still pass; one-to-one **audio** call: Share screen only for the switch account, banner for sharer and viewer, the viewer gets a video track, Stop clears it, ending the call closes it for both; one-to-one **video** call: same, and the camera picture is still there after the share; **group** call: only the switch account has the button, the other participant gets a screen tile, a third person joining mid-share gets it, Stop removes it for everyone.

Result: ALL PASS (the audio/video and group parts were run in separate runs after fixes to the test's own button names; the gate and one-to-one parts in a full run). Bigger group calls: plan only, `docs/plans/chat-big-group-calls.md`.

## Chat 3.2d — translate a message

`scripts/chat-translate.cjs` (the dev server is started with `GEMINI_API_KEY=test-key GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4599` — `/tmp/claude-0/up-gemini.sh` — and the test runs a stand-in for the AI service, so it can read exactly what is sent): 403 without the switch and nothing reached the service; non-member, unsent, deleted-for-me and over-long refused; the request carries only that message's text between `<text>` tags with the instruction not to obey it — no names, no chat id, no other message; direction by script (Bangla -> English, otherwise Bangla) or explicit; a failing service gives an error; nothing stored; a flood gets 429; UI: Translate only in the menu of an account with the switch, the answer shows under the message and Hide removes it.

Result: ALL PASS. Not done from here: a call to the real Gemini.

## Chat 3.4b — Chat Data (retention, legal hold, export, activity log)

`scripts/chat-data.cjs`: an Admin and a User get 403 on all 10 routes (401 without sign-in); the default period is "for ever"; rules for the period (30-3650, a reason, the confirmed count — a stale count gets 409); a hold makes Unsend / Edit / group delete / disappearing messages fail with 409 while "delete for me" still works and the text stays; **erase now** removes only the 800-day-old test messages (and their file from disk) in the chat that is not on hold, leaves the old message in the held chat and every recent message, and is logged; export needs a reason, gives a CSV with a byte-order mark (or JSON for one person), leaves out unsent text and what retention erased, defuses a `=SUM(...)` cell, narrows by date, and every export is in the log; UI: the Chat Data page, the period with its preview and a confirmation, a hold lifted and placed, a CSV downloaded, the activity log.

Result: ALL PASS (after fixes to the test's own selectors; the server and UI code needed no change).

## Chat 3.1b — bigger group calls through a LiveKit media server

`scripts/chat-sfu-group-call.cjs`, two modes. `MODE=sfu` (the dev server started with `LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret GCALL_SFU_MAX=10` — `/tmp/claude-0/up-sfu.sh` — and a local `livekit-server --dev`): 10 people join one call (mesh stops at 8), the 11th is refused and can join after one leaves; the join answer carries the media-server address and a token for this call's room only (decoded and checked), no peer list, the API secret never in the answer; the screen-share permission is in the token only for the account with the switch; then three Chromium windows (fake camera/microphone/screen) in a group video call: each shows "3 in the call" with 3 live video pictures (own + two others, real frames), Share screen only for the switch account, the others get a screen tile that is not counted as a person, Stop removes it, a leaver drops from the count, Mute and Leave work, no page errors. `MODE=mesh` (server without `LIVEKIT_*`): the 9th person is refused, no `sfu` in the answer, the peer list is as before. The mesh group-call part of `chat-screen-share.cjs` was re-run after the client change.

Result: ALL PASS. Not done from here: a real (non-local) LiveKit server with TLS/UDP, a phone, load with 30-40 real people.

## Chat Round 2, item 1 — streamed uploads, photo compression, send limits

`scripts/chat-upload-limits.cjs` (REST + sockets, reads the server's memory from /proc): 3 uploads of 45 MB at once — server RSS grew **257 MB with the old buffered code and 29 MB with the streamed one**; the 45 MB file comes back byte for byte; refused cases leave the temp folder empty (declared 51 MB → 413, chunked past 50 MB → 413 while it arrives, not a member → 403 before the file is read, a video without the switch → 403, a connection cut half-way, the same client id twice → one message); a typed message of 4000 letters goes and 4001 is refused (REST, socket, edit); the 16th file in a minute and the 41st message in 10 s get 429 `RATE_LIMITED` with "wait N seconds", and sending works again after the wait. `scripts/chat-photo-compress.cjs` (Chromium, pictures made in the page): 11.6 MB JPEG → 1.7 MB at 2048x1536; 7 MB PNG → 1.7 MB `.jpg`; a small picture, a 400 KB GIF and a PDF stored byte for byte.

Not covered: resume of a cut upload; video thumbnail/compression; the limits are per server process (not tested with several workers); not tried on a real phone (camera photos there are the real case for compression).

## Chat Round 2, items B1 and B4 — unread line and @all

`scripts/chat-unread-divider.cjs` (API + Chromium): `unread-marker` reports where reading stopped and how many are waiting (own messages and system lines do not count; a stranger gets 403); with 5 unread the thread opens with the line "5 unread messages" between "old 3" and "new 1", on screen; opening marks it read and coming back shows no line; with 130 unread (more than a page) the line says 130, is on screen above "bulk 1" and the earlier messages were loaded above it; the ↓ button shows when far from the newest, goes to it and goes away. The first run of this test failed on three wrong expectations of mine (not on the code): the 3 "old" messages really were unread the first time, the other person has A's one reply waiting, and standing at the line with 130 below the ↓ button is rightly offered.

`scripts/chat-mention-all.cjs` + `scripts/chat-mention-all-who.ts` (run with `npx tsx … <roomId> <senderId>`): the switch is off for new accounts, an ordinary account cannot grant it (403), a Superadmin always may; only an account with it gets an accepted `@all` / `@everyone` (payload `{"all":1}`) — the same words from anyone else, `me@allbaba.com`, a one-to-one chat and a forwarded copy are plain text; 10 accepted pings an hour; the message box offers "@all — notify everyone" only to the switch account in a group of 3+ and only for `@`, `@a…`, `@e…`; accepted @all is highlighted for readers, a plain one is not; an accepted @all names every other member of the group — the muted one included — and an `@Name` still names one person. Not covered: the real push arriving on a phone (the notification list is tested, not Firebase).

## Chat Round 2, item B2 — select several messages

`scripts/chat-multiselect.cjs` (API + Chromium): the switch is off for a new account, an ordinary account cannot grant it (403), Module Access turns it on, a Superadmin always has it; `forward-many` is refused (403 `SELECT_NOT_ALLOWED`) without the switch; 3 messages → 2 chats arrive oldest first marked Forwarded; a poll is skipped and counted, only-poll = 400; 21 messages / 6 chats / no chat / no message = 400; a non-member of the source chat = 403; to a person → their direct chat is made; the one-message forward still works. UI: no "Select" for an account without the switch; with it, ticking rows (count 1→3→2), Star, Esc, Forward popup titled "Forward 2 messages" (both arrive in order), Delete for me (gone for A, still there for B), ticking stops at 20, no page errors. Regression: chat-rich-messages, chat-unread-divider, chat-mention-all all pass.

**Not verified:** a real phone (long-press + tap rows), very long selections on a slow connection (Copy/Star run one request per message).

## Chat Round 2, item B3 — photo albums

`scripts/chat-albums.cjs` (API + Chromium): switch off for a new account / 403 for an ordinary granter / Superadmin always; without the switch 5 photos stay 5 bubbles; with it 3 photos + caption = one album (3 tiles, caption under it), a photo from someone else and a photo 5 minutes later stay separate; right-click on tile 2 starred only that photo; tap opens the viewer; 6 photos = one album with 4 tiles and "+3" opening the viewer on 4 of 6; no page errors. Regression: chat-multiselect, chat-unread-divider, chat-photo-compress pass.

**Not verified:** a real phone; with reply-to-photo and edited captions; the unread line when it would fall in the middle of an album (it then sits after the album).

## Chat Round 2, item B5 — reaction push and Mentions only

`scripts/chat-notify-options.cjs` + `scripts/chat-notify-options.ts` (run by the .cjs): switch off for a new account / 403 for an ordinary granter / Superadmin always; `notify-mode`: "mentions" refused without the switch (403), "all" always allowed, bad value 400, non-member 403, one-to-one 400, room list carries `notify_mode`, per account; UI: no "Mentions only" row without the switch, with it the row toggles On/Off and saves, a revoked switch never traps; real react route still answers normally. Decision checks (tsx, real DB): no reaction push without the switch; push with it; same person again within 10 min = none; another person = push; own message / muted chat / Mentions-only chat / system note = none; message-push member list: Mentions-only excludes the member unless @mentioned, mute + Mentions-only lets only an @mention through.

**Not verified:** a real push reaching a real phone (Firebase is not configured here — the *decision* is tested, not the delivery); action buttons, per-chat notification grouping and tones were not built (they live in the Android app).

## Chat Round 2, item C1 — report a message to HR

`scripts/chat-reports.cjs` + `scripts/chat-reports-sweep.ts`: switch off for a new account / 403 for an ordinary granter / Superadmin always; report refused without the switch (403 REPORT_NOT_ALLOWED), not a member 403, bad category / own message / system note / deleted = 400, a repeat returns the same open report, the snapshot keeps the words after the sender deletes the message, 10 an hour then 429; queue: ordinary account and an admin without the module = 403, a reader (layer `read`) reads but cannot resolve (403), the detail has 5 messages before and 5 after (a deleted neighbour shows as deleted), a note is required, resolve / reopen work with `report_resolve`, the audit log has every list/open/change; UI: "Report to HR" only with the switch and never on your own message, the popup sends, HR sees the queue and the context in Admin Panel -> Chat Reports and resolves, a reader has no Resolve/Dismiss buttons, an admin without the module does not get the page; retention (tsx): handled 400 days ago erased, open kept, fresh kept.

**Not verified:** a phone; the daily sweep timer itself (the sweep function is tested, not the 24 h wait); the sidebar badge count.

## Chat Round 2, item C3 — invite-link expiry and join approval

`scripts/chat-join-controls.cjs` (API + Chromium): switch off for a new account / 403 for an ordinary granter / Superadmin always; without the switch an expiry or approval-on is 403 `JOIN_CONTROLS_NOT_ALLOWED` while "never" and approval-off work; a plain member cannot touch the link; with it: an expiry is stored, an expired link answers 404 on preview AND join for everyone, a reset gives a new link with no expiry; approval on -> joiner pending and not a member, asking twice = one request, only admins list/decide, approve admits, second decision 409, decline blocks 24 h (403 `JOIN_DECLINED`), turning approval off admits the waiting, a revoked switch never traps; UI: the invite popup shows the expiry/approval controls only with the switch, expiry and approval toggle work, the joiner sees "Ask to join" -> "Request sent", the admin sees Join requests and approves in the UI, a plain member sees nothing; no page errors.


**Not verified:** the push to admins (Firebase not configured here), real phones, and expiry across the Dhaka/UTC boundary (the DB's NOW() is used throughout).

## Chat Round 2, item C4 — department / project linked groups

`scripts/chat-linked-groups.cjs` (API + Chromium): switch off for a new account / 403 for an ordinary granter / Superadmin always; without the switch link and link-options are 403 `LINKED_GROUPS_NOT_ALLOWED` but unlinking works; plain member cannot link or sync; bad type 400, unknown department 404; linking adds the department's Chat people and keeps the hand-added member, a no-Chat person is not added; a person who moved department / went inactive is removed on sync, a person who left on purpose is not put back, a person who moves in is added; the profile shows the source name to everyone and the id only to admins; project link follows Project Access; unlinking keeps everyone and an unlinked group cannot be synced; UI: row offers linking, department picked by typing, Sync now reports, Unlink asks first. Not tested: the 10-minute timer itself (the function it calls is the one exercised).

## Chat Round 2, item C5 — AI summary of unread messages

`scripts/chat-summary.cjs` (API + Chromium, AI service = local stub via `up-gemini.sh`): switch off for a new account / 403 `SUMMARY_NOT_ALLOWED` / ordinary account cannot grant / Superadmin always; nothing reaches the AI service before the switch; a non-member is refused; disappearing and legal-hold chats are 409 `SUMMARY_EXCLUDED` and nothing is sent; what is sent = only the visible text messages after `afterId` (not older, not the reader's hidden, not unsent), as P1/P2 with no names/emails, names put back in the answer; fewer than 2 lines sends nothing; a failing service gives an error; 429 after 6 a minute; UI: the button appears under the unread line only with the switch, the answer shows with names, no page errors. Not tested: real Gemini quality (stub only), Bangla summaries.

## Chat Round 2, item A3 — waiting messages survive closing the app

`scripts/chat-outbox-persist.cjs` (Chromium, context offline): four things sent with no connection (text, a 200 KB file, a poll, a location) wait with a clock and the server has none; IndexedDB holds all four including the file's bytes; the page is closed, and the poll had meanwhile reached the server with the same clientId; the app is reopened on the HOME page (Chat not opened) with the connection back: text, location and file arrive once, the poll is not doubled, the file is byte-identical (sha256), IndexedDB is empty, no page errors; a text left in the old localStorage key is sent and the old copy removed; an item 10 days old is dropped and not sent. Regression: `chat-reliable-send.cjs` still passes. Not tested: the localStorage fallback (no IndexedDB), a real phone/WebView killed mid-upload, storage-full.

## Chat Round 2, item A5 — search speed and guard

Benchmark on a scratch database (1,000,000 messages, removed afterwards): FULLTEXT found no Bangla word at all, no mid-word match, and nothing under 3 letters; LIKE: 0.12-0.19 s over 40 chats, 0.005 s in one chat, 2.7 s worst case. `scripts/chat-search-guard.cjs normal`: Bangla word, Bangla part-word, a part of an English word and a 2-letter search all still find their messages (cross-chat and in one chat); a word that is not there finds nothing. `... slow` (server started with `CHAT_SEARCH_SECONDS=0.000001`): cross-chat and in-chat search answer 503 `SEARCH_TOO_SLOW`, reading a chat is unaffected, the list shows the "took too long" line instead of "nothing found", no page errors. Regression: `chat-global-search.cjs` passes. Not tested: the 5 s default firing on real data, a database other than MariaDB.

## Chat Round 2, item B6 (part) — transcribe voice messages

`scripts/chat-transcribe.cjs` (API + Chromium, AI service = local stub via `up-gemini.sh`): 403 `TRANSCRIBE_NOT_ALLOWED` without the switch / ordinary account cannot grant / Superadmin always; nothing reaches the AI service before the switch; non-member 404; text message 400; "deleted for me" and unsent 404; disappearing and legal-hold chats 409 `TRANSCRIBE_EXCLUDED` and nothing sent; over 4 MB 413; what is sent is that one audio file byte-identical with mime `audio/webm` and no names/emails/other messages; service down gives an error; 429 after 8 a minute; UI: Transcribe is in a voice message's menu only with the switch and never on text, the text shows under the voice note and Hide removes it. Not tested: real Gemini (stub only) — whether it accepts `audio/webm` from phones, and Bangla accuracy, are unverified. Threads and stickers/GIF are not built.

## Chat Round 2, item B7 — reply threads

`scripts/chat-threads.cjs` (API + Chromium): 403 `THREADS_NOT_ALLOWED` without the switch / ordinary account cannot grant / Superadmin always / no `reply_count` without it; with it: counts skip unsent and "deleted for me", a reply can have replies, thread = root + replies + replies-to-replies oldest first, empty thread for an unanswered message, non-member and unknown id 404; UI: "2 replies" only with the switch and only where there are replies, sheet shows root + 3 replies, a reply written in the sheet shows there and is an ordinary reply to the root in the chat, the count grows, no page errors. Not tested: real phone, very long threads (200 cap), photo/voice replies shown as labels only.

## Chat fix — Members search + @mention by id

`scripts/chat-mentions-who.ts` (no DB / server; `npx tsx`): `@Rahim` vs `@Rahim Uddin` (longest first), `@Rahimul` is not `@Rahim`, two members with one name are never guessed, a Bangla name, picked ids vs hand-typed together, a non-member id names nobody, `@all` unchanged, damaged payload. `scripts/chat-members-mentions.cjs` (API + Chromium, 64-member group): members carry Employee ID / designation / department; picked mentions stored as ids, non-members / the sender / a name no longer in the text dropped, a shared hand-typed name stores nothing; UI: `@Stor` finds by designation, two namesakes listed with their second line, picking the Accountant stores his id, a Bangla name can be searched, Members shows 50 then "Show more", search by designation / Employee ID / name, "No member matches", no page errors. Regression: `chat-mention-all` (+ `-who`), `chat-outbox-persist`. Not tested: real push to a mentioned person on a phone; an old app version sending no ids (covered only by the unit test of the fallback).

## Chat Round 2, item C2 (path 3) — Notices in Chat

`scripts/chat-notices.cjs` (API + Chromium): switch off for a new account / ordinary account cannot grant / Superadmin always; UI: bell only with the switch, unread count (2), popup lists only the 2 notices meant for this person (not one for someone else), "Needs your OK" on the one that asks acknowledgement, opening shows it in full and is recorded in `notice_reads`, Unread filter, "I have read this" recorded as acknowledged, badge gone once both read, no page errors; no chat room or message created for the notices. Not tested: a very long notice list, a phone, the notice's own push (unchanged, Notices module).

## Chat Round 2, item D — phone-sized smoke (not a real phone)

`scripts/chat-mobile-smoke.cjs` (Chromium, touch + mobile emulation, Pixel 7 412 px and iPhone 14 390 px): chat list / Notices popup / a group chat / the @ list / the thread sheet / Group Info all fit the screen with no sideways scrolling; tappable controls >= 32 px; a message sent from the touch composer; Members search; no page errors. Found and fixed: the "N replies" link was 34x17 px, now 54x34. **Not a real-phone test** — no real keyboard, camera, microphone, GPS, push, calls, WebView or Android notification. The list for that is `docs/plans/chat-real-phone-checklist.md`.

### Chat B5b — Android notification Reply / Mark read, one per chat, sound per chat (2026-12-06, not live)
`scripts/chat-native-notify.cjs` (API + Chromium) + `scripts/chat-native-notify.ts` (real database): `native:true` registration stores `native_chat=1`, an older app's registration 0 (and turns a token back to plain), only a real `true` counts, no sign-in 401; the split — new app + switch → data-only rich push, new app without the switch and older app → plain, sender's phone none; rich data all strings, text cut to 500; the exact requests ChatActionReceiver sends: Reply stored as a normal message, same client id twice = one message, read stored up to the replied message, Mark read 200, non-member 403 / signed out 401 / "only admins can send" 403; on the web the helpers do nothing and there is no "Notification sound" row, no page errors. Regression: `chat-notify-options.cjs` ALL PASS. Android: `./gradlew :app:compileDebugJavaWithJavac` BUILD SUCCESSFUL (Android SDK 36). **Not tested: anything on a real phone** (the notification, buttons, grouping, tone) — checklist rows 33–33h.
