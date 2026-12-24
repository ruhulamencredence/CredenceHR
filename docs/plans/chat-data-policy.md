# Chat — encryption, retention and export: decisions

Status: **written 2026-12-02 (plan item 3.4); the tools for it were then BUILT the same day (Admin Panel -> Chat Data, Superadmin only) with safe defaults — see "What is built" at the end.** The decisions themselves (period, who approves, whether to allow self-export) are still management's; nothing is switched on until a Superadmin does it. Part 1 describes what the code does
today (checked against the code). Parts 2–4 are **proposals that need a decision
from management / HR / legal** — nothing in them has been built or switched on, and
nothing here is legal advice (Bangladesh data-protection and employment rules
should be confirmed with counsel before anything is adopted).

সারকথা (বাংলায়): Chat-এ end-to-end encryption **দেওয়া হচ্ছে না** (কারণ নিচে); মেসেজ
এখন **কখনো নিজে মোছে না** (শুধু নির্দিষ্ট কয়েকটা ক্ষেত্র ছাড়া); কোনো export বা
"legal hold" ব্যবস্থা **নেই**। কতদিন রাখা হবে, কে কখন পড়তে পারবে, কর্মী ছাড়লে কী হবে —
এগুলো প্রতিষ্ঠানের সিদ্ধান্ত; নিচে প্রস্তাবিত ডিফল্ট দেওয়া আছে।

---

## 1. What happens today

| Data | Where | How long | Who can read it |
|---|---|---|---|
| Text, poll, location, contact messages | MariaDB `chat_messages` (+ `payload`, poll tables) | **Kept until deleted** — there is no age-based purge | Members of that chat only (every API checks membership). No admin screen reads other people's chats. A person with direct database access could. |
| Photos, voice, video, documents | Files in `CHAT_ATTACHMENT_DIR` (random names; the DB keeps the path) | Same as the message; removed when the message is unsent / expires / its group is deleted | Members of that chat, through the download API only (the folder is not web-served) |
| **Unsend** ("delete for everyone", 48 h) | row stays, text and file are wiped | text gone for good | everyone sees "This message was deleted" |
| **Edit** (15 min) | text is **overwritten**; only `edited_at` is kept — the old text is **not** kept | old text gone for good | — |
| **Delete for me** / Clear chat / Delete chat | hides rows for that person only (`chat_message_hidden`) | the rows **remain** for everyone else and in the database | — |
| **Disappearing messages** (switch `can_use_disappearing`, off by default) | message and file are erased after 24 h / 7 d / 90 d by a background job | erased for good, no record | — |
| Group deleted by an admin | messages, pins, members and files are erased | erased for good | — |
| Read / delivered state | `chat_room_reads` | kept; with the privacy switch a person can stop it being *shown*, never stored less | the other members, subject to their privacy choice |
| Last seen | `users.chat_last_seen` (updated when the last connection closes) | latest value only | only per the last-seen rules (both accounts have the switch, neither hides it, share a chat) |
| Link-preview cache | `chat_link_previews` (public page title / text / small picture) | 7 days (1 day for a miss) | any account with the link-preview switch |
| Scheduled messages | `chat_scheduled` | the waiting copy of the text is **emptied once sent or cancelled** (fixed in this change — before, it stayed behind even after the message was unsent); the row (who, when, status) stays | the sender |
| Push notifications | Firebase Cloud Messaging / web push carry the chat name and a short text preview | not kept by us; handled by Google / the browser vendor | the person's phone |
| Backups | whatever the server backup takes (DB + the chat folder, see `docs/architecture/02`) | per the backup schedule — **messages deleted here stay in older backups** | whoever can restore a backup |
| An employee leaves | Block login keeps everything; **deleting** a login that has chat messages is refused (`UserRecordsGuard`: "records that must be kept"); Merge accounts moves records | messages stay | as above |

In transit everything is HTTPS (TLS at the reverse proxy, `deploy/nginx.conf.example`).
At rest the app adds no encryption of its own; disk / database encryption is an
infrastructure choice.

---

## 2. Decision A — end-to-end encryption: **No** (recommended, and what the code does)

End-to-end encryption means the server cannot read messages. We recommend **not**
adopting it for CredenceHR Chat:

- **This is a company system, not a private messenger.** HR notices, approvals,
  grievance and disciplinary follow-ups, and audit questions all need the company
  to be able to produce a record. E2E would make a lawful request or an internal
  investigation impossible to serve.
- It would break what we just built: **search across chats, link cards, the poll /
  approval / contact cards built by the server, scheduled messages, push previews,
  and "Seen by"** all need the server to read or act on the content.
- **Lost keys = lost history.** A new phone or a reset password would lose the
  conversation unless keys are escrowed — which defeats the point.
- Multi-device (phone + computer + the Capacitor app) needs a key-sync design we do
  not have; group chats of hundreds (communities) are costly with E2E.

What we do instead (already in place): HTTPS everywhere; every API checks membership;
files are served only to members; the "who may do what" switches (video, poll,
location, contact, approvals, schedule, privacy, disappearing) are off by default;
the SSRF guard on link previews; no admin read-screen.
Optional hardening (infrastructure, no code): encrypt the database volume and the
chat folder at rest, and encrypt backups.

**To decide:** confirm "No E2E". If management later wants a *private* channel
(e.g. for HR cases), do it as a separate feature with its own key policy — not by
changing Chat.

---

## 3. Decision B — retention (how long messages are kept)

Today: **forever**, unless the people involved use Unsend / Disappearing / group
delete. That is simple and safe for evidence, but it grows without end and keeps
personal chatter indefinitely.

Options:

1. **Keep everything (today).** Add nothing. Risk: privacy complaints, unbounded
   storage, and old chats surfacing in disputes.
2. **Fixed period, then erase** (recommended: decide a period, commonly 2–7 years for
   employment-related records — to be confirmed by counsel). A nightly job erases
   messages and files older than the period, *except* chats under a legal hold
   (Decision C). Backups must follow the same period or the erasure is not real.
3. **Per-chat-type periods** — e.g. groups tied to HR processes kept longer than
   casual one-to-one chats. More precise, more to administer.

Related choices to settle together:

| Question | Recommendation |
|---|---|
| Should **edited** text be kept (an audit copy of the previous version)? | Not by default (privacy). If management wants accountability for HR/finance groups only, keep prior versions *only* in chats flagged as "record" chats. |
| Should **unsent** text be kept for the company? | Not by default. A "record" chat flag could keep it hidden from users but available to a documented process. |
| **Disappearing messages** | Keep the switch off for everyone; give it only where a person has a reason, and say plainly it defeats the record. |
| **Employee exit** | Keep the messages as they are (they belong to the company record); do not delete the login (already blocked by `UserRecordsGuard`); apply the same retention period afterwards. |
| **Backups** | Align the backup retention with the chat retention; document it. |

**To decide:** option 1, 2 or 3, the period, and who owns the answer (HR + legal).

---

## 4. Decision C — export and legal hold (nothing exists today)

There is no export of a chat, for a person or for the company, and no way to freeze
a chat so that a retention job (once there is one) skips it.

Proposed, smallest first:

1. **A written procedure, no code.** Who may ask (e.g. HR head + legal, in writing),
   who may run it (named people with database access), what is produced (a read-only
   export of one chat or one person's messages for a date range), where it is kept,
   and that every use is logged in a register. This costs nothing and is enough if
   requests are rare.
2. **Superadmin "Chat export" with approval and a log** (build only if requests are
   regular): a permission-gated screen (its own explicit-only layer) that produces a
   file for a chat + date range, requires a reason, needs a second approver, and
   writes an entry to an audit table (who, what, when, why). It would never be
   available as a quiet browse-everything screen.
3. **Employee self-export of their own chats** ("Export chat" like WhatsApp): a
   text/ZIP copy of what *that person* can already see. Low risk, but it makes it
   easy to take company information out — decide whether to allow it at all.
4. **Legal hold flag** on a chat (Superadmin only, logged): a retention job and
   "delete for everyone" (Unsend, group delete, disappearing) would respect it.
   Needed *before* Decision B option 2 is switched on.

**To decide:** which of 1–4, and who is the approver.

---

## 5. Open questions for management (the checklist)

- [ ] E2E: confirm **No** (Decision A).
- [ ] Retention: option 1 / 2 / 3, and the period (Decision B). Counsel to confirm.
- [ ] Do edited / unsent messages need an audit copy, and for which chats?
- [ ] Disappearing messages: allow for anyone? (today: nobody until the switch is given)
- [ ] Export / legal hold: which of C1–C4; who approves; where the register lives.
- [ ] Backups: how long are they kept, and do they follow the retention period?
- [ ] Disk / database / backup encryption at rest: done by IT? (not part of the app)
- [ ] Tell staff: a short notice that company Chat is a company system, who can
      access it and when, and how long it is kept.

## 6. What was fixed while writing this

A scheduled message kept a copy of its text in `chat_scheduled` forever — so even
after Unsend wiped the message, the text was still in the database. The waiting copy
is now emptied as soon as the message is sent or the schedule is cancelled
(`ChatRoutes.ts`; checked in `docs/test-logs/2026-12-02/scripts/chat-scheduled.cjs`).

## 7. If approved — rough sizes

| Item | Size |
|---|---|
| Written procedure + register (C1) | a document, no code |
| Nightly retention job + "record chat" and hold flags (B2 + C4) | about 2 days, plus a test and the Module Access layer |
| Superadmin export with approval + audit log (C2) | about 3–4 days |
| Employee self-export (C3) | about 1 day |
| Audit copy of edits for flagged chats (B) | about 1 day |


## 8. What is built (2026-12-02)

Admin Panel -> **Chat Data** (Superadmin only; `ChatDataPanel.tsx`, `ChatDataRoutes.ts`; tables
`chat_policy`, `chat_legal_holds`, `chat_audit`). Test: `docs/test-logs/2026-12-02/scripts/chat-data.cjs`.

| Option in this document | State |
|---|---|
| Copies of deleted messages | **Built (24 Dec 2026), on, 1 year.** Unsend, Edit, Disappearing and Group delete leave a copy in `chat_deleted_archive`; read only under Chat Data -> Deleted messages (Superadmin, one chat or person, written reason, logged). The "erased for good" rows above now mean: gone for the chat, and gone from the server when the copy's period ends |
| B (retention period) | **Built, off by default.** Choose a period (30–3650 days); the page shows how many messages it would erase and the number must be confirmed; daily job (every 6 h) + "Erase now"; holds are never touched; logged. |
| C4 (legal hold flag) | **Built.** Place / lift with a reason; a held chat refuses Unsend, Edit for everyone, group delete, disappearing messages, retention; "Delete for me" still works. |
| C2 (Superadmin export with a log) | **Built, one person.** Reason required, CSV / JSON of one chat or one person for a date range, formulas defused, logged. **The second approver is NOT built** — keep it as a written procedure until it is wanted. |
| C3 (employee self-export) | Not built (decide first whether to allow it at all). |
| "Record chat" audit copy of edits / unsent text | Not built. |
| C1 (written procedure) | Still needed — a document and a register, outside the code. |

Everything above still needs **your decision** before it is used: the period, who may place a hold or export,
and whether a second approver is required.
