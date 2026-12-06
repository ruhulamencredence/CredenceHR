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
