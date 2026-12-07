# 6 December 2026 — Chat: day dividers, Groups chip, Communities

`scripts/chat-days-groups-communities.cjs` (dev server :3200, API + Chromium) — four fresh accounts:

1. switches: a new account has neither `Chat: Groups filter` nor `Chat: Communities`; an ordinary account cannot grant them (403); a Superadmin always has them; Module Access turns them on
2. API: `GET /api/chat/communities/:id/groups` lists only that community's groups (not a loose group), by name, member count and "needs approval" — no messages or member names; refused without the switch (403 `COMMUNITIES_NOT_ALLOWED`), for someone outside the community (403) and for a group id (404). Join: an open group adds the person and posts "joined from the community"; a group with "Approve new members" makes a pending request (not a member); a group outside the community 404; an outsider 403; without the switch 403
3. UI, computer: day dividers in order (date 12 days ago, weekday 3 days ago, Yesterday, Today); the day pill while scrolling, gone when scrolling stops; the Groups chip shows only groups / communities; the left bar and the Communities section (community with "2 groups", Requested on the approval group, a loose group not shown, a joined group opens); no page errors. Without the switches: no left bar, no Groups chip. Phone (375 px): Communities in the bottom bar, the section opens, no sideways scroll, no page errors

Result: 45 checks, ALL PASS. Also checked by hand on a phone with Calls on (four tabs: icons only, fits) and the day pill on a phone — screenshots in `shots/`.

Regression on the same build: chat-join-controls (41), chat-unread-divider (17), chat-summary (with the AI stub, `up-gemini.sh`), chat-notices (18), chat-mobile-smoke (34), chat-albums (16), chat-threads (23), chat-multiselect (31) — ALL PASS.

Not tested: a real phone (Android app) — the new tab and pill are web UI only, no native change.

## Chat header ⋮ menu + Communities covering the list (same day, later)

`scripts/chat-header-menu.cjs` (dev server :3200, Chromium) — two fresh accounts:

1. direct chat: the ⋮ in the header lists, in order, Contact info, Search, Select messages, Mute notifications, Disappearing messages, Chat wallpaper, Add to Favorites, Add to list, Close chat, Clear chat, Delete chat — no Archive / Pin / Mark unread. Each works: info panel, search box, select bar, Mute 8 hours saved (479 min left) then Unmute clears it, Favorites saved (menu then says Remove), Disappearing messages / Chat wallpaper open the info panel with that row in view, Close chat closes it
2. group: Group info first, Exit group instead of Delete chat; the row's ⌄ menu unchanged (Archive, Pin, Mark as unread …, no Contact info / Close chat)
3. Communities section over the chat list: solid (alpha 1) and on top of the list in Default, Light glass and Dark glass — before the fix Light glass let the list show through (the user's screenshot)
4. phone (375 px): the ⋮ is there, its menu stays on screen, no sideways scroll, no page errors

Result: 27 checks, ALL PASS. Regression on the same build: chat-days-groups-communities (45), chat-multiselect, chat-unread-divider, chat-mobile-smoke — ALL PASS.

## Chat list column + Contact / Group info made lighter (same day, later)

`scripts/chat-list-and-info-layout.cjs` (dev server :3200, Chromium) — three fresh accounts, a chat with 8 photos, 4 lists:

1. list header: Starred messages / My chat profile are no longer loose icons; the ⋮ has Starred messages, My chat profile, Join with a link, and Starred opens from it
2. filters: Head Office / Project folded away at first; one Filters button opens Head Office / Project + Department; with All Head Office on and folded: "Showing: All Head Office  Clear", the button says "1 on", Clear takes it off. Chips one row (26 px) scrolling sideways with 4 lists; the first chat starts 162 px from the top (was ~320)
3. contact info: × on a computer; order Search → About → Media → Mute → Starred → Clear chat → Delete chat; Clear / Delete inside the scroll at its end; 6 photos then See all 8; Search closes the info and opens the search box; Delete chat hides the chat for me and closes it
4. group info: Search and (admin) Add under the photo; Clear chat, Leave Group, Delete Group for everyone at the end
5. phone (375 px): ← on the info, no sideways scroll, no page errors

Result: 25 checks, ALL PASS. `chat-privacy` (2 Dec) now opens the ⋮ before "My chat profile". Regression on this build: chat-header-menu, chat-privacy, chat-days-groups-communities, chat-multiselect, chat-mobile-smoke, chat-notices, chat-approvals, chat-join-controls — ALL PASS; chat-unread-divider failed once ("it takes you to the newest message") then passed 3 of 3.

## AI Assistant phase 1: question log, 👍/👎, Assistant Insights, fewer Gemini calls, new reports (same day, later)

`scripts/assistant-phase1.cjs` (dev server :3200 started with `GEMINI_API_KEYS=test-key-1,test-key-2` and `GOOGLE_GEMINI_BASE_URL` pointing at a local Gemini stub on :4599 the script runs, so it sees every request):

1. log: a Gemini answer returns `log_id`; the row has engine, tools, outcome, Gemini calls; the answer text is not stored; 👍/👎 on one's own row, someone else's 404, a bad value 400, the note only with 👎
2. Insights: 403 without `assistant_insights`, then allowed; totals, unanswered with the asker's name, 👎 with the note, keys by number only (no part of a key in the response)
3. quota: a 429 on Key 1 moves to Key 2; with both resting the local engine answers and Insights shows why (`quota`, `keys_resting`)
4. reports / cost: a leave question sends 20 tools, not 69 (18.8 KB vs 39.7 KB); a question of no known topic sends all; a small set that fits nothing is asked once more with all tools (`widened`); the same question within 5 min comes from the cache with no Gemini call; greetings and trained questions answer locally (`local_first`); `employee_custom_report` gives the same count as the Report Builder with the same config, salary columns hidden without Payroll, the export only with `can_export_assistant_reports`; `employee_360` (several matches -> asks which; one -> full profile; an employee without HR Operations -> no access); `compare_periods` (attendance, leave, claims, new employees)
5. local engine: "<name> er sob tottho dao" -> 360, "gotomaser sathe ei maser hajira tulona" -> comparison, "… notun join tulona" -> year vs year; an employee asking "everything about <name>" gets the Directory entry, not the HR profile
6. UI: the Insights page (keys, unanswered, 👎 tab), an employee sees no Assistant Insights anywhere, 👎 + note from the chat is saved and thanked

Result: 54 checks, ALL PASS (run on a freshly started server: the quota part leaves the keys resting in memory, so a second run straight after fails until restart). Screenshots `shots/assistant-insights.png`, `shots/assistant-feedback.png`.

Regression of the local engine, old code (HEAD before this change) vs new, 217 questions × 2 accounts (Superadmin, plain employee): 20 of 434 answers changed, all on purpose — the profile / comparison questions that used to get "didn't understand" or a greeting ("everything about rahim" matched "hi") now get the profile / comparison (or the Directory entry, or "no access", for an employee). Nothing else changed.

Not tested: a real Gemini call (stub only) — how well the real model picks the new tools needs a check on live after deploy.

## AI Assistant phase 2: new questions for employees, HR / Admin and the Superadmin (7 December)

`scripts/assistant-phase2.cjs` (dev server :3200 with the Gemini stub, `up-gemini2.sh`, rate limits raised; run on a freshly started server — see the script header). The stub calls whichever tool the question names, so the test sees which tools each account is offered:

1. self service — with the switches off Gemini is not offered `my_payslip`, `my_overtime`, `my_shift`, `my_documents_to_sign`, `my_breaks`; on: the latest processed payslip (৳40,500 net; an unpaid month is not sent), tomorrow's shift from the roster, today's break with one running, My OT, nothing to sign; asking for someone else's payslip still gives the asker's own
2. admin — without the module none of `timesheet_corrections_pending`, `hr_reminders`, `disbursement_queue`, `device_status`, `user_feedback_overview`, `access_review` is offered; with them: the waiting correction, probation ending in 10 days, the disbursement queue, the device online (its IP not sent to Gemini), the feedback comment
3. access — who has `hr_operations` (with its layer), one account's access, the summary; the Superadmin's account never reaches an Admin; `online_users` / `system_status` not offered to an Admin with Users, and refused in words too
4. superadmin — online now (no IP or login in the call), system status (Key 1 / Key 2, no part of a key in the call, the devices)
5. local engine with every key used up — "kal amar kon shift" (tomorrow), "amar ei maser payslip", "ajke amar break koto baki", "kar probation shesh hocche", "kar kache hr operations er access ache", "ekhon ke ke online" (refused for an Admin, answered for the Superadmin); a switch that is off is named ("**My Payslip** … চালু নেই"); "…shift" is no longer read as a greeting

Result: 48 checks, ALL PASS. Phase 1 (`assistant-phase1.cjs`) on the same build: 54, ALL PASS. Local-engine regression (the 217 questions × 2 accounts) against phase 1: 10 of 434 answers changed — 9 are the new "payslip kothay" help text (My Payslip page), 1 is a count that grew because the phase 1 test added employees. No other question moved to a new tool.

Bugs found and fixed on the way: a trained question's date words ("kal", "aj") were missed at the start of a sentence (the learned path read the raw text, the keyword path the padded one); "hi" inside "shift" / "this" answered with a greeting; "hr operations er access" took "operations" for a person's name.

Not tested: a real Gemini call (stub only); OT with real overtime rows and a document actually waiting for signature (the empty answers were checked).
