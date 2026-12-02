# 2 December 2026 — Chat: sending that does not lose a message

`scripts/chat-reliable-send.cjs` (dev server :3200) — two fresh accounts, real browser:

1. offline send: bubble with a clock at once, box cleared, server has nothing yet; back online it goes once, one bubble, the phone-made id is stored
2. same id twice over REST: one row, second answer flagged `duplicate`; no id = old behaviour
3. server says no (admins-only group API 403; a refused send in a chat): "Not sent — Not a member of this room." with Delete, no Retry
4. socket dropped (`engine.close()`), a message arrives meanwhile, it shows up by itself after reconnect
5. a file with a caption (attach preview) goes through the outbox: stored once with an id, one bubble, no clock left

Result: ALL PASS. Screenshots in `shots/`.
