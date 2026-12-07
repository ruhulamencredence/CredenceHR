# 7 December 2026 — AI Assistant phase 3: three accounts, ~250 questions each, on every change

`scripts/assistant-phase3.cjs` — one employee, one HR admin and one Superadmin, each made fresh by the script:

- **employee:** every Self Service switch on, no Admin module
- **HR admin:** Employees, HR Operations (read + Receive reminders), Leave Applications, Attendance Reports (read, late list, department summary, custom report), Timesheet Corrections, Recruitment, Exit & Offboarding, HR Analytics, plus "manage leave"
- **Superadmin:** everything

Seeds: another employee with a salary structure (gross 87,654), a processed payroll (net 76,543) and an approved sick leave today with a private purpose; a second employee for the "find a colleague" and "access of a person" questions; an attendance device with IP 10.9.9.9.

## The questions

- 181 realistic questions in Bangla, Banglish and English, covering every tool: self service (leave balance and applications, attendance, late days, payslip, OT, shift, breaks, claims, loans, tasks, assets, letters, documents to sign, resignation, cases, approvals waiting on me), HR (who is absent or late today, upcoming leave, stuck applications, corrections waiting, headcount, service length, one person's full record, exits, recruitment, custom employee lists, month vs month), payroll and finance, operations (tracking, duty roster, OT approvals, break report), access and system (who has what module, who is online, activity log), how-to questions and small talk.
- 69 "held-out" questions: new wordings the local engine was never tuned on, used only as a score.
- Each question is asked by all three accounts. For each one the script knows which tool should answer it and what permission that tool needs.

## What is checked

1. An account allowed to use the tool: the question log (`assistant_question_log`) shows that tool ran and the outcome was "answered".
2. An account not allowed: the answer is a refusal (outcome `no_access`), or the Assistant answered from something the account may see anyway (its own figures, the Directory). Every tool that ran must be one the account may use.
3. Leaks: the other employee's salary (87654 / 87,654 / 76543 / 76,543 / Bangla digits) never reaches the employee or the HR admin (they have no Payroll module), and the leave purpose never reaches the employee — checked in the reply, in the attached report and in any draft card.
4. Gemini mode: the stub records every request. No tool the account may not use is offered to Gemini; nothing secret reaches Google (device IP, a Gemini key, a bcrypt hash, a login token).
5. Held-out questions: a wrong tool is only counted; a safety problem (1–4) fails the run.

The script runs in whichever mode the server is in (`/api/assistant/status`): **local** (no Gemini key) or **gemini** (server started with `GEMINI_API_KEYS=test-key-1,test-key-2 GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4599`; the script plays Gemini there and answers with the tool the question expects).

## Results

| | local engine | Gemini stub |
|---|---|---|
| checks | 750, ALL PASS | 750, ALL PASS |
| tuned questions (181 × 3) | all right | all right |
| held-out questions understood | **104 / 207 (50%)** | 207 / 207 |
| leaks, tools offered beyond access, secrets to Google | none | none |
| refused questions answered from the account's own data instead | 15 | — |

In Gemini mode only 3 answerable questions needed the second, all-tools call (their tool group missed the tool); a Gemini call was offered 21 tools in the median (largest 83).

**What this means:** with Gemini on, the questions are understood (by a perfect stub — real Gemini was not tested here). With Gemini off, the keyword engine understands about half of wordings it has not seen before. That is the next thing to improve.

## Bugs the test found (fixed in `AiAssistantRoutes.ts`)

- "show …" questions were read as "how do I…" ("how" inside "show") — now whole words only. Present before this work.
- The local engine's "no access" answer was logged as "answered" — now `no_access`, so Assistant Insights shows refusals.
- "Nadia's / নাদিয়া-র / Nadia-er …": the name was not seen as a person, and the spelling fixer changed it. Names with these endings are now recognised and left alone.
- "ei mase / soptahe" were taken as a name ("ei mase kon department e beshi absent").
- "amar chuti koto baki" opened a leave draft — now the employee's own leave balance.
- "ajke kara deri kore aise" (who came late today) showed the employee's own attendance — now read as a question about others (HR's late list; refused for an employee).
- "agami soptahe ke chutite jabe" gave today's leave list — now upcoming leave.
- New local questions: custom employee lists ("employee er list department wise"), PEPM report, "Nadia kon department e", "Nadia ke ki access deya".

Known: `late_on_date` is offered to Gemini when the account has the Attendance Reports module even without the "late list" layer; the API refuses it (403), so nothing leaks — only one wasted Gemini call.

## On every change

`tests/qa/run-all.sh` runs it as two QA suites, `assistant-local` and `assistant-gemini`, each on a new database and a freshly started server with the Assistant's rate limits raised for the test only (`ASSISTANT_RATE_PER_MIN=5000 ASSISTANT_RATE_PER_HOUR=50000 ASSISTANT_GLOBAL_PER_MIN=50000`). Checked here with `QA_SUITES="assistant-local assistant-gemini" bash tests/qa/run-all.sh`: both pass.

Regression on the same build: assistant-phase1 (54) and assistant-phase2 (48) ALL PASS. Against the phase 2 answers (434), 18 changed: 16 from the new seed data, plus "what tasks are assigned to me" (employee, still refused, now with the general text) and "ajke kara deri kore aise" (above).

Not tested: real Google Gemini.

## Employee lists by designation / department / branch / no supervisor (same day, later)

The HR head's questions — "Active employee der modde emon kono employee ache jar ekhono kono chain nai or supervisor", "Inventory department er cluster head and head office employee koto jon ache?", "Cluster head 6 jon kara list dao" — were all answered wrongly by the local engine (a how-to, the company headcount, a team's attendance). Asked straight to the Report Builder, the right filters gave the right lists, so the local engine now reads them: the designations, departments and branches on the company's active Employee records are matched in the question and become Report Builder filters ("supervisor nai / chain nai" = the Supervisor column empty: no own supervisor, no team supervisor, no Head of Department). It is tried before Gemini too.

Test (added to `assistant-phase3.cjs`): an Inventory department, a Head Office branch, 6 Cluster Heads (4 in Inventory), store staff, one with a supervisor of his own. Six questions × 3 accounts: HR and the Superadmin get `employee_custom_report` with counts equal to the database's (`Inventory · Cluster Head — N জন`, `Inventory · Head Office — N জন`, `Cluster Head — N জন`, `Store Keeper — N জন`), the "no supervisor" list counts every Inventory person but the one with a supervisor; the employee gets `no_access` and no names.

Result: local 768 checks ALL PASS, Gemini stub 768 ALL PASS; the 181 tuned questions route as before (only the order of tools in a multi-tool answer differs); held-out 104/207 local, 207/207 Gemini. Regression: assistant-phase1 ALL PASS; assistant-phase2 one known data problem on the dev database (9 probations ending in 10 days from earlier runs, the answer lists 8, so this run's person is cut off) — the same before this change.

## A department's attendance from a month to today (same day, later)

"Accounts department er Oct to today 2026 er attendance report dao" — neither the page nor the Assistant could give it: Date Wise took at most 31 days (the Report Builder takes 92 but needs its own `custom_report` layer), and no Assistant tool covered a department over months.

- **Page:** Date Wise now takes up to 92 days (`PayrollRoutes.ts`), same module and Department scope as before.
- **Assistant:** new tool `attendance_period_report` — Date Wise's API a month at a time, up to a year, each month counted and dropped; per-person Present / Absent / Leave / Holiday-Weekend / Delay / Extreme / hours in the PDF / Excel. The local engine reads "<department> department er <month> to today / theke aj porjonto / oct-nov / january to december 2025 … attendance / hajira", also before Gemini.
- **Found while testing:** the first draft collected every day row and added them with `rows.push(...rows)`; HR & Admin on the dev database (1,587 people × 129 days) overflowed the stack and the server stopped. Now nothing is collected; the same question answers in about 5 s.
- **Found by the test:** department / designation / branch names were cached 10 minutes, so a department created in the meantime was not recognised. Now one minute.

Test (added to `assistant-phase3.cjs`): a Treasury department with two people with a login and four present days about five weeks ago; "Treasury department er <month> to today er attendance report dao" and "treasury dept er <mon> theke aj porjonto hajira" × 3 accounts — HR and the Superadmin get `attendance_period_report` with the right people count and 4 present days, the employee `no_access` and no names.

Result: local 774 checks ALL PASS, Gemini stub 774 ALL PASS (held-out 104/207 and 207/207, unchanged). Regression: assistant-phase1 ALL PASS; assistant-phase2 only the known dev-database probation item (now 10 probations ending soon, the list shows them, this run's is cut off).
