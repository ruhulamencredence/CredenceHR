# 6 December 2026 — Chat: day dividers, Groups chip, Communities

`scripts/chat-days-groups-communities.cjs` (dev server :3200, API + Chromium) — four fresh accounts:

1. switches: a new account has neither `Chat: Groups filter` nor `Chat: Communities`; an ordinary account cannot grant them (403); a Superadmin always has them; Module Access turns them on
2. API: `GET /api/chat/communities/:id/groups` lists only that community's groups (not a loose group), by name, member count and "needs approval" — no messages or member names; refused without the switch (403 `COMMUNITIES_NOT_ALLOWED`), for someone outside the community (403) and for a group id (404). Join: an open group adds the person and posts "joined from the community"; a group with "Approve new members" makes a pending request (not a member); a group outside the community 404; an outsider 403; without the switch 403
3. UI, computer: day dividers in order (date 12 days ago, weekday 3 days ago, Yesterday, Today); the day pill while scrolling, gone when scrolling stops; the Groups chip shows only groups / communities; the left bar and the Communities section (community with "2 groups", Requested on the approval group, a loose group not shown, a joined group opens); no page errors. Without the switches: no left bar, no Groups chip. Phone (375 px): Communities in the bottom bar, the section opens, no sideways scroll, no page errors

Result: 45 checks, ALL PASS. Also checked by hand on a phone with Calls on (four tabs: icons only, fits) and the day pill on a phone — screenshots in `shots/`.

Regression on the same build: chat-join-controls (41), chat-unread-divider (17), chat-summary (with the AI stub, `up-gemini.sh`), chat-notices (18), chat-mobile-smoke (34), chat-albums (16), chat-threads (23), chat-multiselect (31) — ALL PASS.

Not tested: a real phone (Android app) — the new tab and pill are web UI only, no native change.
