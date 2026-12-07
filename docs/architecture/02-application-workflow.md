# CredenceHR — পুরো Application Workflow

> ভিত্তি: কোড পড়ে ও চালিয়ে (২৫ অক্টোবর ২০২৬, branch `claude/nice-fermi-0tale9`)। প্রতিটি ধাপে ফাইলের নাম দেওয়া আছে, যাতে যাচাই করা যায়।
> ডায়াগ্রামগুলো Mermaid-এ লেখা। GitHub/VS Code-এ নিজে আঁকা হয়; ইন্টারনেট ছাড়া দেখতে `docs/architecture/index.html` খুলুন।

---

## ১. সিস্টেমের বড় ছবি (Architecture)

```mermaid
flowchart TB
  subgraph Clients["ব্যবহারকারীর ডিভাইস"]
    W["ওয়েব ব্রাউজার<br/>(React অ্যাপ)"]
    A["মোবাইল অ্যাপ<br/>(Capacitor: Android / iOS)"]
  end
  subgraph Edge["সার্ভারের সামনে"]
    N["Nginx<br/>HTTPS, বড় আপলোড ৩০MB"]
  end
  subgraph App["Node.js সার্ভার (Express + TypeScript), PM2 cluster"]
    MW["Middleware: CORS ও নিরাপত্তা header,<br/>JWT যাচাই, সেশন/ডিভাইস/ব্লক যাচাই,<br/>কোম্পানি context"]
    R["প্রায় ৭০টি Route ফাইল (৭০০+ API)<br/>Admin Panel + Self Service"]
    S["Socket.IO (Chat, কল)"]
    J["Background jobs<br/>(রিমাইন্ডার, ZK sync, mail, ছুটির বছর)"]
  end
  DB[("MySQL / MariaDB<br/>সব টেবিল<br/>ফাইলসহ")]
  RD[("Redis<br/>(একাধিক PM2 worker হলে<br/>Chat সিঙ্ক)")]
  subgraph Ext["বাইরের সেবা (ঐচ্ছিক, .env দিয়ে চালু)"]
    SM["SMTP / IMAP<br/>(মেইল)"]
    FCM["Firebase / Web Push<br/>(পুশ নোটিফিকেশন)"]
    GM["Google Gemini<br/>(AI Assistant)"]
    ZK["ZKTeco ডিভাইস<br/>(অফিস উপস্থিতি)"]
    ERP["360 ERP (SSO)"]
  end
  W --> N
  A --> N
  N --> MW --> R
  W -. websocket .-> S
  R --> DB
  S --> RD
  J --> DB
  R --> SM
  R --> FCM
  R --> GM
  J --> ZK
  R --> ERP
```

**মূল কথা:** একটাই সার্ভার প্রসেস ওয়েব পেজ, API আর Chat দেয়। ডাটা একটাই ডাটাবেসে (ফাইলসহ)। Background job শুধু এক worker-এ চলে (`jobRunner.ts`), যাতে রিমাইন্ডার দুবার না যায়।

---

## ২. একটি রিকোয়েস্টের জীবন (Request Lifecycle)

```mermaid
sequenceDiagram
  autonumber
  participant B as ব্রাউজার/অ্যাপ
  participant S as server.ts (Express)
  participant Q as queryDB + companyScope
  participant D as ডাটাবেস
  B->>S: GET/POST /api/... + Authorization: Bearer JWT + X-Company-Id
  S->>S: CORS + security header, JSON পার্স (ভুল হলে 400 JSON)
  S->>S: authenticateToken: JWT সই ঠিক? সেশন শেষ হয়নি? ডিভাইস বৈধ? অ্যাকাউন্ট ব্লক/মুছে ফেলা নয়?
  S->>S: কোন কোম্পানিতে কাজ হচ্ছে, তার অধিকার আছে কি?
  S->>S: requireAdmin → requireModule(মডিউল) → requireModuleLayer(মডিউল, ধাপ)
  S->>S: Route handler: ইনপুট যাচাই (ভুল হলে 400 error)
  S->>Q: queryDB(sql, [params])
  Q->>Q: কোম্পানির ফিল্টার SQL-এ বসানো (companyScope)
  Q->>D: prepared statement (?)
  D-->>Q: সারি
  Q-->>S: সারি
  S-->>B: JSON (ভুল হলে error, ডাটাবেসের বার্তা লুকানো)
```

ফাইল: `server.ts` (`authenticateToken`, `requireAdmin`, `requireModule`, `requireModuleLayer`), `SessionSecurity.ts`, `DeviceRoutes.ts`, `AccountBlock.ts`, `companyContext.ts`, `companyScope.ts`, `ApiErrors.ts`, `WebSecurity.ts`।

---

## ৩. লগইন workflow

Login ID: কর্মীর **Employee ID** (যেমন `CPL-0201`, ছোট/বড় হাতের অক্ষর একই ধরা হয়); ইমেইল দিয়েও চলে। Employee ID-ই `users.username`, তাই দুজনের এক হতে পারে না; Employee ID বদলালে Login ID-ও বদলায় (`EmployeeLoginId.ts`)। Employee record ছাড়া অ্যাকাউন্ট (Superadmin, Project login) আগের Login ID-তেই চলে। সার্ভার চালু হলে যেসব কর্মীর login-এ username নেই, তারা নিজের Employee ID পায়। Admin Panel → Users → কারও Account → **Change Login ID** খুললে তাঁর বর্তমান email ও username দেখায়; নতুন email, নতুন username বা দুটোই দেওয়া যায় — যা বদলানো হয়েছে শুধু সেটাই save হয়। হাতে দেওয়া username পরে Employee record save করলেও থাকে।

```mermaid
flowchart TD
  S([ব্যবহারকারী লগইন ID + পাসওয়ার্ড দেয়]) --> W{"ওয়ার্কস্পেস (কোম্পানি-গ্রুপ) ঠিক?"}
  W -- না --> X1["প্রত্যাখ্যান"]
  W -- হ্যাঁ --> TD{"চেনা ডিভাইস?<br/>(সই করা trusted device token)"}
  TD -- হ্যাঁ --> LD{"এই ডিভাইসে ১৫ মিনিটে<br/>১০ বার ভুল?"}
  LD -- হ্যাঁ --> X2
  LD -- না --> P
  TD -- না --> L{"LoginGuard: ৫ বার ভুল?<br/>বা এক IP থেকে ৩০ বার?"}
  L -- হ্যাঁ --> X2["429: ১৫ মিনিট অপেক্ষা<br/>সঠিক পাসওয়ার্ডও তখন চলে না"]
  L -- না --> P{"পাসওয়ার্ড ঠিক? bcrypt"}
  P -- না --> X3["400: একই বার্তা<br/>ভুল ID বা ভুল পাসওয়ার্ড দুটোতেই<br/>+ login_attempts-এ লেখা"]
  P -- হ্যাঁ --> B{"অ্যাকাউন্ট ব্লক?"}
  B -- হ্যাঁ --> X4["403: ব্লক, HR-কে জানান"]
  B -- না --> O{"onboarding লগইন?<br/>মেয়াদ শেষ?"}
  O -- মেয়াদ শেষ --> X5["প্রত্যাখ্যান"]
  O -- ঠিক --> A{"মোবাইল অ্যাপ?"}
  A -- হ্যাঁ --> DV{"একটি ফোন নিয়ম:<br/>নতুন ফোন?"}
  DV -- হ্যাঁ --> X6["Superadmin-এর অনুমতির অপেক্ষা"]
  DV -- না --> LOC["অ্যাপ থেকে লোকেশন নেওয়া"]
  A -- "না (ওয়েব)" --> T
  LOC --> T["JWT তৈরি: ১২ ঘণ্টা ওয়েব / ৭ দিন অ্যাপ<br/>+ user_sessions-এ হ্যাশ করে সেশন"]
  T --> M{"পাসওয়ার্ড বদলাতে হবে?<br/>must_change_password"}
  M -- হ্যাঁ --> C["পাসওয়ার্ড বদল পেজ"]
  M -- না --> D([ড্যাশবোর্ড])
  C --> D
```

**বিকল্প প্রবেশ:** (ক) **Forgot password:** ইমেইলে ৬ অঙ্কের কোড (১৫ মিনিট, ৫ চেষ্টা) অথবা "HR-কে বলুন" (HR একটি অস্থায়ী পাসওয়ার্ড দেয়)। (খ) **Fingerprint/Passkey:** অ্যাপে ফোনের Keystore/Keychain-এর সিক্রেট, ওয়েবে WebAuthn passkey। দুটোই পাসওয়ার্ডের একই নিয়ম (ব্লক, ডিভাইস, কোম্পানি) মানে। অ্যাপে লগইন পাতায় fingerprint-এর জানালা নিজে একবার খোলে — অ্যাপ পুরো পর্দায় আসার পরে; আগে আঙুল, তারপর লোকেশন, তারপর সার্ভার। জানালা না খুললে বা সেন্সর ব্যস্ত থাকলে চালু করা fingerprint মুছে যায় না, "Sign in with fingerprint" চাপলেই আবার চেষ্টা হয়; শুধু ফোনের সংরক্ষিত চাবি সত্যিই না থাকলে (fingerprint বদলানো/মোছা) আবার চালু করতে বলে (`src/lib/fingerprint.ts`, টেস্ট `npm run test:fingerprint`)।

**Merge accounts (একজনের দুটো login এক করা, ১৫ নভেম্বর):** Employee import-এর আগে হাতে খোলা login (কোনো employee-র সাথে যুক্ত না) আর import-এর বানানো login (Login ID = Employee ID) — একই মানুষের দুটো account। Admin Panel → Users → **Merge accounts** (`AccountMergeRoutes.ts`, `AccountMergePopup.tsx`):
১. যে login কোনো employee-র সাথে যুক্ত না, প্রতিটার জন্য import-এর login খোঁজে — একই email (employee-র বা login-এর), Login ID = Employee ID / মোবাইল, বা একই নাম ("Md.", "Mohammad" বাদ দিয়ে)। নাম মেলে একাধিক employee-র সাথে হলে টিক ছাড়া, "check" লেখা; না মিললে হাতে employee বাছা যায় (`SearchSelect`: নাম · Employee ID · পদবি · Department)।
২. **What moves:** পুরোনো login-এ কোন table-এ কয়টা রেকর্ড (হাজিরা, ছুটি, claim, approval, chat…) আর access-এর কয়টা সারি।
৩. দুই বাছাই: **Module access** — পুরোনো login-এর (হাতে দেওয়া module, layer, `can_*` সুইচ, role; প্রস্তাবিত) নাকি import login-এর; **Password** — পুরোনোটার (প্রস্তাবিত; Employee ID + পুরোনো password দিয়ে ঢোকা যায়) নাকি import-এর।
৪. **Merge N selected** → লাল confirm → প্রতিটা জোড়া একটা transaction-এ: database-এর যত column user-কে দেখায় (users-এর foreign key সব, আর `…user_id` / `…_by` / approver_id ধরনের int column যেগুলো অন্য table-কে দেখায় না) সেখানে পুরোনো id → রাখা login-এর id (`UPDATE IGNORE`); দুই account-এরই একই সারি থাকলে (দিন / module প্রতি এক) রাখা login-এরটা থাকে, পুরোনোটা বাদ ("duplicates dropped")। JSON / তালিকার ভেতরের user id-ও বদলায় (HR action-এর approval step-এর `approver_user_ids`, `chain_json`, recurring task-এর `assignee_ids`)। Session, login চেষ্টার রেকর্ড সরে না। রাখা login-এর email না থাকলে পুরোনোটার email আসে। তারপর পুরোনো login মুছে যায়; `user_merge_log`-এ কে, কখন, কয়টা রেকর্ড — **History** ট্যাবে।
Superadmin, নিজের account, আর employee-র সাথে যুক্ত login মুছে দেওয়া যায় না। ফেরানো যায় না — লাইভে চালানোর আগে database backup।

**নিজের username বদল:** Profile → Change Username শুরুতে বন্ধ; Superadmin Admin Panel → Users → Password requests-এ "Let people change their own username" চালু করলে আবার আগের নিয়মে (বর্তমান password দিয়ে) সবাই বদলাতে পারেন। বন্ধ থাকলে HR Users থেকে বদলে দেয়; Superadmin নিজেরটা সবসময় পারেন।
**চেনা ডিভাইস (trusted device):** পাসওয়ার্ড দিয়ে সফল login-এর পর সার্ভার ওই ফোন / browser-কে ওই account-এর জন্য একটা সই করা token দেয় (`trusted_device`; ফোনে `chr_login_devices`-এ থাকে, sign-out-এ মোছে না)। পরের login-এ token পাঠালে account-এর ৫-বার আর network-এর ৩০-বার আটকানো ওই ডিভাইসে খাটে না — তাই অন্য কেউ আপনার ID-তে ভুল password দিলে, বা পুরো অফিস একই IP থেকে আটকে গেলেও, আপনি নিজের ডিভাইস থেকে ঢুকতে পারেন। ডিভাইসের নিজের সীমা: ১৫ মিনিটে ১০ বার ভুল হলে ওই ডিভাইস ১৫ মিনিট আটকায়। চেনা ডিভাইসের ভুল account বা network-এর গোনায় যায় না। Token account-এ বাঁধা, ১৮০ দিন ব্যবহার না হলে বাতিল, প্রতি login-এ নতুন হয়, আর password বদলালে / reset হলে / সব জায়গা থেকে sign out হলে (`sessions_valid_after`) আর চলে না (`LoginGuard.ts`, `src/lib/trustedDevices.ts`)। Fingerprint / passkey login-এর নিয়ম আগের মতোই।

ফাইল: `AuthRoutes.ts`, `LoginGuard.ts`, `PasswordResetRoutes.ts`, `FingerprintRoutes.ts`, `SessionSecurity.ts`, `src/lib/trustedDevices.ts`।

**সেশন শেষ হয় যখন:** ওয়েবে ১২ ঘণ্টা বা ৬০ মিনিট নিষ্ক্রিয়; অ্যাপে ৭ দিন বা ৩ দিন না খুললে (Superadmin বদলাতে পারে); Logout; Superadmin কাউকে বের করে দিলে; পাসওয়ার্ড বদলালে (বাকি সব সেশন); অ্যাকাউন্ট ব্লক হলে।

---

## ৪. কে কী দেখবে: অনুমতির সিদ্ধান্ত

```mermaid
flowchart TD
  R([অনুরোধ আসে]) --> J{"JWT ও সেশন বৈধ?"}
  J -- না --> E1["401"]
  J -- হ্যাঁ --> RO{"role"}
  RO -- superadmin --> OK["সব অনুমতি"]
  RO -- "user (কর্মী)" --> SS["শুধু Self Service:<br/>নিজের তথ্য ও যে সুইচ চালু আছে<br/>যেমন can_view_roster"]
  RO -- admin --> MOD{"এই মডিউল Superadmin দিয়েছে?<br/>admin_module_permissions"}
  MOD -- না --> E2["403"]
  MOD -- হ্যাঁ --> LY{"মডিউলে layer লাগে?<br/>যেমন payroll → salary_hold"}
  LY -- layer নেই/বন্ধ --> E3["403"]
  LY -- আছে --> DEP{"বিভাগ-সীমা আছে?<br/>যেমন Attendance Report, Leave, Duty Roster"}
  DEP -- সীমিত --> DS["শুধু ওই বিভাগের কর্মী"]
  DEP -- সীমা নেই --> ALL["সব বিভাগ"]
  OK --> CO
  SS --> CO
  DS --> CO
  ALL --> CO["কোম্পানি-সীমা: শুধু বর্তমান কোম্পানির সারি"]
```

- **Layer:** একই মডিউলের ভেতরে ভাগ। যেমন Payroll: `read`, `salary_hold`, `audit_approve`, `accounts_pay`। যে layer ডিফল্টে বন্ধ (🔒), Superadmin টিক না দিলে কেউ পায় না। পুরো তালিকা: `security/access-control-matrix.md`।
- **নিয়ম (CLAUDE.md):** প্রতিটি নতুন ফিচারে UI লুকানো **এবং** API বন্ধ, দুটোই লাগে।
- **কোম্পানি বদলে কাজ (সাধারণ নিয়ম):** মাদার কোম্পানির HR-কে Superadmin sister company-র প্রবেশাধিকার ও সেখানকার Module Access দেন (Admin Panel → Companies → Company access); HR উপরের company switcher-এ ওই কোম্পানি বেছে সেখানকার কাজ করেন। একটা কোম্পানি বাছা থাকলে শুধু সেই কোম্পানির কর্মী ও রেকর্ড আসে।
- **All companies mode (আলাদা অনুমতি, ডিফল্টে বন্ধ):** Superadmin একই পাতায় "All companies mode" টিক দিলে switcher-এ **All companies** আসে। তখন যে কোম্পানিগুলোতে প্রবেশাধিকার আছে, সবগুলোর কর্মী এক তালিকায় (নামের পাশে কোম্পানির কোড) — রেকর্ড খোলা ও বদলানো (প্রোফাইল, ব্যাংক অ্যাকাউন্ট, ছুটি, উপস্থিতি…) কোম্পানি না বদলেই। নিয়ম: (১) প্রবেশাধিকার নেই এমন কোম্পানি আসে না; (২) নতুন রেকর্ড switcher-এ আগে বাছা কোম্পানিতে যায়; (৩) settings ও Module Access ওই বাছা কোম্পানির; (৪) বেতন (payroll) চালানো আগের মতো প্রতিটা কোম্পানিতে আলাদা — CBL-এর বেতন CBL বেছে চালাতে হয়। কোনো একটা কোম্পানি বাছলে আবার আগের মতো এক কোম্পানি। চালু/বন্ধ করা `user_access_audit`-এ থাকে।

---

## ৫. কর্মীর পুরো জীবনচক্র (HR-এর প্রধান প্রবাহ)

```mermaid
flowchart LR
  A["Job Posting"] --> B["প্রার্থী ও ইন্টারভিউ"] --> C["Hire"]
  C --> D["Onboarding আবেদন খোলা<br/>অস্থায়ী লগইন ONB-0001"]
  D --> E["নতুন কর্মী ফর্ম ও ডকুমেন্ট জমা"]
  E --> F{"HR review ও approve<br/>যে খুলেছে সে approve করতে পারে না"}
  F -- approve --> G["কর্মী রেকর্ড + আসল লগইন<br/>Appointment letter"]
  F -- ফেরত --> E
  G --> H["সেবাকাল: ছুটি, উপস্থিতি, বেতন,<br/>ক্লেইম, ঋণ, টার্গেট, মূল্যায়ন"]
  H --> I["HR Action: নিশ্চিতকরণ,<br/>পদোন্নতি, increment, বদলি"]
  H --> J["অভিযোগ / শৃঙ্খলা"]
  H --> K["পদত্যাগ / সমাপ্তি"]
  K --> L["বিভাগভিত্তিক ছাড়পত্র<br/>IT, Finance, Admin, HR"]
  L --> M["Final Settlement<br/>ছুটি নগদায়ন, gratuity, বকেয়া"]
  M --> N["লগইন ব্লক<br/>রেকর্ড রাখা থাকে"]
```

ফাইল: `RecruitmentRoutes.ts`, `OnboardingSelfServiceRoutes.ts`, `HROperationsRoutes.ts`, `ExitOffboardingRoutes.ts`, `EmployeeRecordsGuard.ts`।

জমা দেওয়ার পর joiner-এর My Onboarding পাতা নিজে থেকে HR-এর সিদ্ধান্ত দেখে নেয় (২০ সেকেন্ড পরপর, আর অ্যাপ / ট্যাব সামনে এলে; `OnboardingShell.tsx`): ফেরত দিলে সাথে সাথে HR-এর কারণ আর খোলা ফর্ম দেখায়, approve বা cancel হলে লগইন পাতায় নিয়ে যায় — sign out করে আবার ঢুকতে হয় না।
Recruitment (ATS)-এ interview: HR তারিখ-সময়, দৈর্ঘ্য, কীভাবে (সামনাসামনি venue / online link / ফোন), interviewer আর candidate-এর জন্য নোট দিয়ে interview ঠিক করেন। পরে সময় বা জায়গা বদলানো, interviewer বদলানো বা বাতিল করা যায় — প্রতিটি বদল কারণসহ `candidate_interview_events`-এ থাকে (আগের → নতুন), আর interviewer-কে bell alert ("Interview scheduled / moved / place changed / cancelled") যায়। Candidate-কে email পাঠানো আলাদা অনুমতি (Recruitment → **Email candidates**, কাউকে আপনাআপনি দেওয়া হয় না): বদলের পরেই খসড়া খোলে (বদলানো যায়), interview-এর email-এর সাথে calendar invite (`.ics`, বাতিল হলে CANCEL) যায়, প্রতিটি email (পাঠানো / ব্যর্থ) `candidate_emails`-এ থাকে। শেষ বদলের পরে email না গেলে তালিকায় "Candidate not emailed yet" দেখায়। Offer / Regret / অন্য বার্তাও একইভাবে পাঠানো যায়। SMTP চালু না থাকলে কিছু পাঠানো যায় না, বাকি সব চলে।

Candidate-এর ভুল তথ্য (নাম, email, ফোন, source) Recruitment থেকেই ঠিক করা যায়: প্রতিটা candidate-এর পাশে **Edit** (আলাদা অনুমতি Recruitment → **Edit candidate details**, `edit_candidates`, কাউকে আপনাআপনি দেওয়া হয় না; `PUT /api/job-candidates/:id/details`)। Candidate-এর New Joiner Onboarding খোলা থাকলে (draft / submitted / sent back) onboarding রেকর্ডের নাম, email, ফোন আর অস্থায়ী login-এর নামও একসাথে ঠিক হয় — HR-এর review আর "Already on file" যাচাই সেগুলোই দেখে। Joined হয়ে গেলে Employee রেকর্ড বদলায় না (সেটা Employees থেকে)।

Joiner-এর login mail-এ পাঠানো: নতুন joiner খুললে (বা "New password" দিলে) যে "Joiner's login" popup আসে, তাতে Login link (`/?workspace=…&login=ONB-…` — workspace আর Login ID আগে থেকে বসানো), Login ID ও অস্থায়ী password থাকে, আর নিচে **Email it to the joiner** ঘর + **Send email**। Mail-এ link, Login ID, password, মেয়াদ আর "প্রথম login-এ নিজের password দিন" লেখা যায় (`POST /api/hr-ops/joiner-onboarding/:id/email-login`, `OnboardingSelfServiceRoutes.ts`)। Password কোথাও জমা থাকে না, তাই popup নিজের দেখানো password ফেরত পাঠায়; server বর্তমান hash-এর সাথে মিলিয়ে দেখে, মিললেই পাঠায় — "New password"-এর পর পুরোনোটা পাঠানো যায় না (409)। Draft / Sent back ছাড়া অন্য অবস্থায় বন্ধ। কাকে, কখন, কে পাঠাল তা `onboarding_applications.login_emailed_to / _at / _by`-এ থাকে, password নয়। Server-এ mail সেট না থাকলে পরিষ্কার ভুল দেখায় আর HR নিজে Copy করে পাঠায়।

**Appointment Letter, Hire-এর সময়েই (১৯ নভেম্বর):** HR Operations → Onboarding → New Joiners-এ joiner-এর সারিতে / Review-এ **Issue appointment letter** (`JoinerLetterPopup.tsx`; অনুমতি `onboarding_create`)। HR gross ও basic salary, probation আর তারিখ দেন → Appointment Letter template থেকে চিঠি তৈরি হয় (নাম, পদ, department, branch, joining date, বেতন কথায়) → দরকারে লেখা বদলে **Issue to the joiner**। চিঠির ref নম্বর সাধারণ Letters-এর একই ধারায় (`issueJoinerAppointmentLetter`, `hr_letters.onboarding_id`, তখনও `employee_id` খালি)। joiner alert পান; My Onboarding-এ "Your Appointment Letter" card — খোলা / Download, print করে sign করে নিচের Documents-এ "Appointment Letter (signed)" হিসেবে upload। চিঠি issue হলে তবেই signed কপি required document হয় (তার আগে চাওয়া হয় না), submit আর approve দুটোই সেটা দেখে। HR Review-এ চিঠি View, Cancel letter (নতুন করে issue করা যায়), আর signed কপি এসেছে কিনা দেখায়। Approve হলে চিঠি নতুন Employee-র হয়ে যায় (signed কপি থাকলে acknowledged), signed কপি Document Vault-এ যায়। চিঠি Letters register-এ "(joiner)" নামে দেখায়।

**First day — Onboarding Checklist থেকেই (১৯ নভেম্বর):** approve-এর পর HR Operations → Onboarding → Checklist-এ নতুন তিনটা item: **PEPM projects given**, **Mobile App turned on**, **Added to their department team** (পুরনো company-তে একবার যোগ হয়, `onboarding_defaults_v3`)। এগুলো আর SIM, ID card, Signed copy of Appointment Letter নিজে থেকে tick হয় (`autoDetect`, `firstDayState`)। বাকি থাকলে item-এর পাশে বোতাম (`FirstDayActions.tsx`, `GET /api/hr-ops/onboarding/:employeeId/first-day`): **Give projects** — একই Project Access popup (`PUT /api/users/:id/projects`, Users module লাগে); **Turn on Mobile App** (`PUT /api/users/:id/app-access`, "Can grant module access" লাগে); **Give a SIM** → SIM & Mobile Bill; **ID card requests** → HR Operations → SIM & ID Card Requests; **Department teams** → Departments। যার যে অনুমতি নেই সে বোতাম দেখে না, আর API-ও নিজের অনুমতি দেখে।

**Users → Add New User — login আগে, কর্মী পরে আর হয় না (১৯ নভেম্বর):** ফর্মে প্রথমে **Login for**: "An employee" — Employees-এ আছে কিন্তু login নেই এমন কর্মী খুঁজে বাছা (নাম · Employee ID · পদ · department, `GET /api/users/employees-without-login`); নাম কর্মীর রেকর্ড থেকে, Login ID = Employee ID, login কর্মীর সাথে জুড়ে যায়। "Not an employee" — auditor, vendor, system account; কে, সেটা লিখতে হয় (`users.non_employee_reason`)। দুটোর কোনোটা না দিলে server ফিরিয়ে দেয় (`POST /api/users`)। নতুন joiner এখান থেকে নয় — HR Operations → Onboarding → New Joiners, যা কর্মী আর login একসাথে বানায়। আগে login আগে খুলে পরে import করায় একই মানুষের দুটো account হতো (যার জন্য Merge accounts)। Bulk Add Users (প্রজেক্ট login) আগের মতোই আছে।

**Transfer-এর সাথে প্রজেক্ট, হাজিরা আর team (১৯ নভেম্বর):** HR Operations → Personnel Actions → New HR Action → Transfer-এ নতুন branch বাছলে **"Also changes on …"** অংশ আসে (`TransferAccessPanel.tsx`, `POST /api/hr-ops/actions/transfer-plan`), প্রতিটায় টিক: **PEPM projects** — পুরনো branch-এর সাথে জোড়া প্রজেক্ট (Admin Panel → Branches) সরে, নতুন branch-এরটা আসে; Central Inventory-র মতো branch-এর সাথে না-জোড়া প্রজেক্ট থাকে; Head Office-এর মতো প্রজেক্ট-ছাড়া branch-এ কিছু আসে না, HR "Also give PEPM projects" থেকে বেছে দিতে পারেন। **Remote Attendance** — পুরনো প্রজেক্টে Check In আগের দিন শেষ, নতুনটায় effective date থেকে (`user_attendance_projects`); "Their Branch" নিয়মের account নিজে থেকেই branch মানে। **Department team** — নতুন branch (আর department)-এর auto rule যে team-এর, সেখানে। HR-এর টিক `to_json.access`-এ থাকে; Transfer approve হয়ে effective date এলে `applyTransferAccess` সেদিনের অবস্থা দেখে আবার হিসাব করে কাজগুলো করে, আর কী হলো action-এর history-তে লেখে ("access_moved")। আগের PEPM এন্ট্রি যেমন ছিল তেমন থাকে।

গুরুত্বপূর্ণ: onboarding চলাকালে নতুন ব্যক্তি **কর্মী নন** (`all_employees`-এ নেই), তাই headcount, payroll, উপস্থিতিতে আসে না। শুধু "My Onboarding" পেজ খোলা যায় (বাকি সব 403 `ONBOARDING_ONLY`)।

**Sidebar-এ SIM এক জায়গায়:** Self Service → **SIM & ID Card** group: "My SIM & Bill" (আগে My Mobile SIM) আর "Request SIM / ID Card" (আগে SIM & ID Card)। Admin Panel → **SIM Management** group: "SIM & Mobile Bill" (আগে Mobile Bill, module `mobile_bill`) আর "SIM & ID Card Requests" (HR Operations-এর `requisitions` layer)। শুধু নাম আর জায়গা বদলেছে; ঠিকানা আর permission আগের মতো, কোনোটার access না থাকলে group দেখায় না।

**SIM ও ID card requisition** (`RequisitionRoutes.ts`, টেবিল `employee_requisitions`): কর্মী Self Service → SIM & ID Card → "Request SIM / ID Card" থেকে (সুইচ `users.can_request_items`, ডিফল্টে বন্ধ) আর নতুন joiner My Onboarding থেকে (HR Ops Settings → "Joiners can ask for a SIM / ID card", ডিফল্টে বন্ধ) SIM বা ID card চান (New / Lost / Damaged / Replacement)। HR Operations → "SIM & ID Card" (layer `requisitions`, explicit-only) থেকে HR issue করে: SIM হলে Mobile Bill-এ ওই কর্মীকে আগে দেওয়া SIM বেছে নেয়, ID card হলে কার্ড নম্বর লেখে (onboarding checklist-এর "ID card issued" নিজে টিক হয়); অথবা কারণসহ turn down। কর্মী alert পান। Joiner-এর request onboarding approve হলে কর্মীর নামে যায়; তার আগে issue করা যায় না।

---

## ছুটি: বাতিল, Leave Without Pay সীমাহীন, Leave Year (৬ ডিসেম্বর)

- **বাতিল (Cancel) — সরানো হয়েছে (৬ ডিসেম্বর):** কর্মীর নিজের Cancel আর HR-এর "Cancel Leave" layer দুটোই তুলে নেওয়া হয়েছে; `/api/leave-applications/:id/cancel` ও `/hr-cancel` আর নেই (404)। আগে কোনো ছুটি বাতিল হয়ে থাকলে সেটা এখনো Rejected-এর সাথে "Cancelled" চিহ্নে দেখায় (`status = 'cancelled'`, কে/কখন/কারণ column রয়ে গেছে)। অপেক্ষায় থাকা আবেদন বন্ধ করতে approver Reject করেন।
- **Leave Without Pay সীমাহীন:** ব্যালেন্স দেখা হয় না, কাটা হয় না, Reject / বাতিলে ফেরতও দেওয়া হয় না। আগে LWP-এর ব্যালেন্স ০ হলে আবেদনই করা যেত না। ফর্মে "No limit" দেখায়।
- **Leave Year:** "এ বছর কত নিয়েছে" এখন Year Settings-এর বছর ধরে (যেমন ২৬ ডিসেম্বর – ২৫ ডিসেম্বর), ক্যালেন্ডার বছর নয়। Set Balance / Apply Now এ বছরের আর পরের বছরের জন্য আগে বুক করা ছুটি — দুটোই বাদ দেয় (দুটোই জমার সময় ব্যালেন্স থেকে কাটা হয়েছিল); আগে ডিসেম্বরে বুক করা জানুয়ারির দিন Set Balance-এ ফেরত চলে আসত। Rollover-এ carry-forward হিসাবের সময় নতুন বছরে বুক করা দিন পুরোনো ব্যালেন্সে যোগ করে ধরা হয়, তাই দুবার কাটে না। Rollover-এর বছরের নাম = যে বছরে Leave Year শেষ হয় (০১-০১ হলে ক্যালেন্ডার বছর, আগের মতো; ২৬ ডিসেম্বর ২০২৬ থেকে শুরু হলে ২০২৭)। তারিখ Asia/Dhaka ধরে। Leave Summary card ও Leave পাতার "Period" / "this year" এই Leave Year দেখায় (`/api/leave-balances/mine`-এর `leave_year`)।
- **বছরের মাঝে auto-rollover নয় (৬ ডিসেম্বর):** আগে Year Settings-এ "Start next year automatically" বছরের মাঝখানে চালু করলে (বা Start Date বদলালে, অথবা `last_rollover_year` ফাঁকা থাকলে) সাথে সাথে rollover হয়ে যেত — সবার ব্যালেন্স পুরো বছরের দিন + carry-তে ফিরত, অথচ এ বছরের নেওয়া ছুটি আগেই কাটা ছিল, তাই ব্যালেন্স বেড়ে যেত। এখন rollover হয় শুধু Leave Year শুরুর দিন থেকে ৩১ দিনের মধ্যে (server বন্ধ থাকলেও পরে ধরতে পারে)। তার পরে হলে বছরটা শুধু "হয়ে গেছে" (`last_rollover_year`) চিহ্নিত হয়, কোনো ব্যালেন্স বদলায় না; পরের rollover পরের Start Date-এ। হাতে Apply Now আগের মতো চলে। (`LeaveRoutes.ts` `rolloverGroup`; Year Settings-এ লেখা "(on the Start Date)"।)
- **Payroll-এ Half day = ০.৫ (৬ ডিসেম্বর):** আগে approved half-day ছুটি Payroll-এ পুরো দিন ধরা হতো (হাজিরা থাকলে কিছুই না, না থাকলে পুরো এক দিন leave / LWP)। এখন `GET /api/payroll/wizard/attendance-summary` প্রতিটা ছুটির দিনের ভাগ গোনে (half-day আবেদনের দিন ০.৫): সেদিন হাজিরা থাকলে **০.৫ Present + ০.৫ Leave / LWP**, না থাকলে **০.৫ Leave / LWP + ০.৫ Absent**। পুরো দিনের ছুটির দিনে হাজিরা থাকলে আগের মতো Present। `payrolls`-এর `present_days`, `absent_days`, `leave_days`, `lwp_days` এখন `DECIMAL(5,1)` (শুধু চওড়া করা — পুরনো সারির মান বদলায় না); server এই ঘরগুলো ০.৫-এ গোল করে (`halfStep`), Working days ও Late-এর দিন আগের মতো পুরো দিন। Run Payroll-এর Present / Absent / Leave / LWP ঘরে ০.৫ লেখা যায়। বেতনের হিসাব একই সূত্রে — কাটা = দিনের দাম × ০.৫।

## ৬. ছুটির workflow

```mermaid
flowchart TD
  A([কর্মী: ছুটির আবেদন]) --> V{"যাচাই"}
  V -->|তারিখ ভুল, কারণ নেই,<br/>ধরন অচেনা| X1["400"]
  V -->|একই দিনে আগের আবেদন আছে| X2["409"]
  V -->|ব্যালেন্স কম / নীতি ভঙ্গ:<br/>reliever, অগ্রিম নোটিশ, সর্বোচ্চ টানা দিন| X3["400"]
  V -->|ঠিক| S["leave_applications: pending<br/>ব্যালেন্স থেকে দিন কাটে"]
  S --> RL{"Reliever দরকার?"}
  RL -- হ্যাঁ --> R1["Reliever সম্মতি/অসম্মতি"]
  R1 -- অসম্মতি --> RJ
  R1 -- সম্মতি --> AP
  RL -- না --> AP
  AP["Approval engine:<br/>টেমপ্লেটের ধাপ ধরে অনুমোদন"] --> D{"সিদ্ধান্ত"}
  D -- approved --> OK["ছুটি মঞ্জুর<br/>payroll ও উপস্থিতিতে ছুটি হিসেবে আসে"]
  D -- rejected --> RJ["ব্যালেন্সে দিন ফেরত"]
  S -. Supervisor ও Template কোনোটাই নেই .-> W["অপেক্ষায় থাকে: কর্মী দেখেন 'No approver set yet — tell HR'<br/>Superadmin ও HR alert পান; শুধু Superadmin সিদ্ধান্ত দিতে পারেন<br/>Supervisor/Template সেট হলে নিজে থেকে সেখানে যায়"]
```

- ব্যালেন্স: ছুটির বছর শুরুতে নীতি (workflow) অনুযায়ী বসে; বছর শেষে rollover job চলে (`LeaveRoutes.ts`, ৬ ঘণ্টা পরপর পরীক্ষা)।
- কত দিন কাটবে: প্রতিটি Leave Type-এর নীতিতে HR ঠিক করেন (Leave Manage → Leave Policies → "Weekends & holidays inside the leave", `leave_category_policies.count_off_days`)। **Count them** (আগের মতো, default) হলে শুরু থেকে শেষ পর্যন্ত সব দিন কাটে। **Don't count them** হলে শুধু কর্মীর কাজের দিন কাটে: তাঁর শাখা-দলের Holiday Calendar, তার ওপর Duty Roster, অর্থাৎ payroll যে ক্যালেন্ডারে কাজের দিন গোনে (`leaveDayCount.ts`)। সংখ্যাটা সবসময় server গোনে। ফর্ম `GET /api/leave-applications/day-count` থেকে সেটা দেখায়, আর শুধু ছুটির দিনে পড়া আবেদন ফিরিয়ে দেওয়া হয়। Data Import-এ Days ঘর ফাঁকা থাকলেও একই নিয়মে গোনা হয়। বেতন দুই নিয়মেই এক: ছুটির ভেতরের সাপ্তাহিক বা সরকারি ছুটি কখনো বিনা বেতনে গোনা হয় না।
- কার leave balance থাকে: প্রত্যেক Admin / User, আর যে **Superadmin-এর Employee রেকর্ড আছে** তিনিও (কোম্পানির নিজের Superadmin অন্যদের মতোই ছুটি নেন; Employee রেকর্ড ছাড়া system-owner Superadmin আগের মতো বাইরে)। Default balance (Leave Balance Workflows) প্রথমবার দরকার হলেই বসে; আগে কারও হাতে-বসানো custom category balance থাকলে তাঁর Casual / Sick কখনো বসত না (০ দেখাত) — এখন বসে, custom-টা বদলায় না (`LeaveRoutes.ts` `LEAVE_PEOPLE`, `ensureDefaultLeaveBalances`)। একই নিয়মে Employee রেকর্ড-থাকা Superadmin আরও যেখানে আসেন: HR Analytics-এর headcount, Notice-এর recipients (আগে শুধু User), Document Vault-এর মানুষ, Grievance-এর মানুষ, Performance আর Exit Offboarding-এর কর্মী বাছাই, Claims / Conveyance / Disbursement / Attendance / Report-এর কর্মী filter (আগে Admin-রাও বাদ পড়তেন)। Leave Manage-এর তালিকায় নাম / Employee ID / পদবি দিয়ে খোঁজা, Department আর "Casual + Sick = 0 / Has balance left" filter, আর ০ হলে নামের নিচে কেন ০ (login blocked, Employee রেকর্ড inactive, কোনো Workflow নেই, বা ব্যবহার হয়ে গেছে)।
- অনুমোদনকারী ঠিক করে **Approval Template** (`approval_templates`/`_steps`/`_step_approvers`)। কর্মীর সুপারভাইজার বা নির্দিষ্ট ব্যক্তি/ভূমিকা হতে পারে।

---

## ৭. Approval engine (সব অনুমোদনের সাধারণ ইঞ্জিন)

```mermaid
flowchart LR
  T[(approval_templates<br/>ধাপ + ধাপের approver)] --> Q
  Q["যে কোনো আবেদন<br/>ছুটি, ক্লেইম, ঋণ, সম্পদ, উপস্থিতি সংশোধন..."] --> RQ["approval_requests"]
  RQ --> ST{"বর্তমান ধাপের approver"}
  ST --> MY["Approver-এর 'My Approvals' তালিকা<br/>+ Dashboard + alert (বেল)"]
  MY --> ACT["act: approved / rejected + মন্তব্য"]
  ACT -->|আরও ধাপ আছে| ST
  ACT -->|শেষ ধাপ approved| FIN["মূল রেকর্ডের অবস্থা বদলায়<br/>(ছুটি, bill তৈরি ...)"]
  ACT -->|rejected| REJ["আবেদনকারীকে জানানো"]
```

**কে প্রথম অনুমোদন দেন:** কর্মীর Direct Supervisor (না থাকলে Department Supervisor) ধাপ ১, তারপর Template-এর layer। Supervisor নিজে আবেদন করলে সরাসরি Template-এর layer-এ যায় (টেস্ট `test-logs/2026-10-25/07-supervisor-chain.log`, ৩৬/৩৬)।
**Supervisor ও Template দুটোই না থাকলে:** আবেদন "approver নেই" অবস্থায় অপেক্ষা করে (`approval_requests.awaiting_approver = 1`)। কর্মী alert পান এবং নিজের পেজে "No approver set yet — tell HR" দেখেন। Superadmin ও Approvals মডিউলের Admin alert পান। শুধু Superadmin সিদ্ধান্ত দিতে পারেন: আবেদনটা তাঁর "My Approvals"-এ "No approver set" চিহ্নসহ আসে, Admin Panel → Approvals-এও থাকে। Supervisor বা Template সেট হলে আবেদন নিজে থেকে সেখানে সরে যায়: কেউ Approvals তালিকা খুললে, নইলে প্রতি ১০ মিনিটে (`rehomeAwaitingApprovals`)। টেস্ট: `test-logs/2026-10-25/09-no-approver-after-fix.log`।
**Template কাকে লাগবে:** Admin Panel → Approvals → Templates → "Assign to Employees" ট্যাবে প্রতিটি কর্মীর জন্য আলাদা Template বাছা যায়। Department, Designation, User ও Template দিয়ে (একাধিক বেছে, টাইপ করে খুঁজে) তালিকা ছোট করে, একটি Template বেছে **Assign** চাপলে ছোট করা সব কর্মীকে একসাথে সেট হয় (`PUT /api/template-assignments/bulk`, একজনের জন্য `PUT /api/template-assignments`; দুটোতেই Approvals মডিউলের Edit/Add layer লাগে)।
**Ad-hoc approver (মাঝখানে আরেকজনকে যোগ):** যে Layer-এ আবেদনটা অপেক্ষা করছে তার approver Approve Application-এ **Add approver** চেপে একজনকে বেছে কারণ লিখে পাঠাতে পারেন (Module Access-এর switch **Approvals — add an ad-hoc approver**, `users.can_add_adhoc_approver`, শুরুতে বন্ধ; Superadmin সবসময়)। তখন আবেদনটা শুধু সেই মানুষের কাছে যায় (`approval_requests.adhoc_approver_id`), তিনি alert পান আর কার্ডে দেখেন কে কেন চেয়েছেন। তিনি **Approve** করলে আবেদন একই Layer-এ আগের approver-এর কাছে ফিরে আসে (Layer এগোয় না, alert যায়); **Reject** করলে পুরো আবেদন বাতিল। আবেদনকারী নিজে বা নিজেকে বাছা যায় না, একসাথে একজনই। Trail-এ `adhoc_added` আর `adhoc: true`-সহ approve থাকে। API: `GET /api/my-approvals/adhoc-candidates`, `POST /api/my-approvals/:id/adhoc`।

ফাইল: `ApprovalRoutes.ts` (তালিকা ও act: `GET /api/my-approvals`, `POST /api/my-approvals/:id/act`), `Alerts.ts` (notification)।

---

## ৮. উপস্থিতি: তিন উৎস, একটি হিসাব

```mermaid
flowchart TD
  subgraph Src["উপস্থিতির তিন উৎস"]
    R["রিমোট (প্রজেক্ট)<br/>অ্যাপে GPS check-in/out<br/>প্রজেক্টের কাছে না হলে refuse"]
    O["অফিস (ZKTeco)<br/>প্রতি ৫ মিনিটে ডিভাইস থেকে punch আনে<br/>PIN → কর্মী"]
    SI["সাইট muster roll<br/>সুপারভাইজার দলের উপস্থিতি দেয়"]
  end
  R --> ATT[(attendance)]
  O --> ZKL[(zk_attendance_logs)]
  SI --> SAE[(site_attendance_*)]
  RO["ডিউটি রোস্টার + শিফট + ছুটির ক্যালেন্ডার"] --> CALC
  LP["দেরি নীতি + late waiver"] --> CALC
  LV["অনুমোদিত ছুটি"] --> CALC
  ATT --> CALC
  ZKL --> CALC
  SAE --> CALC
  CALC["হিসাব: উপস্থিত / অনুপস্থিত / ছুটি / দেরি"] --> REP["উপস্থিতি রিপোর্ট ও 360° পেজ"]
  CALC --> PW["Payroll wizard"]
```

- রোস্টারে "Off" বা শিফট দিলে ওই কর্মীর ওই দিনের ছুটি/কর্মদিবস ও দেরির সময় বদলে যায় (`RosterRoutes.ts`)।
- ভুল উপস্থিতি: কর্মী **সংশোধন আবেদন** দেয় → Approval। In Time ওই দিনের; Out Time In Time-এর আগে দিলে সেটা night shift ধরে পরদিন সকালের সময় হিসেবে যায় (ফর্মে "Next day" লেখা দেখায়)। অন্য তারিখের সময় বা In-এর আগের Out সার্ভার নেয় না।
- ZK ডিভাইসের PIN কর্মীর সাথে না জুড়লে punch কারো নামে যায় না (Unlinked PINs তালিকা)।
- **অফিস মেশিনে ডাবল punch** (`zkPunchRule.ts`): মেশিনে In / Out বোতাম নেই — দিনের প্রথম punch In, শেষ punch Out। আসার সময় দুবার চাপলে আগে কয়েক সেকেন্ড পরেই একটা Out বসে যেত, আর অ্যাপ থেকে আসল Out দেওয়া যেত না। এখন মেশিনের punch দিনের In-এর (মেশিন বা অ্যাপ, যেটা আগে) অন্তত **N মিনিট** পরে হলে তবেই Out; তার আগের punch একই আগমন — punch জমা থাকে, শুধু Out হয় না। N ডিফল্টে ৫, Office Attendance → **Double punch** থেকে বদলায় (0 = বন্ধ)। প্রতিটা নিয়মের "কবে থেকে" তারিখ আছে, বদল সবসময় **আজ থেকে**: আগের দিন (বন্ধ মাস, পাঠানো রিপোর্ট) আগের নিয়মেই থাকে, আর প্রথম নিয়মের আগের দিনে পুরোনো আচরণ। একই নিয়ম সব জায়গায়: My Attendance কার্ড, My Attendance তালিকা, Monthly ও Daily রিপোর্ট, Office Attendance রিপোর্ট, HR 360, Site Attendance-এর মেশিন-প্রস্তাব। Salary, Present / Absent আর দেরি Out ব্যবহার করে না, তাই বদলায় না; OT-এর হিসাবে এই নিয়ম লাগানো হয়নি — আসার সময়ের দুই punch-এর মাঝে এক-দুই মিনিট, তাতে কখনো OT হয় না।
- **মেশিনের Out-এর পর আবার Out:** "Remote Attendance — update Out Time" (`users.can_update_check_out`) যাঁর আছে, তিনি Out মেশিন থেকে এলেও কার্ডে **Set again** পান। নতুন Out এখনকার সময়ে অ্যাপ থেকে বসে আর approval-এ যায়; মেশিনের punch মোছে না — নতুন Out পরে বলে সেটাই দিনের Out (শেষ punch)। অনুমতি না থাকলে আগের মতো।
- **iPhone Home Screen-এর sign-in:** Home Screen থেকে খোলা অ্যাপ নিজের আলাদা sign-in পায় — ৩০ দিন, ৭ দিন না খুললে sign out (Active Users → Session security)। ৬০ মিনিটের website idle নিয়ম সেখানে খাটে না। আগে থেকে sign in করা Home Screen অ্যাপ একবার sign out করে আবার sign in করলে নতুন নিয়ম পায়।

---

## Timesheet Corrections — Remote Attendance থেকে আলাদা (২ ডিসেম্বর)

আগে Timesheet-এর In / Out সংশোধন আর remote check-in review একই জায়গায় গোনা হতো (sidebar-এ সংশোধন দুবার — `attendance_corrections`-এর সারি আর তার `approval_requests` — তাই 99+)। এখন:

- **Remote Attendance** (sidebar ও Admin Dashboard tile, আগের নাম "Pending Attendance Approval"): remote check-in / out review (`approval_requests.source_type = 'attendance'`) **আর** নিজের project-এর বাইরে থেকে কারণসহ দেওয়া In / Out (`attendance_corrections`-এ `offsite_in` / `offsite_out` = 1; approve হলে তবেই হাজিরা)। Remote Attendance পাতার উপরে দুটো বোতাম — "Check In / Out log" (আগের তালিকা) আর "Outside project" (অপেক্ষার সংখ্যাসহ; কিছু অপেক্ষায় থাকলে পাতা এটাতেই খোলে, তাই Dashboard tile সরাসরি এখানে আনে) — (`GET /api/timesheet-corrections?kind=offsite`, Remote Attendance module) — Pending / Approved / Rejected, জায়গার নাম, Approve / Reject, Excel। tile চাপলে Remote Attendance পাতা।
- **Timesheet Corrections** (নতুন Admin Panel module `timesheet_corrections`, ডিফল্টে বন্ধ; `TimesheetCorrectionRoutes.ts`, `TimesheetCorrectionsPanel.tsx`): শুধু Timesheet থেকে চাওয়া সময় বদল (project-এর বাইরের In / Out নয়)। `GET /api/timesheet-corrections?status=pending|approved|rejected` — কর্মী, তারিখ, project, এখনকার সময় (কাটা) → চাওয়া সময় (মোটা), কারণ, ফাইল, এখন কার অপেক্ষায় / কে সিদ্ধান্ত দিয়েছেন। Search (নাম, ID, পদ, Department, project), Department filter, Excel। Approve / Reject এক সারিতে বা টিক দিয়ে একসাথে (Reject-এ কারণ বাধ্যতামূলক)। Approval chain থাকলে `/api/my-approvals/:id/act` (শুধু সেই ধাপের approver বা Superadmin), না থাকলে `/api/attendance/corrections/:id/decision`। Sidebar-এ নিজের সংখ্যা (pending সংশোধন, একবার করে); Dashboard-এর "Pending Attendance Recon." tile চাপলে এই পাতা।
- নিজের সংশোধন নিজে approve / reject করা যায় না (Superadmin ছাড়া)।

## Bill Disbursement → Claim Report (২ ডিসেম্বর)

PiHR-এর Claim Report-এর মতো: Bill Disbursement-এ নতুন tab **Claim Report** (`ClaimReportPanel.tsx`, `BillClaimReport.ts`)।
- **All Employees** (Branch / Project, Department) বা **Specific Employee** (নাম / ID / পদ / বিভাগ লিখে খোঁজা); তারিখ From–To, তারিখ = Claim Date বা Status বদলের তারিখ; Status ও Category (কয়েকটা একসাথে, কিছু না বাছলে সব)।
- Status claim আর bill থেকে বের হয়: Pending (approval-এর অপেক্ষায়), Returned (কর্মীর কাছে ফেরত), Approved (approved, bill-এ ওঠেনি), On a bill (bill-এ, টাকা দেওয়া হয়নি), Disbursed (bill paid), Rejected। Approved Amount = bill-এর লাইনের টাকা বা approved_amount; Remaining = Approved − Disbursed।
- তিন রকম report: **Summary** (প্রতি claim এক সারি + Total), **Details** (প্রতি claim-এর bill লাইন আর approval history), **Department wise** (বিভাগ-প্রতি মোট, তারপর বিভাগ অনুযায়ী claim + subtotal + Grand total)। আগে পর্দায় দেখায় (Claims / Claimed / Approved / Disbursed মোট সহ), তারপর **PDF Report** (অ্যাপের standard report ছাঁচ, ইচ্ছে হলে Signature column আর সইয়ের লাইন) আর **Export to Excel** (টাকা সংখ্যা হিসেবে; Department wise-এ দুটো sheet)।
- PiHR-এর Advance Date / Advance Amount নেই — আমাদের Bill Claim-এ claim-এর সাথে advance নেই।
- API: `GET /api/claim-report/options`, `GET /api/claim-report?from&to&date_by&statuses&categories&branch&department&user_id&details`।

## ৯. Payroll workflow (HR → HR Director → MD (কাগজে) → HR correction → Accounts → Audit ঐচ্ছিক)

```mermaid
flowchart TD
  SS["বেতন কাঠামো<br/>salary_structures<br/>(তারিখ ধরে, পুরোনো রেকর্ড বদলায় না)"] --> WZ
  ATW["উপস্থিতি, ছুটি, দেরি"] --> WZ
  BN["bonus (pending_bonuses), ঋণ কিস্তি,<br/>pay items (Fine / Penalty সহ), overtime"] --> WZ
  WZ["Payroll wizard (HR)<br/>উপস্থিতি যাচাই: মোট দিন ছাড়াতে পারবে না<br/>ঋণাত্মক bonus/overtime/কর্তন নয়<br/>নিষ্ক্রিয় কর্মী: শুধু ছেড়ে যাওয়ার মাস পর্যন্ত"] --> GEN["payrolls তৈরি<br/>কর্মী × মাস = একটি"]
  GEN --> HOLD{"কারও বেতন hold?"}
  HOLD -- হ্যাঁ --> HD["মাসের বাইরে থাকে; ছাড়লে আলাদা চলে"]
  HOLD -- না --> SUB
  GEN --> SUB["HR: Send to HR Director<br/>(মাস লক)"]
  SUB --> HRD{"HR Director<br/>অ্যাপে (layer hrd_review) অথবা<br/>কাগজে সই — HR সই করা কপি attach করে"}
  HRD -- ফেরত নোট সহ --> GEN
  HRD -- reviewed --> MD["HR sheet print করে MD-কে দেয়<br/>(version নম্বর, বিভাগ-প্রতি পাতা, Fine, ৪টি সই-ঘর)"]
  MD --> BACK{"MD-র কপি ফিরল<br/>HR scan/photo attach করে"}
  BACK -- কোনো বদল নেই --> PR["অবস্থা: Processed — Accounts-এ"]
  BACK -- বদল আছে --> COR["HR প্রতিটি correction লেখে ও apply করে<br/>দেরি মাফ / Fine মাফ / যোগ / কাটা<br/>(এক মাসের pay item, বেতন আবার হিসাব)"]
  COR --> PR
  PR --> PAY["Accounts (View only + accounts_pay)<br/>যে চালিয়েছে, পাঠিয়েছে সে নয়<br/>তারিখ, পদ্ধতি, রেফারেন্স দিয়ে Pay"]
  PAY --> PD["Disburse (paid): আর বদলানো যায় না<br/>ঋণের কিস্তি কাটা হিসেবে ধরা হয়"]
  PD --> PSLIP["কর্মীর My Payslip + PDF + 'Salary Paid' alert"]
  PD -.-> AUD["Audit (ঐচ্ছিক, audit_approve)<br/>OK বা নোট — pay আটকায় না"]
  GEN -. প্রতিটি লেখা .-> LOG[(payroll_access_log)]
```

**ধাপগুলো (Payroll → Approval):** `payroll_batches.status` = draft → hrd_review → md_review → (corrections) → approved → paid; ফেরত দিলে returned।
- **HR Director:** layer `hrd_review` থাকলে অ্যাপেই "Reviewed — send to MD" (যে মাস পাঠিয়েছে বা কোনো বেতন চালিয়েছে/বদলেছে সে নয়), বা Return to HR। কাগজে দেখলে HR তাঁর সই করা কপি attach করে "HR Director signed on paper" দেয় — কপি ছাড়া হয় না।
- **MD (অ্যাপ ব্যবহার করেন না):** HR "Print sheet (PDF)" থেকে MD-র কপি বের করে (প্রতি print-এ নতুন version, পাতায় ছাপা — পুরোনো কপি চেনা যায়; বিভাগ-প্রতি পাতা, Fine কলাম, MD-র জন্য ফাঁকা Remarks, Prepared / Checked / Approved / Received সই-ঘর)। কপি ফিরলে scan/photo attach করে "MD's copy came back": বদল না থাকলে সোজা Accounts-এ, থাকলে Corrections।
- **Corrections:** প্রতিটি বদল আলাদা লেখা হয় (কর্মী, ধরন, টাকা, MD কী লিখেছেন, পাতা)। Apply করলে সেই মাসের জন্য একটি pay item বসে ("Late cut waived (MD)", "Fine waived (MD)", "Added (MD)", "Deducted (MD)") আর run-এর gross / কর্তন / net আবার হিসাব হয় (net ঋণাত্মক হলে হয় না; দেরি মাফ দেরি-কর্তনের বেশি নয়, Fine মাফ Fine-এর বেশি নয়)। "Not done" কারণসহ; মুছলে apply করা বদলও ফিরে যায়। সব শেষ হলে "Send to Accounts" (খোলা থাকলে হয় না)। টেবিল `payroll_corrections`।
- **কপিগুলো:** `payroll_review_files` (stage hrd / md), ফাইল থাকে `PAYROLL_FILES_DIR` ফোল্ডারে (ডিফল্ট `uploads/payroll`), ডাটাবেসে শুধু path।
- **Fine / Penalty:** Allowance & Adjustment-এ "Fine / Penalty" বাছলে কর্তনের pay item, `employee_pay_items.category = 'fine'`; Salary sheet ও print-এ আলাদা Fine কলাম।
- **Audit:** টাকা দেওয়ার পরে, ঐচ্ছিক — "Checked — OK" বা নোট; HR ও Accounts জানতে পারে। কখনো pay আটকায় না।
- **একক বেতন (hold থেকে ছাড়া):** HR Director (`hrd_review`, পুরোনো সেটআপে `audit_approve`) approve করেন, Accounts pay — মাস Accounts-এ পৌঁছানোর পরে।

**হিসাব:** net = মোট আয় (বেসিক + ভাতা + overtime + bonus) − কর − PF − ঋণ কিস্তি − অনুপস্থিতি/দেরি কর্তন − অন্য কর্তন। কর ও PF **হাতে/কাঠামোতে দেওয়া** (আয়কর স্ল্যাবের স্বয়ংক্রিয় হিসাব নেই)।
**কে কোন layer পায়:** HR = "Payroll" (`read`, বানানো, বদলানো, print, কপি attach ও correction)। HR Director = "HR Director review" (`hrd_review`, ডিফল্টে বন্ধ)। Accounts = "View only" (`payroll_view`) + Accounts Pay। Audit = "View only" + "Audit (after payment)" (`audit_approve`)। View only সব পেজ ও রিপোর্ট দেখে, কিছু বদলাতে পারে না। নিয়মগুলো Superadmin-এর জন্য খাটে না।
**Payslip পাঠানো (Payroll → Payslips):** একজনকে (সারির Email/PDF), কয়েকজনকে (টিক দিয়ে বা নাম/ID/বিভাগ খুঁজে বেছে "Email Selected" / "PDF of Selected"), অথবা কাউকে না বাছলে সবাইকে। Email পাঠানোর আগে কতজনকে যাবে তা জিজ্ঞেস করে। প্রত্যেকে নিজের payslip PDF পান (`POST /api/payroll/:id/email`, Payroll module ও "Payroll" layer লাগে)।
**Run Payroll-এ খোঁজা ও বাছা:** Attendance & Leave, Adjustments আর Preview & Calculate — তিন ধাপেই নাম / Employee ID / পদ / বিভাগ লিখে খোঁজা আর বিভাগ বাছাই (লিখে খোঁজা যায়)। Attendance & Leave-এ "Select all / Unselect all" (খোঁজা থাকলে "Select shown / Unselect shown") আর মাথার checkbox শুধু দেখানো কর্মীদের বদলায়; তাই খুঁজে খুঁজে কয়েকজনকে বাছা যায়। খোঁজা শুধু দেখানো বদলায় — হিসাব ও submit সব বাছা কর্মীর হয়, Preview-এর মোট পুরো run-এর।
**দেরি মাফ (Late waiver):** Run Payroll → Attendance & Leave-এ Late সংখ্যায় চাপলে প্রতিটি দেরির দিন আসে; কোনো দিন **Waive** করতে **কারণ লেখা বাধ্যতামূলক** (৩ অক্ষরের কম হলে server 400), সাথে চাইলে একটা ফাইল (ছবি, PDF, Word, Excel; ৫ MB পর্যন্ত — `late_waivers.attachment_*`)। মাফ করা দিনে কারণ আর ফাইলের লিংক দেখায় (`GET /api/payroll/late-waivers/:id/attachment`, Payroll module); Un-waive করলে দিনটা আবার গোনা হয়।
**Approval-এ Salary sheet:** Payroll → Approval-এ মাসের প্রতিটি কর্মীর বেতন স্ক্রিনেই দেখা যায় — দিন (Working / Present / Absent / Leave / LWP), Late, Gross, অনুপস্থিতি/দেরি কর্তন, অন্য কর্তন, Net, আগের মাসের Net-এর তুলনায় % বদল, কোথায় পাবে (Bank/MFS), Status। খোঁজা, বিভাগ বাছাই, "Net changed 10%+ / New this month / On hold / Absent-late cut" ফিল্টার, মোট সারি, সারিতে চাপলে পুরো ভাঙন, যা দেখাচ্ছে তার Excel। Layer `approval_sheet` (Payroll-এর ভেতরে; সাধারণ দেখা, তাই layer সেভ না থাকলে ডিফল্টে থাকে; Audit/Accounts-এর layer সেভ করা থাকলে এটা টিক দিতে হয়) — `GET /api/payroll/approval/:month/salary-sheet`।

**Approval-এ Top Sheet:** Payroll → Approval-এ Accounts-এর কাগজের Top Sheet-এর মতো — মাসের বেতন **Branch / site অনুযায়ী** এক সারিতে (চাইলে Department অনুযায়ী): Actual Salary (Basic + Allowance, কাটা ছাড়া), Salary after deduction (Absent / LWP / Late কাটার পরে), Allowance (Overtime + Bonus + Allowance-এর লাইন), Arrear (Arrear adjustment), Gross Salary, Other Deduction (Other + Recovery + কাটার লাইন), Advance, TDS, Loan, Employee Contribution (PF), Net Salary, আর কীভাবে দেওয়া হলো — By EBL Card / By Cash / By Bank (কর্মীর Payment ভাগ থেকে; যে Bank account-এর নাম বা ব্যাংকের নামে "Card" আছে সেটা Card; ভাগ না থাকলে run-এর Payment method; MFS থাকলে আলাদা column)। Head Office প্রথমে, তারপর A–Z; নিচে TOTAL আর **Prepared / Authorized / Approved By** — মাসটা যিনি পাঠিয়েছেন (HR), review করেছেন (HR Director; আগের মাসে Audit) আর Pay (Accounts) করেছেন, নাম ও তারিখসহ। সাইটের নামে চাপলে সেই সাইটের নিজের sheet: প্রতি কর্মী (নাম, পদ, ID, যোগদানের তারিখ, Working Day, Present…Net Payable, Bank / Card / Cash, Remarks) আর নিচে "Salary Payable / Less: Advance & Deduction / Total withdraw / From Bank / From EBL Card / From Cash / Total Withdraw From Cash and Bank" (কাগজের sheet-এর মতো শেষেরটা Cash + Bank)। Hold-এ থাকা বেতন এ মাসে দেওয়া হয় না, তাই sheet-এ নেই (আলাদা লেখা থাকে)। Excel: প্রথম sheet Top Sheet, তারপর প্রতি সাইটের আলাদা sheet; PDF একইভাবে (প্রতি সাইট নতুন পাতায়); Email-এ PDF। Layer `top_sheet` (সাধারণ দেখা, তাই layer সেভ না থাকলে ডিফল্টে; সেভ করা থাকলে টিক দিতে হয়) — `GET /api/payroll/approval/:month/top-sheet?by=branch|department`।

**লোন / Salary Advance: টাকা দেওয়া আর কিস্তির পরিকল্পনা** (`LoanPlan.ts`, পুরো বিবরণ `docs/loans-payout-and-repayment.md`): অনুমোদিত লোন (approval chain-এর শেষ Approve, Payroll-এর Approve, বা HR-এর "New Loan / Advance") আগে **"Waiting for payment"** (`employee_advances.disbursement_status = 'pending'`) — এই অবস্থায় বেতন থেকে কিছু কাটা হয় না, আর Exit-এর পাওনা বা লোন রিপোর্টে বকেয়া ধরা হয় না। Accounts (Payroll layer **Accounts Pay**) Payroll → Loans & Advances → **To Pay** থেকে টাকা দিয়ে **Mark as paid** দেন: তারিখ, Cash / Bank transfer / bKash-Nagad / Cheque / Other, Bank-MFS-Cheque হলে reference বাধ্যতামূলক, আর কোন বেতন মাস থেকে কিস্তি (ডিফল্ট টাকা দেওয়ার পরের মাস, বা কর্মীর চাওয়া মাস — আবেদনের সময় কর্মী এ মাস থেকে ১২ মাসের মধ্যে একটা মাস চাইতে পারেন, `advance_requests.preferred_start_month`)। একসাথে দুবার চাপলেও একবারই হয়। কর্মী ও Accounts দুজনেই Alert পান ("Loan Ready to Pay" → To Pay, "Loan Paid to You" → My Loan / Advance)। **কিস্তির পরিকল্পনা** (Plan, Payroll module): শুরুর মাস; সমান কিস্তি / একবারে পুরোটা / মাস ধরে আলাদা পরিমাণ (মোট বাকির সমান হতে হবে); কোন মাসে কাটা হবে না (skip); কোন মাসে বাকি সব কেটে আগেই শোধ (settle)। প্রতিটা বেতন হিসাব (preview, bulk, একজনের, edit) একটাই নিয়ম `installmentFor()` ব্যবহার করে; বেতন Paid হলে সেই মাসের কাটা টাকা পরিকল্পনা অনুযায়ী লোনে জমা হয়, আর পরিকল্পনা পরে বদলালেও কাটা টাকা পুরোটাই কোনো লোনে জমা হয় (`settlePaidPayroll`)। বেতনের বাইরে নগদ / ব্যাংকে ফেরত দিলে Accounts **Repaid** দেন (Accounts Pay; বাকির বেশি নয়, একসাথে দুবার চাপলে একবারই গোনা)। প্রতিটা ধাপ `loan_events`-এ (কে, কবে, কত, কীভাবে) — Payroll-এর Plan popup-এ আর কর্মীর My Loan / Advance-এ History হিসেবে দেখায়; কর্মী আগামী মাসগুলোর কিস্তিও দেখেন। এই পরিবর্তনের আগের লোনগুলো "paid out" ধরা হয়, আগের মতোই প্রতি মাসে কাটে। টাকা দেওয়া লোন আর মোছা যায় না (Completed করতে হয়)।

**Advance আর Loan আলাদা:** `employee_advances.kind` (`advance` / `loan`) — কর্মীর Loan / Salary Advance request থেকে আসা সারি তার ধরন নেয়, HR-এর "New Loan / Advance"-এ Type বাছা যায় (আগের হাতে লেখা সারি Advance)। প্রতি payroll run-এ কিস্তির মোট আগের মতো `advance_deduction`-এ, তার Loan অংশ `payrolls.loan_deduction`-এ (Generate, Run Payroll ও Edit-এর সময় লেখা হয়); Top Sheet-এ Advance = মোট − Loan, তাই এই পরিবর্তনের আগের মাসগুলোতে সবটা Advance-এ দেখায়।
**Approval-এ Month comparison:** এই মাস বনাম আগের মাস (বা বাছা যেকোনো মাস) — মোট Net ও কর্মীর সংখ্যা, পার্থক্য ও %; **কেন মোট বদলাল** (আগের মাসের Net → নতুন কর্মী + → চলে যাওয়া/বেতন হয়নি − → বাকিদের Basic, Allowances, Overtime, Bonus, Extra pay, অনুপস্থিতি/LWP/দেরি কর্তন, Tax, PF, Loan, অন্য কর্তনের বদল → এই মাসের Net; যোগফল সবসময় মেলে); department পাশাপাশি (দুই মাসের Net, পার্থক্য, New/Left/Changed); প্রতি কর্মী — নতুন হলে যোগদানের তারিখ, চলে গেলে Exit request-এর ধরন, শেষ কর্মদিবস ও কারণ (না থাকলে Inactive / এই মাসে বেতন হয়নি), বদলালে প্রতিটি অংশ আগে → পরে ও তার কারণ (কত দিন absent, কত ঘণ্টা OT, কতবার late)। Excel-এ তিন শিট। Layer `month_compare` (সাধারণ দেখা, ডিফল্টে থাকে) — `GET /api/payroll/approval/:month/compare?vs=`।
**কর্মীর বেতন অ্যাকাউন্ট বদল:** যোগ/বদল/মোছা `employee_change_log`-এ (পুরনো → নতুন, কে) থাকে, কর্মী "Salary account changed" alert পায়।
ফাইল: `PayrollRoutes.ts`, `PayrollApprovalRoutes.ts`, `PayrollItemsRoutes.ts`, `PayslipRoutes.ts`।

---

## ১০. Bill Claim → Disbursement

```mermaid
flowchart TD
  C([কর্মী: খরচের দাবি<br/>ক্যাটাগরি, তারিখ, পরিমাণ, বিবরণ, রসিদ]) --> POL{"Bill Claim Policy:<br/>সীমা, রসিদ, সময়সীমা"}
  POL -- ভঙ্গ --> X["প্রত্যাখ্যান"]
  POL -- ঠিক --> AE["Approval engine<br/>টেমপ্লেটের ধাপ: যেমন HR → Accounts"]
  AE --> SIG{"নীতিতে 'approver signature' চালু?"}
  SIG -- হ্যাঁ --> SGN["প্রতি ধাপে approver-এর সংরক্ষিত স্বাক্ষর বসে"]
  SIG -- না --> L
  SGN --> L["শেষ ধাপ approved"]
  L --> BILL["conveyance_bills + items তৈরি"]
  BILL --> DISB["Disbursement (Accounts):<br/>Voucher নম্বর দিয়ে paid"]
  DISB --> PDF["Bill PDF ও Payment Voucher PDF<br/>'Approved By' সহ"]
```

**Conveyance Disburser (Pay Out) layer:** টেমপ্লেটের শেষ ধাপ এই ধরনের হলে, আগের সব layer approve করার পর claim-টা এখনও Bill হয়নি, কিন্তু Admin Panel → **Disbursement**-এ উপরে "Claims waiting to be paid out" অংশে **Pending** হিসেবে দেখায় (`GET /api/disbursement/awaiting-claims`, Disbursement module লাগে)। সেই layer-এর লোক (বা Superadmin) এখান থেকে বা Approve Application থেকে Voucher দিয়ে **Disburse** করেন — claim approved হয়, নিজের Bill পায় ও paid হয় (`POST /api/my-approvals/:id/act`)। Disbursement module-এর অন্যরা দেখেন কার অপেক্ষায় আছে, কিন্তু Disburse করতে পারেন না।

**Employee Directory-তে Branch / Project দিয়ে খোঁজা (২১ নভেম্বর):** একই Search ঘরে নাম, Employee ID-র সাথে এখন Branch / Project (আর Division / Unit) — প্রজেক্টের নাম লিখলে সেখানকার সবাই আসে, আলাদা বোতাম নেই। Employee-র শুধু Branch-এর id থাকলে নামটা Branches থেকে আসে (`GET /api/employee-directory`, `LEFT JOIN branches`)। কার্ডে 📍 Branch / Project দেখায়। নতুন data নয় — Branch আগেও এই তালিকায় ছিল।

**Employee Directory পদের level অনুযায়ী সাজানো (২৫ নভেম্বর):** তালিকার শুরুতে সিনিয়র পদ — Admin Panel → Designations-এর `level` (১ = সবচেয়ে সিনিয়র) ছোট থেকে বড়; একই level-এ নাম A→Z; যে পদের level দেওয়া নেই তার লোক সবার শেষে (`EmployeeDirectoryRoutes.ts` `designation_level`, পাতাও একই ক্রমে সাজায়)। Level বদলালে এক মিনিটের মধ্যে (cache) তালিকায় প্রতিফলিত হয়। অনুমতি আগের মতোই — নতুন কিছু দেখানো হয়নি, শুধু ক্রম।

**Timesheet-এর পুরনো মাস Absent দেখানোর ভুল (২৫ নভেম্বর):** `GET /api/attendance/mine` আগে শুধু সাম্প্রতিক ২০০টা রেকর্ড (Remote) আর ২০০ দিনের Office পাঞ্চ পাঠাত — যিনি প্রতিদিন পাঞ্চ করেন তাঁর প্রায় ৯ মাসের আগের সব মাস Timesheet-এ Absent দেখাত (রিপোর্ট ও payroll ঠিক ছিল)। এখন গত ৩ বছরের সব দিন যায় (`?from=YYYY-MM-DD` দিলে আরও পেছনের); Remote ও Office দুটোরই সীমা সরানো।

**Bill Claims তালিকা (Admin) ৭০ হাজার claim-এও চলে (২৫ নভেম্বর):** `GET /api/bill-claims` আগে সব claim একসাথে এনে পরে ছাঁকত, আর claim-এর id একটাই `IN (…)` তালিকায় দিত — লাইভে claim 65,535 পেরোতেই "Prepared statement contains too many placeholders" ত্রুটিতে পাতা খুলত না। এখন status / কর্মী / তারিখ / Department-সীমা (scoped Admin-এর) ডাটাবেসেই ছাঁকা হয়, সবচেয়ে নতুন ৫,০০০টা আসে (`?limit=` দিয়ে সর্বোচ্চ ২০,০০০), আর approval / ছবি-ফাইল / সূত্র-claim-এর খোঁজ ৩,০০০টা করে ভাগে হয়। অনুমতি একই (Bill Claim module)।

**Branches → "Link Branches…" (২৫ নভেম্বর):** "Their Branch" check-in-এ কর্মীর Project আসে Branch-এর সাথে যুক্ত Project থেকে; যুক্ত না থাকলে তিনি Check In করার Project-ই পান না। যেসব project-site Branch-এ Active কর্মী আছে কিন্তু Project নেই (নামও Project-এর সাথে হুবহু মেলে না, তাই "Link by name" ধরে না) — তাদের প্রতিটার পাশে Project বাছার তালিকা; সবচেয়ে কাছের নাম (বানানের ছোট ভুল, Noor Park / Noorpark ইত্যাদি) আগেই বাছা, কম নিশ্চিতটা "Closest name … click to pick" হয়ে দেখায়। একই নিয়ম: খালি Branch ↔ খালি Project, একটা Project দুই Branch-এ নয়, দুটোর map pin আলাদা হলে থামে, কোনো নাম বা pin বদলায় না। অনুমতি: Projects → Edit/Add (Superadmin সবসময়)।

**Monthly Attendance Report-এর নতুন ফিল্টার (২৬ নভেম্বর):** Month Wise ও Date Wise দুটোতেই — **Office / Project** (Head Office বা Project Side; যাঁর Branch নেই তিনি Head Office ধরা হয়), **Branch / Site** (একাধিক বাছা যায় — কর্মীর নিজের Branch), **Project (check-ins at)** (একাধিক — যেসব Project-এ দেওয়া Check In ধরা হবে, আগের একক Project ফিল্টারের মতোই), আর **Department** এখন একাধিক। সব মিলিয়ে একসাথে খাটে; PDF-এর "Filtered By" বাক্সেও নাম লেখা হয়। API: `?branch_type=head_office|project_site`, `?branch_ids=1,2`, `?project_ids=3,4`, `?departments=A,B` (পুরনো `?department=`, `?project_id=` আগের মতো চলে)। Department-সীমা থাকা Admin তাঁর সীমার বাইরের Department বাছলে আগের মতো 403। অনুমতি একই — Attendance Reports module। **Office / Project** বাছলে ওই ধরনের সব Branch / Site নিজে থেকে টিক পড়ে (পরে ইচ্ছেমতো বাদ দেওয়া যায়) আর Project তালিকা ওই ধরনের Branch-এর Project-এ ছোট হয়; Head Office বাছলে Branch-ছাড়া কর্মীও থাকেন।

**Bill Claim-এর "View attachment" (Admin) খোলে না — ঠিক (২৬ নভেম্বর):** Admin-এর Bill Claim তালিকার claim-বিবরণ আর Bill Claims Review পাতায় "View attachment" ছিল সাধারণ লিংক (নতুন ট্যাবে `/api/bill-claims/:id/file`), যাতে sign-in টোকেন যায় না — তাই `{"error":"Access token required"}` আসত। এখন দুই জায়গাতেই অ্যাপের নিজস্ব Attachment Viewer-এ খোলে (টোকেনসহ fetch; ছবি, PDF, বাকিটা Download)। অনুমতি একই — Bill Claim module।

**Notice → Groups-এ Head Office / Project (২১ নভেম্বর):** New notice → Who gets it → Groups-এ Department / Branch-এর পাশে "All Head Office" / "All Projects" (পাশে কতজন) — যাঁর Branch-এর ধরন Head Office / Project (Admin Panel → Branches; Branch না মিললে Division-এর লেখা, `EmployeeFilters.ts` `placeOf`), সবাই একবারে; Department, Branch, মানুষ আর Leave out-এর সাথে মেলে (`audience_json.places`, `NoticeRoutes.ts` `recipientsOf`)। Branch শুধু নামে রাখা কর্মীও এখন সেই Branch বাছলে notice পান (নাম দিয়ে Branches-এর id)। নতুন অনুমতি নেই — Notices module।

**Notice-এ link-এর card (৩০ নভেম্বর):** New / Edit notice-এর Message-এ YouTube (youtube.com, youtu.be, Shorts) বা যেকোনো website-এর link লিখলে / paste করলে, লেখা থামার একটু পরে নিচে card আসে — YouTube হলে video-র thumbnail, ▶ আর নাম; website হলে সেই পাতার নিজের ছবি, শিরোনাম, বর্ণনা ও সাইটের নাম (og: / twitter: tag, `GET /api/notices/link-preview`, `NoticeLinkPreview.ts`)। ✕ দিলে card সরে (link লেখায় থাকে), "+ Card for …" দিয়ে ফেরে; সর্বোচ্চ ২টা card। Live Preview-র Popup / Opened / Board-এ সাথে সাথে দেখায়। Save / Publish-এ card-গুলো notice-এর সাথে রাখা হয় (`notices.link_previews`), তাই কর্মী notice খুললে বাইরের সাইটে আবার যেতে হয় না। কর্মী দেখেন: Popup-এ লেখার নিচে প্রথম card, notice খুললে সব card, আর Notice Board-এর তালিকায় cover না থাকলে 📣-এর জায়গায় link-এর ছোট ছবি (video হলে ▶)। Card চাপলে link খোলে। নতুন অনুমতি নেই — notice লিখতে পারেন যাঁরা (Notices module + Create / Edit)।

**Pending Approvals-এ কে চেয়েছেন — বড় করে (৩০ নভেম্বর):** Dashboard-এর Pending Approvals card (`PendingApprovalsCard.tsx`) আর Work & Approvals → Approve Application (`ApproveApplications.tsx`) — প্রতিটা request-এর একদম উপরে আবেদনকারীর নাম বড় ও মোটা অক্ষরে (card-এ ছবি সহ), নিচে Employee ID · Designation · Department, পাশে Layer; আগে নামটা মাঝখানে ছোট ধূসর "From …" লেখায় ছিল। Card-এর category-গুলোতে (Bill Claim, Leave Application …) সংখ্যার সাথে এখন কার কার অপেক্ষায় আছে তাদের নাম (৩ জনের বেশি হলে "+N more")। `GET /api/my-approvals` প্রত্যেক request-এ `requested_by_info` আর `requested_by_code` / `_designation` / `_department` দেয় (Employee রেকর্ড থেকে) — তাই Approve Application-এর খোঁজা Employee ID / পদবি / department দিয়েও কাজ করে। নতুন অনুমতি নেই — approver আগের মতোই শুধু নিজের কাছে আসা request দেখেন।

**Bill Claim তালিকায় Bill Disbursement-এর মতো filter (৩০ নভেম্বর):** Admin → Bill Claim (User Claim ও Bill একসাথে) পাতার উপরে Search (নাম, Employee ID, Claim No./PiHR Claim No., bill-এর বিবরণ, `CB-n` / `#n`), Status (All / Pending / Approved / Rejected / Returned) আর Type (Both / User Claim / Bill); নিচে Department, Employee, Designation, Head Office / Project, Branch, Category, Claim date, Submitted date, Approved date, Waiting on (কার কাছে আটকে), Approved by আর Amount (from–to)। বাছা filter chip হয়ে দেখায় (Clear all), পাশে মোট সারি ও টাকা; ফোনে বাকি filter "Filters" sheet-এ। সব ছাঁকা হয় সার্ভারে — `GET /api/conveyance-bills/combined/list` নতুন query (`type`, `status`, `q`, `department`, `designation`, `branch`, `place`, `category`, `from`/`to`, `sfrom`/`sto`, `afrom`/`ato`, `approved_by`, `waiting_on`, `min`/`max`) নেয় ও `summary {count, amount}` দেয়; বাছাইয়ের তালিকা আসে `GET /api/conveyance-bills/combined/filter-options` থেকে। দুটোই আগের অনুমতি ও Department-সীমায় (Bill Claim module, scoped Admin শুধু নিজের department) — নতুন অনুমতি নেই। Period বাছাই (`src/components/PeriodField.tsx`) Bill Disbursement-এর সাথে ভাগ করা।

**Notice Board — নিজের দেওয়া notice আর "Unread" থাকে না (৩০ নভেম্বর):** যিনি notice post করেন তিনি নিজে সেই notice-এর প্রাপক নন, তাই Notice Board-এ খুললে বা "I have read this" চাপলে `/api/notices/:id/seen` / `/ack` 403 দিত — পাতা আবার খুললেই সেগুলো Unread আর "needs your OK" হয়ে ফিরে আসত। এখন `GET /api/notices/board` নিজের notice-কে শুরু থেকেই পড়া ও OK-করা হিসেবে দেয় (`mine: true`), আর `/seen` / `/ack` poster-কেও নেয়। অন্যদের notice-এর read / acknowledge হিসাব (Opened by তালিকা) বদলায়নি; নতুন অনুমতি নেই।

**Employees ও User Management — Department অনুযায়ী ভাগ (৩০ নভেম্বর):** Monthly Attendance Report-এর মতো দুই তালিকাতেই প্রতিটা Department-এর একটা কমলা header সারি (নাম + গুনতি: Employees-এ মোট · Active · Inactive · Has login; Users-এ মোট · Superadmin/Admin/User · Never logged in), নিচে সেই Department-এর লোকজন; Department A→Z, "No department" শেষে, ভেতরে নাম অনুযায়ী। তালিকার উপরে "Group by: Department / None" (default Department) আর "Collapse all / Expand all"; header-এ চাপ দিলে Department ভাঁজ হয় — বাছাই ও ভাঁজ এই browser-এ মনে থাকে (`src/components/DeptGroupRows.tsx`)। গুনতি filter মেনে, পুরো filtered তালিকার (শুধু এই পাতার নয়): Employees-এ `GET /api/employees?group=department` সাজিয়ে দেয় ও `groups` ফেরত দেয়; Users-এ তালিকা ব্রাউজারেই। Users-এ header-এর checkbox সেই Department-এর সবাইকে (যাদের এই Admin বদলাতে পারেন) একসাথে বাছে। Employees-এর Export-এ grouping চালু থাকলে একটা "By Department" sheet যোগ হয়; "Data" sheet আগের মতোই import-যোগ্য। অনুমতি আগের মতোই (Employees / Users module) — নতুন অনুমতি নেই।

**Sidebar-এ বাকি কাজের সংখ্যা (৩০ নভেম্বর):** sidebar-এর group-এর পাশে আগে থাকত ভেতরে কয়টা submenu (৪, ৫, ১০…); এখন কিছু বাকি থাকলেই শুধু লাল সংখ্যা — group বন্ধ থাকলে ভেতরের যোগফল, খুললে প্রতিটা menu-র পাশে নিজের সংখ্যা; সরু sidebar-এ icon-এর কোণে; ৯৯-এর বেশি হলে "99+"। `GET /api/sidebar/counts` (`SidebarCounts.ts`) গোনে: Credence Mail (Inbox-এর না-পড়া), Chat, Alerts, Notice Board (না-পড়া / OK বাকি; নিজের দেওয়া বাদে), Approve Application (আপনার approve-এর অপেক্ষায়), My Tasks (শেষ না হওয়া), Documents to Sign (আপনার পালা), My Asset (Ack বাকি), Team OT (approve বাকি), Leave Application (আপনার কাছে আসা Reliever request), Bill Claim (ফেরত আসা claim); Admin-এ Leave Applications, Remote Attendance (remote check-in / out review আর project-এর বাইরে থেকে দেওয়া In / Out), Timesheet Corrections (Timesheet-এর সংশোধন, প্রতিটা একবার), Check In/Out, Bill Claim, Bill Disbursement, Payroll (advance), Asset / Vehicle requisition, Exit, Grievance, Personnel Actions, Letters, Onboarding, SIM & ID Card Requests, SIM & Mobile Bill (limit request), Users (password request + photo approval), User Feedback। প্রতি মিনিটে (পাতা সামনে থাকলে), কোনো রেকর্ড বদলালে আর অন্য পাতায় গেলে হালনাগাদ; server প্রতি account-এর উত্তর ৪৫ সেকেন্ড রাখে (বদলের পরে ৫ সেকেন্ড)।

**কোনো team-এ নেই এমন লোকের পুরো তালিকা (২ ডিসেম্বর):** Departments → Edit-এর কমলা বাক্সে ("N people … in no team") আগে শুধু প্রথম ৪ জনের নাম দেখাত। এখন **Show all** চাপলে সবার নাম, Employee ID, পদ আর Work station-এর তালিকা খোলে, search সহ। প্রতি সারিতে "Add to team" দিয়ে, বা টিক দিয়ে কয়েকজনকে একসাথে, এই Department-এর কোনো team-এ দেওয়া যায়; দিলে তালিকা থেকে সরে যায়, Department-এর Save Changes-এ পাকা হয় (`DepartmentTeamsEditor.tsx` NoTeamList)। **Excel**-এ পুরো তালিকা নামে। নতুন API নেই — popup-এর আগের data আর আগের অনুমতি (Departments module-এর Edit/Add)। যিনি অন্য Department-এর কোনো team-এর সদস্য, তিনি এই তালিকায় আসেন না (তাঁর আবেদন সেই team-এর Supervisor-এর কাছে যায়, কারণ যেকোনো Department-এর নিজের team-ই আগে); তাঁদের সংখ্যা আর team-এর নাম নিচে এক লাইনে দেখায়।

**Team-এর Supervisor-ও Head বাদ দিতে পারেন (৩০ নভেম্বর):** Departments → Edit → team-এ "Skip the Head of Department"-এর নিচে নতুন option **"Its Supervisor skips the Head too"** (`department_teams.supervisor_skip_head`)। আগের option শুধু team-এর সদস্যদের request-এ Head বাদ দিত; team-এর Supervisor নিজে কোনো team-এ না থাকলে তাঁর নিজের request (leave, claim…) তখনো Head-এর কাছে যেত, আর তাঁর service book-এ Supervisor হিসেবে Head-এর নাম আসত। নতুন option চালু থাকলে সেই Supervisor-এর নিজের request-এ Head ধাপ বাদ যায় (`teamSkipsHead`), সরাসরি Approval Template-এ; service book / Employees-এর "Reports to"-তেও আর Head আসে না (`reportingLineByEmployee`)। তালিকায় team-এর পাশে "Supervisor skips Head" দেখায়। আগে থেকে Head-এর কাছে অপেক্ষায় থাকা request-ও এখন সরে যায় (নিচে ১ ডিসেম্বরের নোট)। অনুমতি আগের মতো — Departments module-এর Edit/Add।

**Timesheet-এর মাস = salary month (৩০ নভেম্বর):** Timesheet-এর Month view (phone-এর period pill, gauge, Every day তালিকা; কম্পিউটারের Month Wise) এখন ক্যালেন্ডার মাস (১–৩০) নয়, Payroll-এর salary month-এর তারিখ ধরে — যেমন salary month ২৬ তারিখে শুরু হলে January = 26 Dec – 25 Jan (`salary_month_settings`, Dashboard-এর "This Month" card-এর মতোই)। খুললেই আজ যে salary month-এ পড়ে সেটা দেখায় (৩০ নভেম্বর → December, 26 Nov – 30 Nov), মাসের নিচে তারিখের পরিসর; সামনের মাসের তীর / মাস বাছাই সেই salary month পর্যন্ত। তারিখগুলো আসে নতুন `GET /api/salary-periods?months=…` থেকে — শুধু শুরু-শেষ তারিখ (সব account-এর নিজের Dashboard card যা দেখায়), কারও বেতনের কিছু নয়; sign-in থাকলেই। Day ও Custom Range আগের মতোই।

**Bill Claim-এ লম্বা লেখা (৩০ নভেম্বর):** বাংলায় লিখতে গিয়ে সীমা দ্রুত শেষ হচ্ছিল — প্রতিটা bill-এর Note ২০০ থেকে **১০০০** অক্ষর (এখন দুই লাইনের ঘর, ৮০০-র পর গুনতি দেখায়), পুরো claim-এর Description ৫০০ থেকে **২০০০** অক্ষর (১৮০০-র পর গুনতি)। Server-ও একই সীমা মানে (`BillClaimPolicy.ts` bill line, `BillClaimRoutes.ts` description), আর `bill_claim_items.description` VARCHAR(500) থেকে TEXT করা হয়েছে (চালুর সময় নিজে থেকে; আগের লেখা বদলায় না)। অনুমতি আগের মতোই।

**Disbursement → কয়েকটা voucher এক PDF-এ (২১ নভেম্বর):** Disbursed bill-এও এখন টিক দেওয়া যায় (মাথার checkbox = দেখানো সব)। বাছাইয়ে Disbursed থাকলে "Print vouchers (n) — one PDF": প্রত্যেকটার Payment Voucher একটা PDF-এ, প্রতিটা নিজের পাতা থেকে (একটা করে print-এর একই voucher, একই অনুমতি — `GET /api/conveyance-bills/:id` প্রতিটার জন্য)। Pending থাকলে আগের মতো "Disburse Selected" — শুধু Pending-গুলো disburse হয়।

**Disbursement → Head Office / Project (২১ নভেম্বর):** Branch-এর পাশে "Head Office / Project" (Both / Head Office / Project) — কর্মীর Branch-এর ধরন (Admin Panel → Branches; id দিয়ে, না পেলে নাম দিয়ে), Branch না মিললে Division-এর লেখা, Employees → Office / Project-এর একই নিয়ম (`EmployeeFilters.ts`)। বাছলে Branch তালিকায় শুধু সেই ধরনের Branch আসে, অন্য ধরনের বাছা Branch মুছে যায়; মোট / Pending / Disbursed-ও সেই অনুযায়ী (`GET /api/conveyance-bills?place=head_office|project`; `filter-options`-এ `branch_place`; "Claims waiting to be paid out"-এ প্রতিটা claim-এর `place`)। শুধু Branch id রাখা কর্মীর Branch-এর নাম এখন Branches থেকে আসে, তাই Branch কলাম ও Branch filter-এও তিনি আসেন। নতুন অনুমতি নেই।

**Disbursement → Approved date (২১ নভেম্বর):** যিনি টাকা দেন তিনি bill-গুলো **আগের Layer যেদিন approve করে তাঁর কাছে পাঠিয়েছে** সেই তারিখ দিয়ে বাছেন (Bill date নয়) — Today / Yesterday / This month / Last month / This year / নিজে তারিখ। Bill-এর ক্ষেত্রে সেটা তার Bill Claim-এর শেষ approval (`approval_requests.updated_at`, status approved), Bill Claim ছাড়া (Check In/Out, হাতে লেখা) Bill-এ Bill তৈরির সময় — `GET /api/conveyance-bills?afrom=&ato=`, প্রতিটা সারিতে `approved_at`, টেবিলে "Approved" কলাম। "Claims waiting to be paid out"-এ আগের Layer-এর শেষ Approve (`actions_json`-এর `acted_at`, কে করেছেন সহ — `arrived_at` / `arrived_from`, `GET /api/disbursement/awaiting-claims`), সারিতে "Approved 20-Nov-2026 by …"। Bill date / Disbursed date-এও Today / Yesterday যোগ হয়েছে। নতুন অনুমতি নেই — একই Disbursement module।

**Disbursement-এর ফিল্টার:** Admin Panel → Disbursement-এর toolbar-এ Search (নাম, Employee ID, Bill No `CB-12`, Voucher No), Status, Department → Employee (Department বাছলে শুধু সেই Department-এর লোক), Designation, Branch, Bill date আর Disbursed date (This month / Last month / This year / নিজে তারিখ), Disbursed by, Category (Check In/Out আর হাতে লেখা লাইন = "Conveyance", Bill Claim-এর লাইন = তার নিজের category), Source (Bill Claim / Check In/Out / Typed in), Amount কত থেকে কত। বাছলেই তালিকা বদলায় (Apply লাগে না), চালু ফিল্টার chip হয়ে দেখায় (× / Clear all), আর নিচে মোট: কয়টা bill, মোট, Pending, Disbursed। সব ফিল্টার server-এ (`GET /api/conveyance-bills?limit=…`, পছন্দের তালিকা `GET /api/conveyance-bills/filter-options` — একই Bill Claim / Disbursement module লাগে); "Claims waiting to be paid out"-এও একই ফিল্টার। Employee কলামে নামের নিচে Employee ID · পদবি, পাশে Department। ফোনে Search সবসময়, বাকিগুলো "Filters" sheet-এ।

**Check In/Out** আলাদা: কর্মী কোথাও গেলে GPS-সহ ক্লেইম, একই Approval engine (`MovementClaimRoutes.ts`)। Admin Panel → Check In/Out-এর তালিকায় কোনো সারিতে (ফোনে card-এর "Map") চাপলে map খোলে — Check In আর Check Out কোথায় হয়েছিল, মাঝের রেখা ও দূরত্ব (`ClaimLocationMap.tsx`, সেই liquid-glass popup যা My Claims-এও খোলে; নতুন কোনো API বা অনুমতি নয়, তালিকা যে `GET /api/claims` থেকে আসে তাতেই অবস্থান আছে)।
**নতুন Bill Claim ফর্ম (ফোন ও web):** প্রতিটি bill-এর ক্যাটাগরি, তারিখ, পরিমাণ আর নোট। bill-এর তারিখ দিয়ে যাচাই হয়: claim-এর From–To-এর ভেতরে কিনা, Policy-র পেছনের সীমা (কত দিন আগের খরচ চাওয়া যায়), "এক তারিখ এক claim-এ" (চালু থাকলে, একই তারিখ আরেক claim-এ থাকলে আটকায়), আর ক্যাটাগরির মাসিক সীমা (bill-এর মাস ধরে); রিপোর্টেও খরচের দিন এটাই। প্রথম **Transport** bill-এর কার্ডের ভেতরেই "Check In/Out for Bill N" — সেখানে From–To-এর check-in/out টিক দিয়ে প্রতিটার টাকা লেখা হয়, যোগফলই ওই bill-এর পরিমাণ (bill-এর নিজের ঘর বন্ধ থাকে)। আগে এই তালিকা সব bill-এর নিচে আলাদা থাকত, তাই পরে যোগ করা Bill 2 তার আগে বসে যেত; এখন check-in/out তার bill-এর সাথেই থাকে। দ্বিতীয় কোনো Transport bill-এ লেখা থাকে তার check-in/out কোন bill-এ যায়। **Transport শুধু Check In/Out থেকে (১৮ নভেম্বর):** Bill Claim Policy-র নিয়ম "Transport bills come only from Check In/Out" (`transport_from_check_in_out`, শুরুতে চালু) — Transport bill-এর amount হাতে লেখা যায় না, টিক দেওয়া check-in/out-এর যোগফলই amount; অন্তত একটা check-in/out টিক দিতে হয়, আর এক claim-এ একটাই Transport bill (form-এ দ্বিতীয় bill-এর category-তে Transport আসে না)। Server-ও আটকায় (`POST /api/bill-claims`, edit, on-behalf — পুরনো app-এর শুধু category + amount পাঠানো Transport claim-ও)। নিয়ম বন্ধ করলে আগের মতো: check-in/out ছাড়া Transport bill-এ amount লেখা যায়। **Designation অনুযায়ী সীমা (১৮ নভেম্বর):** Bill Claim Policy → Bill categories-এ প্রতিটা category-র এখন Max per bill, **Daily limit** (একদিনের সব bill মিলিয়ে, অন্য claim-সহ — Reject হওয়াগুলো বাদে) আর Monthly limit; আর category সম্পাদনার নিচে "Limits by designation" — designation বেছে (SearchSelect, কতজন সেই designation-এ) তার নিজের per bill / per day / per month। কর্মীর Employee record-এর designation মিললে (id দিয়ে, না পেলে নাম দিয়ে) ঐ সীমা চলে; কোনো ঘর ফাঁকা থাকলে category-র নিজেরটা। New Bill Claim form-এ সেই কর্মীর সীমাই দেখায় ("For Executive: ৳250 a day"), আর server একই হিসাবে আটকায় (`categoriesFor` → `checkClaimBills`; `/api/bill-claim-policy/mine` ও on-behalf `/policy`)। বদলানো যায় শুধু Superadmin (আগের মতো), প্রতিটা বদল Change History-তে।

**Bill Claim ফর্ম দিন ধরে (২৭ নভেম্বর):** New Bill Claim-এ From–To-র প্রতিটা দিন একটা কার্ড, উপরে সেই দিনের মোট। দিনের নিচে প্রতিটা category-র chip ("+ Fuel") — চাপলে সেই দিনে, সেই category-র bill খোলে (তারিখ আবার বাছতে হয় না), Amount-এ সরাসরি লেখা যায়; keyboard-এর ঠিক উপরে একটাই বার: category · দিন · আজ কত বাকি (category-র daily limit থাকলে), Cancel আর Add / Done (keyboard-এর ✓-ও যোগ করে)। Bill লেখার সময় popup-এর Cancel / Review লুকানো থাকে। খালি দিনে "Same as <আগের দিন>" — আগের দিনের bill (Transport বাদে) কপি। লেখা bill চাপলে আবার খোলে; Cancel আগের মতো ফিরিয়ে দেয় (নতুন হলে বাদ)। তারপর **Review**: মোট, category অনুযায়ী ভাগ, Description, Attachment, Submit Claim। Transport-এর নিয়ম একই — claim-এ একটাই Transport bill, তাতে From–To-র সব check-in/out। নিয়ম, সীমা, server-এর যাচাই, route (`POST /api/bill-claims`, edit, on-behalf) আর অনুমোদন বদলায়নি; শুধু `NewBillClaimModal.tsx`-এর সাজানো।

**Excel (PiHR) থেকে আনা claim-এর তারিখ (৩০ নভেম্বর):** "A claim holds every date from its From Date to its To Date" চালু থাকলেও Data Import দিয়ে আনা claim (`admin_remarks` "Imported from Excel…") এখন শুধু তার bill-এর তারিখটাই আটকায়, পুরো Bills From–To নয়। PiHR-এ From–To প্রায়ই পুরো মাস থাকে, তাই আগে একটা আনা claim সেই মাসের সব দিন বন্ধ করে দিত — New Bill Claim-এ "Already in your other claims" সব তারিখ দেখাত, অথচ সেদিন কোনো bill নেই। App-এ করা claim আগের মতোই পুরো From–To ধরে রাখে (`claimedDates`, BillClaimPolicy.ts)।

**প্রতিটা bill-এর নিজের রসিদ (২৮ নভেম্বর):** আগে পুরো claim-এ একটা ফাইল দেওয়া যেত। এখন bill খুললে তার ভেতরেই "Receipt" — ক্যামেরায় ছবি বা PDF, এক bill-এ ৩টা পর্যন্ত (প্রতিটা ৫ MB)। Bill Claim Policy → Bill categories-এ যে category-তে "Receipt" টিক (category limits চালু থাকলে), সেই category-র প্রতিটা bill-এ "Receipt *" — না দিলে bill-এর পাশে লাল "receipt needed", মোটের নিচে কোন bill বাকি, আর Review / Submit হয় না (server-ও আটকায়: "Bill 2: attach the receipt for Parking")। Review-এ কোন bill-এ কয়টা রসিদ; claim-এর নিজের ফাইল এখন "Other attachment (optional)"। "মোট এত টাকার বেশি হলে রসিদ" নিয়ম আগের মতো — কোনো bill-এর রসিদ বা claim-এর ফাইল, যেকোনো একটা থাকলেই হয়। Edit-এ আগের রসিদ থাকে (নতুন যোগ বা ✕ দিয়ে বাদ দেওয়া যায়)। যিনি দেখেন — নিজের claim-এর বিস্তারিত, Admin-এর Bill Claim / Conveyance, Approve Application, Pending Approvals — bill-এর সারিতে "Receipt" কলামে 📎, চাপলে app-এর ভেতরে খোলে, ‹ › দিয়ে সবগুলো; Details popup-এ প্রতিটা রসিদ আলাদা ("Fuel · 27-Nov")। পুরনো app-এর claim (একটা ফাইল) আগের নিয়মেই যায়। Data: `bill_claim_item_files`; route: `POST /api/bill-claims` / edit / on-behalf-এ `items[].files` আর `items[].keep_file_ids`, খোলা `GET /api/bill-claims/:id/item-files/:fileId` আর `GET /api/approval-details/file?type=bill_claim&id=&file=`। (i) Rules-এ লেখা: "<খাত>-এর প্রতিটা bill-এ নিজের রসিদ লাগবে"।

**Bill Claim-এর নিয়ম পড়া ও নিশ্চিত করা (১৯ নভেম্বর):** Bill Claim পাতায় **(i) Rules** — Bill Claim Policy-র মান থেকে বানানো নিয়ম (কোন তারিখের bill, Transport, সীমা ও রসিদ — কর্মীর নিজের designation-এর সীমা, জমার পরে কী হয়, ভুল হলে), বাংলা / English। প্রথমবার Bill Claim খুললে (আর নিয়ম বদলালে আবার) sheet নিজে খোলে; শেষ পর্যন্ত scroll না করলে "আমি সব নিয়ম পড়েছি ও বুঝেছি" টিক দেওয়া যায় না, নিশ্চিত না করা পর্যন্ত New Claim-এ তালা। নিয়মের version: policy আর চালু category-র (নাম, সীমা, রসিদ, designation সীমা) hash বদলালে নতুন version (`bill_claim_rule_versions`), কে বদলেছেন Change History থেকে। পড়ার log: খোলা (৩০ মিনিটে একবার) আর নিশ্চিত — কে, কোন version, কোন device, কখন (`bill_claim_rule_reads`)। Server-ও আটকায়: নিজের নতুন claim বা edit-এ বর্তমান version নিশ্চিত না থাকলে `POST/PUT /api/bill-claims` 403 `rules_unread` (অন্যের হয়ে on-behalf জমায় নয়)। Admin Panel → Bill Claim Policy → **Who has read the rules** বোতাম — নিজের আলাদা পাতা (Policy পাতায় সবার তালিকা আর একসাথে load হয় না; ← Bill Claim Policy দিয়ে ফেরা, ফোনের Back-ও); scroll করলে উপরের শিরোনাম / Search আর টেবিলের কলামের নাম আটকে থাকে। দেখা যায় Bill Claim module-এর layer **"Who has read the rules"** (`rules_readers`) থাকলে — layer save না থাকা account-এ চালু, layer save করা থাকলে টিক দিতে হয়। পাতায়: donut, চার অবস্থা (বর্তমান পড়েছেন / পুরনো version / খুলেছেন কিন্তু নিশ্চিত করেননি / কখনো খোলেননি — চাপলে ফিল্টার), version-এর লাইন, Search ও Department, টেবিল (Employee · ID · পদবি, Department, অবস্থা, কবে, কোন version, device, কতবার খুলেছেন), Excel, read log, আর "Remind" (যাঁরা নিশ্চিত করেননি তাঁদের push)। Routes: `GET /api/bill-claim-rules/mine`, `POST /api/bill-claim-rules/read`, `GET /api/bill-claim-rules/readers`, `POST /api/bill-claim-rules/remind` (`BillClaimPolicy.ts`; UI `BillClaimRulesSheet.tsx`, `BillClaimRulesReaders.tsx`).
ফাইল: `BillClaimRoutes.ts`, `BillClaimPolicy.ts`।

---

## ১১. ই-স্বাক্ষর (Document Vault)

```mermaid
flowchart TD
  U["ডকুমেন্ট আপলোড / HR চিঠি<br/>employee_documents (BLOB)"] --> SND["স্বাক্ষরের জন্য পাঠানো<br/>স্বাক্ষরকারী ও ক্রম<br/>মূল ফাইলের SHA-256 ঠিক হয়"]
  SND --> TURN{"যার পালা"}
  TURN --> OTP{"OTP চালু?"}
  OTP -- হ্যাঁ --> OT["Credence Mail-এ ৬ অঙ্কের কোড<br/>৫ মিনিট, একবার, ৫ ভুলে ১৫ মিনিট লক"]
  OTP -- না --> SG
  OT --> SG["স্বাক্ষর আঁকা/আপলোড<br/>user_signatures-এ রাখা"]
  SG --> NEXT{"আরও স্বাক্ষরকারী?"}
  NEXT -- হ্যাঁ --> AL["পরের জনকে alert"] --> TURN
  NEXT -- না --> PDF["সব স্বাক্ষর PDF-এ বসে<br/>Signature Certificate পাতা + QR"]
  PDF --> CERT{"সার্টিফিকেট স্বাক্ষর চালু?"}
  CERT -- হ্যাঁ --> PK["PKCS#7 ডিজিটাল স্বাক্ষর<br/>(কেনা .p12 বা কোম্পানির self-signed)"]
  CERT -- না --> V
  PK --> V["/verify/&lt;code&gt;: যে কেউ দেখতে পারে কে কখন সই করেছে,<br/>ফাইল মেলাতেও পারে"]
  V --> EM["সই করা PDF ইমেইলে পাঠানো"]
```

ফাইল: `DocumentVaultRoutes.ts`, `ESignRoutes.ts`, `ESignCertificate.ts`। Adobe Reader-এ "valid" দেখাতে লাইসেন্সপ্রাপ্ত CA-র সার্টিফিকেট দরকার (self-signed-এ "validity unknown")।

---

## Approval-এর আবেদনের Details

যিনি approve করবেন তিনি যেন জানেন কী approve করছেন। Self Service → Approve Application-এর Pending card-এ (আর ফোনের Approve পাতায়) কিছু চাপতে হয় না: আবেদনের মূল ঘরগুলো (Status বাদে), item-এর সারি, সংযুক্ত ফাইল আর map-এর জায়গা card-এর ভেতরেই দেখায় (`RequestDetailsInline`)। HR action-এর card আগের মতোই নিজের আগে → পরে তালিকা দেখায়; Bill Claim-এর bill-এর সারি আর Vehicle-এর When / Purpose card নিজেই দেখায়, তাই ওগুলো দুবার আসে না। Admin Dashboard-এর অপেক্ষার তালিকাগুলোতেও (Pending Attendance Approval, Pending Attendance Recon., Pending Leave Application, Status To Be Effective) প্রতিটা নামের নিচে একইভাবে আবেদনের মূল ঘরগুলো দেখায়। যে আবেদন দেখার অধিকার নেই, তার নিচে কিছু দেখায় না। একসাথে কয়েকটা approve: প্রতিটা card-এ টিক, উপরে "Select all" আর "Approve selected (n)"; কিছু টিক দিলে নিচে ভাসমান "Approve n selected" বোতামও আসে। confirmDialog-এ নিশ্চিত করলে একে একে সাধারণ Approve-এর মতোই পাঠানো হয় (একই route, একই অধিকার যাচাই; Bill Claim card-এ দেখানো Approved Amount-এ, একক Approve-এর মতো যাচাই করে)। যেটা হয় না, সেটা কারণসহ জানায় আর তালিকায় থেকে যায়। যেগুলো আগে একটা form চায় — গাড়ি বরাদ্দ, Asset fulfil, Conveyance disburse (voucher) — সেগুলোতে টিক থাকে না। Reject একসাথে হয় না। বাকি জায়গায় প্রতিটা আবেদনের পাশে **Details** বোতাম থাকে: Approve Application-এর History, Dashboard-এর Pending Approvals card, উপরের approvals bell, ফোনের Approve পাতা, Admin Panel → Approvals আর Admin Dashboard-এর "Stuck for 3+ days"। চাপলে liquid-glass popup (`src/components/RequestDetails.tsx`) — কে চেয়েছেন (Employee ID, পদ, Department, Branch, কবে), আবেদনের সব ঘর, সারির টেবিল (Bill Claim-এর bill, Asset-এর item, HR action-এর আগে → পরে, Exit clearance-এর সব department), সংযুক্ত ফাইল, check in / out-এর জায়গা (Google Maps), আর approval কতদূর (কোন Layer-এ কে কী করেছেন, মন্তব্য, এখন কার অপেক্ষায়)। ছুটিতে ঐ বছরে একই ধরনের আগে approve হওয়া দিনও, Loan / Advance-এ আগের approve হওয়া loan। ধরন: Bill Claim, Attendance Correction, Leave (Reliever / সরাসরি approver সহ), Asset, Vehicle, Mobile limit, Loan / Advance, Check In/Out, Movement, HR action, Exit clearance। Data: `GET /api/approval-details?type=&id=`, ফাইল `GET /api/approval-details/file` (`ApprovalDetailsRoutes.ts`)। HR Action ও HR-এর খোলা Exit যাঁর সম্পর্কে তিনি খুলতে পারেন না; শুধু Approvals module থাকলেও না (HR Operations / Exit / Offboarding লাগে); HR Action-এর বেতন "See salary amounts" ছাড়া (chain-এর বাইরের লোকের কাছে) `*****`।

## ১২. PEPM: প্রকল্পের MPR চক্র

```mermaid
flowchart LR
  P["প্রজেক্ট ব্যবহারকারী<br/>MPR সারি (entries) তোলে<br/>Job ও Budget-এর মধ্যে"] --> SB["Budget Submission<br/>'শেষ' চিহ্ন"]
  SB --> RPT["Purchase: MPR Entries রিপোর্ট<br/>ফিল্টার → টিক → 'Send to Dispatch'"]
  RPT --> DM["Dispatch Material<br/>সরবরাহকারী, রেট, P.O., challan<br/>(স্ক্রিনে বা Excel আপলোডে)"]
  DM --> OW["On the way"]
  OW --> RC["Project: Material Receive<br/>পুরো/আংশিক গ্রহণ"]
  RC -. ফেরত নেওয়া .-> P
  BI["Budget Excel import<br/>→ খসড়া notice"] --> P
```

অনুমতি: Reports মডিউলের layer `dispatch_material`, `dispatch_all` (দুটোই 🔒)। Receive-এর সুইচ `can_receive_material`। ফাইল: `EntriesRoutes.ts`, `MprDispatchRoutes.ts`, `BudgetImportRoutes.ts`।

**প্রজেক্ট team (`PepmTeam.ts`):** একটা প্রজেক্টের permission (Admin Panel → Users → Manage Projects, `user_project_permissions`) যাদের দেওয়া, তারাই ঐ প্রজেক্টের team — আলাদা কোনো সুইচ নেই। আগে এক প্রজেক্ট account থেকে দুই-তিনজন যেভাবে কাজ করত, এখন প্রত্যেকে নিজের login-এ ঠিক সেভাবেই:
- **দেখা ও বদলানো:** Self Service-এর PEPM পাতায় (Entry, Jobs, Entry Details, Job Edit, My MPR in Dispatch) প্রত্যেকে নিজের প্রজেক্টের **সবার** entry দেখে আর আগের নিয়মে edit / split / Add MPR / delete করে (Final Submit-এর আগে পুরো edit, পরে শুধু Delivery Date আর Job Edit অনুমোদন; Edit Delivery Date ও Job Edit প্রতি জনের নিজের অনুমতি)। প্রতিটা সারিতে "by নাম" — কে দিয়েছে (`entries.created_by`)। অন্য প্রজেক্টের কিছু নয়। Admin / Superadmin নিজের দেওয়া entry-ও দেখে।
- **Final Submit:** team-এর একজন Budget Final Submit করলে তার সব প্রজেক্টে ঐ Budget পুরো team-এর জন্য আটকে যায় (`budget_project_locks`, প্রতি Budget + প্রজেক্ট একটা সারি; `budget_submissions`-এ কে করেছে থাকে); Job Final Submit পুরো team-এর জন্য ঐ Job আটকায়। entry মুছে প্রজেক্টে কিছু না থাকলে আটকানো নিজে খুলে যায়; Admin → Data Import → Submissions-এর Unlock ঐ submit-এর সব প্রজেক্ট খুলে দেয়।
- **Job No:** প্রতি প্রজেক্ট (Budget-এর ভেতরে) একটা ধারা — team-এর কেউ একই নম্বর পায় না (`GET /api/jobs/next-no?project_id=`)।
- **MPR No ও Qty:** team-এর কেউ একটা MPR No নিলে team-এর যে কেউ তার বাকি Qty নিতে পারে; অন্য প্রজেক্টের জন্য বন্ধ। Qty-র সীমা পুরো team মিলিয়ে।
- **Transfer:** প্রজেক্ট তুলে নিলে ঐ প্রজেক্টের কোনো entry আর দেখা বা বদলানো যায় না (নিজের দেওয়াগুলোও না); নতুন জনকে প্রজেক্ট দিলেই সব পুরনো entry পায়। entry কোথাও সরে না।
- **আগের ডাটা:** চালু হওয়ার সময় একবার আগের প্রতিটা Budget Final Submit তার entry-র প্রজেক্টগুলোতে আটকানো হিসেবে লেখা হয় (`ensurePepmTeamSchema`) — আগে যা আটকানো ছিল ঠিক তাই থাকে।
- **Budget-এর প্রজেক্টের নাম (১৯ নভেম্বর):** Budget-এর সারিতে প্রজেক্ট লেখা থাকে নাম হিসেবে (`budget_items.project_name`), Projects-এর সাথে নাম মিলিয়ে চলে। তাই (১) Admin Panel → Projects-এ নাম বদলালে Budget-এর সব সারিতেও নাম বদলায় (`PUT /api/projects/:id` → `budget_rows_renamed`); (২) Budget Excel import-এ Projects-এ নেই এমন নাম (বানান ভুল, ছোট নাম) থাকলে কিছু save না করে import থামে (409, `needs_project_match`), তালিকায় প্রতিটা নাম, কয়টা সারি আর মিলে যায় এমন প্রজেক্ট দেখায় (`ProjectMatchPopup.tsx`); Admin প্রতিটার প্রজেক্ট বাছেন — বা "new" দিয়ে নতুন প্রজেক্ট — আর import আবার চলে (`project_map`), সারিগুলো প্রজেক্টের নিজের বানানে save হয়। আগে অজানা নাম নিঃশব্দে নতুন প্রজেক্ট হয়ে যেত।
- **Entry sharing (১৯ নভেম্বর):** প্রতিটা প্রজেক্টের নিজের নিয়ম — Admin Panel → Projects → Add / Edit → **Entry sharing** (`projects.entry_scope`, `ProjectEntrySharing.tsx`; বদলাতে Projects module-এর Edit layer)।
  - **Team** (default, আগের মতো): প্রজেক্টের সবাই সব entry দেখে ও বদলায়।
  - **Own entries only:** প্রত্যেকে শুধু নিজের দেওয়া entry দেখে ও বদলায়; Final Submit শুধু নিজেরগুলো আটকায়।
  - **By home project** (যেমন Central Inventory, যেটা সবাইকে দেওয়া): entry দেওয়ার সময় "For (your project)" — যে দিচ্ছে তার নিজের অন্য (By home project নয় এমন) প্রজেক্ট (`entries.for_project_id`, `EntryForField.tsx`, `GET /api/entries/for-options`)। একটা থাকলে নিজে বসে, কয়েকটা থাকলে বাছতে হয়, একটাও না থাকলে খালি — তখন শুধু সে নিজে দেখে। entry দেখে ও বদলায় যে দিয়েছে আর For-প্রজেক্টের team; অন্য team-এর নয়। Job-এ পরে যোগ হওয়া সারি, split আর Job Edit-এর নতুন সারি Job-এর For পায়। For একবার বসলে পরে transfer হলেও বদলায় না।
  - **Final Submit, MPR No:** lock আর MPR No-র মালিকানা এখন (Budget, প্রজেক্ট, "share key") ধরে — Team = পুরো প্রজেক্ট, Own = একজন, By home project = For-এর team (`budget_project_locks.share_key`)। তাই Anamika team-এর Final Submit Central Inventory-তে শুধু Anamika-র অংশ আটকায়, Rupayan-এরটা খোলা থাকে। Item-এর বাকি Qty আগের মতো প্রজেক্ট ধরে (একটা মোট)।
  - **পুরনো entry:** By home project করলে আগের entry-গুলো যে দিয়েছে তার একটাই প্রজেক্ট থাকলে সেটা For পায়; কয়েকটা থাকলে Edit পাতায় মানুষ ধরে তালিকা আসে, Admin "Set For" দিয়ে বাছেন (`GET /api/projects/:id/for-gaps`, `POST /api/projects/:id/for-fill`)।
  - **Team বানানো:** আলাদা জায়গা নেই — Admin Panel → Users → নাম → Access → Projects (Budget / Jobs / MPR)-এ টিক (`ProjectAccessPopup.tsx`): টিক দেওয়া প্রজেক্ট উপরে, প্রতিটার নিচে team-এর বাকিদের নাম আর ঐ প্রজেক্টে সে কী দেখবে; প্রজেক্টের পাশে Entry sharing chip।
  - Reports (`?scope=all`, Reports Read layer) আগের মতো সব দেখে, entry-তে For-এর নামসহ; Entry Details-এ "For Anamika" লেখা থাকে।

**অন্য প্রজেক্ট / সবার entry:** অন্যের entry (team-এর বাইরে) দেখা যায় শুধু Admin Panel → PEPM Reports-এ (`?scope=all`), Reports module-এর Read layer থাকলে (Superadmin সবসময়)। team-এর বাইরের entry-তে Self Service-এর edit, split, Add MPR আর delete শুধু Reports-এর Edit (`edit_add`) বা Delete (`delete_trash`) layer থাকলে — শুধু Admin role হলে চলে না। Admin Panel-এর Reports নিজের API দিয়ে (`/api/reports/entries/:id`) একই layer-এ edit / delete করে।

**Job Edit অনুমোদন:** Final Submit হয়ে যাওয়া Job-এ `can_job_edit` থাকা ব্যবহারকারী নতুন Job, Add MPR বা Delete MPR চাইলে সেটা সরাসরি হয় না, `job_edit_requests`-এ জমা থাকে। PEPM Manage → MPR Edit Log → Job Edit Approvals থেকে Approve/Reject (মডিউল `editlog`)। Details-এ দেখায় কী বদলাবে: মোছার সারির সব তথ্য (dispatch/receive হয়ে থাকলে সতর্কতা), যোগ হওয়া সারির Budget Qty আগে → পরে, আর Job-এর সব MPR সারি, বদলটা জায়গামতো চিহ্নিত (`GET /api/job-edits/:id/context`, একই `editlog` gate)। কয়েকটা অনুরোধ টিক দিয়ে একসাথে Approve/Reject করা যায় (প্রতিটা একই `POST /api/job-edits/:id/act` দিয়ে যায়; যেটা আর approve করা যায় না সেটা জানানো হয়, বাকিগুলো হয়ে যায়)।

---

## PEPM: Delivery Date-এর নোটিশ — Material conditions

Admin Panel → PEPM Manage → Data Import → **Condition Set**-এ দুটো tab: **New Job Entry & Job Edit rules** (আগের মতো Global / Project / Budget) আর নতুন **Material conditions** (`src/components/MaterialConditionsPanel.tsx`, `MaterialConditionsRoutes.ts`)। অনুমতি Condition Set-এর মতোই: Admin + `imports` module (UI ও API দুই জায়গাতেই)।

- **New condition:** নাম (যেমন "Sand"), Budget import-এর **Description of Material** থেকে লিখে খুঁজে tick দিয়ে material বাছা (unit, কয়টা Budget-এ আছে, আগে কোনো condition-এ থাকলে সেটা দেখায়), minimum days' notice, কোথায় খাটবে (New Job Entry / Add MPR, Job Edit) আর Admins too। চালু/বন্ধ, Edit, Delete (`confirmDialog`)।
- **এক material, এক condition:** অন্য condition-এ বাছলে সেখানে চলে যায়; material ফাঁকা হয়ে যাওয়া condition মুছে যায়। নাম মেলানো হয় ছোট-বড় হাতের অক্ষর ও ফাঁকা জায়গা বাদ দিয়ে (`material_key`)।
- **Auto-group materials:** কোনো condition-এ নেই এমন material-এর নামের শব্দ দেখে দল প্রস্তাব করে (Tiles & stone finishing, Stone chips, Sand, Cement, MS Rod / steel, Bricks & blocks, Pipes & fittings, Sanitary, Electrical, Paint & chemicals, Glass & aluminium, Wood & board; বাকিগুলোর প্রথম শব্দ মিললে সেটাও এক দল)। নাম, material, দিন বদলে **Create** / **Create all**। নতুন Budget import-এর material কোনো condition-এর মতো দেখালে "N new material(s) look like Sand — Add to Sand" দেখায় — নিজে থেকে কিছু যোগ করে না।
- **কোন নিয়ম খাটে:** একটা item-এর Delivery Date-এর জন্য Global / Project / Budget নিয়ম আর তার material-এর condition — যেটায় **বেশি দিন** লাগে সেটাই (`deliveryDateConditions.ts` `leadTimeProblem` / `materialRules`)। Server-এ যাচাই: New Job Entry, Add MPR, Job Edit (`EntriesRoutes.ts`), আর ফেরত নেওয়া entry-র নতুন Delivery Date (`MprDispatchRoutes.ts`)। Date picker-এ প্রতিটা item-এর জন্য আগের তারিখগুলো বন্ধ থাকে (`useDeliveryLeadTime` `earliestFor`, `GET /api/delivery-date-conditions/effective`-এর `materials`)। ভুল তারিখে বার্তা: "Kitchen Granite" needs at least 10 day(s) notice (Tiles & stone finishing) — the earliest allowed date is …।
- টেবিল: `delivery_material_conditions`, `delivery_material_condition_items` (company group অনুযায়ী আলাদা, `companyScope.ts` GROUP_TABLES)।

## Dashboard-এর উপরের অংশ (কম্পিউটারে)

"Welcome back!"-এর বদলে (`DashboardGreeting.tsx`): ক্যালেন্ডারের পাতায় আজকের তারিখ, সময় অনুযায়ী শুভেচ্ছা, একটাই সার্চ বক্স (Ctrl K) — Pages (sidebar-এর নিজের মেনু, তাই যার যে পেজ খোলার অনুমতি নেই তা আসে না; `src/lib/navRegistry.ts`), People (Employee Directory, যা সবাই আগে থেকেই দেখে) আর "Waiting for you" (নিজের Approve Application তালিকা)। পাশে Check in (My Attendance কার্ডে নিয়ে যায়, check-in থাকলে Check out), + মেনুতে দ্রুত কাজ (Apply leave, New MPR entry, Book a ride, Conveyance claim, Request to HR — যার যেটা আছে)। নিচে আজকের চিপ: check-in হয়েছে কিনা ও কখন (`GET /api/attendance/today-summary` — শুধু নিজের সময়), কয়টা অনুমোদন অপেক্ষায়, কয়টা কাজের শেষ দিন আজ বা পেরিয়েছে।

**Dashboard ক্যালেন্ডার, নিজের হাজিরা (১৭ নভেম্বর):** `HolidayCalendarWidget.tsx`-এ নিজের প্রতিটি দিন হাজিরার নীতি অনুযায়ী রঙে: **Present** সবুজ, **Absent** লাল, **Delay** হলুদ, **Extreme Delay** মেরুন (ঘর ভরা), Leave গোলাপি (Pending শুধু বৃত্ত); Weekend / Holiday নিজের রঙে থাকে। `GET /api/calendar-attendance` (`PayrollRoutes.ts`) আগের মতো Delay / Extreme (payroll-এর late policy, waiver সহ) আর Leave দেয়, তার সাথে এখন শুধু **নিজের** Present / Absent — Employee 360-এর দিনভিত্তিক হিসাব থেকে (`computeAttendanceDays`: office machine, Check In/Out, Site Attendance, approved leave, holiday, Duty Roster)। একদিনে একটাই চিহ্ন: Leave > Delay / Extreme > Present / Absent। Absent শুধু গতকাল পর্যন্ত, আর শুধু সেই মাসে (ক্যালেন্ডারের পাতায়) কোনো হাজিরা থাকলে — যাঁর হাজিরা কোথাও ওঠে না তাঁকে প্রতিদিন Absent দেখায় না (payroll-ও তাঁকে উপস্থিত ধরে)। অন্যদের দিন আগের মতো শুধু Leave (মুখের ছবি)। ফিল্টারে Present / Absent যোগ হয়েছে। নতুন permission নেই — প্রত্যেকে শুধু নিজেরটা দেখেন।

## Monthly Attendance Report → Department Summary

Admin Panel → Monthly Attendance Report-এর তৃতীয় ট্যাব **Department Summary** (Attendance Reports module-এর layer `dept_summary`; সাধারণ পড়া, তাই layer না রাখা অ্যাকাউন্ট ডিফল্টে পায়; Superadmin সবসময়)।

- **One day:** বাছা দিনে প্রতি department-এ কতজন Present, Absent, Leave, Delay, Extreme Delay। **Whole month:** মাসের প্রতিটি দিন যোগ করে (person-days), আজ পর্যন্ত।
- **Superadmin-এর হাজিরা (১৭ নভেম্বর):** Monthly আর Daily Attendance Report (`AttendanceRoutes.ts`) আগে শুধু `user` / `admin` login নিত, তাই কর্মী হলেও Superadmin-এর হাজিরা আসত না। এখন যে Superadmin login-এর সাথে Employee record যুক্ত (`all_employees.user_id`), তিনি সবার মতো রিপোর্টে আছেন; Employee record ছাড়া Superadmin (system account) আগের মতো বাদ। রিপোর্টের কর্মী বাছাইয়ের তালিকা আগে থেকেই এই নিয়মে চলত (Employee ID থাকলে Superadmin দেখায়)। একই login-এ একাধিক Employee record যুক্ত থাকলে (যেমন merge-এর পর বন্ধ করা পুরনো কপি) যেকোনো একটা চালু থাকলেই login চালু ধরা হয়, Department চালু record-এর — আগে বন্ধ কপিটা থাকলে login "inactive" হয়ে রিপোর্ট থেকে বাদ পড়ত, যদিও Timesheet / ছুটি দেখাত। রিপোর্ট শুধু যে company-তে কাজ চলছে তার কর্মী দেখায়; অন্য company-র কর্মী (Superadmin হলেও) সেই company-তে গিয়ে দেখা যায়।
- Present / Absent / Leave আসে Monthly report-এর একই হিসাব থেকে (`computeMonthlyReport`: Weekend/Holiday, Duty Roster, approved leave, joining date); Delay / Extreme Delay payroll-এর late policy থেকে (`computeLateDatesByEmployee`, salary month অনুযায়ী)। Delay-এর দিনও Present-এ গোনা। Attendance % = (Present + Leave) ÷ working days। শুধু Active কর্মী।
- Filter: Departments (একাধিক), Project। Department সীমা থাকা Admin শুধু নিজের department দেখেন।
- যেকোনো সংখ্যায় চাপলে কারা — দিনে কে কখন ঢুকেছে বা কোন ছুটি, মাসে কার কত দিন। PDF (department টেবিল) ও Excel (Summary + People শিট)।
- API: `GET /api/attendance/report/department-summary?mode=day&date=` বা `mode=month&year=&month=` (`PayrollRoutes.ts`)।

## Monthly Attendance Report → Custom Report (Attendance Report Builder)

Admin Panel → Monthly Attendance Report-এর চতুর্থ ট্যাব **Custom Report** (Attendance Reports module-এর layer `custom_report`; একই হাজিরার ডাটা পড়া, তাই layer না রাখা অ্যাকাউন্ট ডিফল্টে পায়; layer বাছা থাকলে টিক না দিলে পায় না; Superadmin সবসময়)। HR-এর যেকোনো প্রশ্ন — "৯:০৫-এর পরে কে এসেছে", "৬টার আগে কে বের হয়েছে", "এ মাসে ৩ বারের বেশি দেরি কার", "check-out দেয়নি কারা", "৮ ঘণ্টার কম কাজ" — কলাম ধরে শর্ত দিয়ে।

**নামের নিচে Designation (৩০ নভেম্বর):** Detail-এ Name কলামে নামের নিচে দ্বিতীয় লাইনে পদবি — পর্দায় ছোট ধূসর লেখায়, PDF-এ দুই লাইনে, Excel-এ "নাম — পদবি"। Designation আলাদা কলাম হিসেবে বাছা থাকলে নামের সাথে আর দেখায় না।

- **প্রতিটি সারি = এক কর্মীর এক দিন** (`attendanceCustomRows`, `PayrollRoutes.ts`): তারিখ, বার, নাম, Employee ID, পদ, Department, Status (Present / Absent / Leave / Holiday / Weekend / Off), In, Out, কাজের ঘণ্টা, Late (On time / Delay / Extreme), কত মিনিট দেরি, কত মিনিট আগে বের, overtime মিনিট, check-out নেই, Shift ও তার শুরু-শেষ, Source (Remote / Office), Project, ছুটির ধরন, Holiday। Present / Absent / Leave আসে `computeMonthlyReport` থেকে, Delay / Extreme payroll-এর late policy থেকে (`computeLateDatesByEmployee`), শিফট Duty Roster থেকে; roster-এ শিফট না থাকলে late policy-র শুরু আর "Office ends" (ডিফল্ট ১৮:০০)। Roster-এর Off day / Weekend / Holiday-তে কাজ করলে দেরি বা আগে বের ধরা হয় না, পুরো কাজের সময় overtime।
- **শর্ত:** যেকোনো কলাম + অপারেটর (আগে / পরে / মধ্যে, =, ≥, <, এর মধ্যে, আছে / নেই…); সব শর্ত মিলবে (all) বা যেকোনো একটা (any)।
- **দেখাবে:** বিস্তারিত (প্রতিদিন) বা সারাংশ — কর্মী / Department / পদ / দিন / বার অনুযায়ী ভাগ; প্রতিটি দলে কর্মী, দিন, Present, Absent, Leave, Late, Extreme, check-out নেই, আগে বের, overtime দিন ও ঘণ্টা, গড় In / Out / ঘণ্টা, Attendance %। "শুধু যেখানে" (যেমন Late ≥ ৩) আর বেশি থেকে কম সাজানো।
- এক ক্লিকের তৈরি প্রশ্ন (chip), Period (আজ, গতকাল, এ সপ্তাহ, এ মাস, গত মাস, নিজের তারিখ — সর্বোচ্চ ৯২ দিন), Departments (একাধিক), Employee (`SearchSelect` — নাম · ID · পদ · Department), কলাম বাছাই, PDF ও Excel।
- Department সীমা থাকা Admin শুধু নিজের department-এর সারি পান (অন্য department চাইলেও খালি), কর্মী বাছাইয়ের তালিকাতেও শুধু তাঁরা।
- API: `POST /api/attendance/report/custom`, `GET /api/attendance/report/custom/people` (`PayrollRoutes.ts`, `requireAdmin` + layer `custom_report`)।
- **AI Assistant:** একই প্রশ্ন লিখে বা বলে করা যায় — "আজ ৯:০৫-এর পরে কে কে এসেছে", "২৮ অক্টোবর ৬টার আগে কে বের হয়েছে", "এ মাসে ৩ বারের বেশি late কারা", "গত মাসে check out দেয়নি কারা", "এ সপ্তাহে ৮ ঘণ্টার কম কাজ", "অক্টোবরের late department wise", "Finance department-এর absent"। Local bot নিজে সময় (বের হওয়ার ১–৮টা মানে সন্ধ্যা), তারিখ / সপ্তাহ / মাস, শর্ত আর ভাগ বোঝে (`parseAttendanceQuestion`), টুল `attendance_custom_report` একই API ডাকে প্রশ্নকারীর token দিয়ে — তাই layer না থাকলে "অনুমতি নেই", department সীমা থাকলে শুধু সেই department। উত্তরের সাথে PDF / Excel।

## Management Dashboard (পুরো কোম্পানি, এক মাস)

Admin Panel → **Management Dashboard** (মডিউল `management_dashboard`; Module Access-এ যাকে দেওয়া হয় সে-ই দেখে, Superadmin সবসময়)। একটা read-only API (`GET /api/management-dashboard?month=YYYY-MM&departments=…`, `ManagementDashboardRoutes.ts`) চালু টেবিলগুলো থেকে হিসাব করে, নিজের কোনো টেবিল নেই। মাস আর Department (একাধিক) বাছা যায়, সব সংখ্যা আগের মাসের সাথে তুলনাসহ:

- **কোন অংশ কে দেখে (Module Access layer):** পাতার প্রতিটা অংশের নিজের টিক — People (Headcount, joined / left, Workforce), Attendance & on leave today, Money (Salary cost, Money out — শুধু টিক দিলে; কোনো layer save না থাকলেও পায় না), Approvals, Projects (PEPM) & Targets, Recruitment pipeline, Fleet & assets, Calendar। Calendar হলো User Dashboard-এর একই calendar (ছুটি / weekend, আর কার হাজিরা ও ছুটি দেখা যায় তা দেখনেওয়ালার নিজের role অনুযায়ী — `GET /api/calendar-attendance`)। যেটা দেওয়া নেই সেটা server উত্তরেই পাঠায় না (`sections` তালিকা), পাতা আর "Needs attention"-এও আসে না; AI Assistant-ও শুধু দেওয়া অংশের সংখ্যা বলে। কোনো layer save না থাকা পুরনো account Money বাদে সব পায়। Superadmin সব।

- **উপরের ৬টা সংখ্যা:** Headcount (সক্রিয় কর্মী), Attendance (Monthly Attendance report-এর একই হিসাব — office punch + remote + site + approved leave, roster ও late policy মেনে), Salary cost (Payroll-এর net, মাস run না হলে "Not run yet"), আজ ছুটিতে, অনুমোদনের অপেক্ষায় (৩+ দিন আটকে), Targets (task-এর weight ধরে অগ্রগতি)।
- **কার্ড:** যোগদান/প্রস্থান (৬ মাস; প্রস্থান = বাতিল নয় এমন exit-এর last working day), department-ভিত্তিক হাজিরা, মাসের খরচ (donut: বেতন, লোন/অগ্রিম, disbursed conveyance, মোবাইল বিল), অনুমোদন কত দ্রুত (ধরন অনুযায়ী অপেক্ষায় আর গড় দিন), PEPM প্রজেক্টে এ মাসের MPR মূল্য ও পথে/পৌঁছানো মাল, department-ভিত্তিক টার্গেট, Workforce, Recruitment pipeline, গাড়ি ও সম্পদ।
- **Needs attention:** নিয়ম দিয়ে তৈরি — ৩+ দিন আটকে থাকা অনুমোদন, ১০%+ দেরিতে আসা department, আগের মাসের চেয়ে ৩ pt-এর বেশি হাজিরা কমা, deadline পেরোনো টার্গেট, ৫%-এর বেশি বেতন বৃদ্ধি, চলমান resignation, খোলা grievance।
- যেকোনো কার্ড বা সারিতে চাপলে ডান থেকে বিস্তারিত প্যানেল খোলে (department বা ব্যক্তি অনুযায়ী ভাঙা), সেখান থেকে Excel-এ export।
- **মূল পাতায় যাওয়া:** প্রতিটি বিস্তারিত প্যানেলে, আর Workforce, Recruitment pipeline ও Fleet and assets কার্ডে, যে পাতা থেকে সংখ্যাগুলো আসে তার "Open … ↗" বোতাম আছে। চাপলে সেই পাতা **নতুন tab-এ** খোলে। Headcount খোলে Employees, Attendance খোলে Monthly Attendance Report / Office Attendance, Salary খোলে Payroll, On leave খোলে Leave Applications, Approvals খোলে Approvals, Targets খোলে Target Reports, Money out খোলে Payroll / Disbursement / Bill Claim, Projects খোলে MPR / PEPM Reports, আর Recruitment ও Vehicle / Asset Management। বোতাম শুধু সেই পাতার জন্য দেখায় যেটা ওই account খুলতে পারে (মেনুর একই যাচাই, `AdminPanel` `pageLink`)। Dashboard দেখার অনুমতি থাকলেও অন্য পাতার অনুমতি আপনা থেকে আসে না। মোবাইল অ্যাপে নতুন tab নেই, তাই সেখানে পাতাটা একই জায়গায় খোলে।

## HR Data Import: কে Excel থেকে ডাটা ঢোকাতে পারে

Admin Panel → **HR Data Import** নিজস্ব মডিউল (`data_import`)। Employees, Leave বা Attendance মডিউল থাকা মানে শুধু দেখা/কাজ করা — Excel থেকে ঢোকানো নয়।

- Module Access → HR Data Import চালু করে প্রতিটি ধরনের জন্য আলাদা টিক: Import Employee Details, Leave, Check In/Out, Bill Claims, Remote Attendance, Office Attendance। সব শুরুতে বন্ধ।
- একটা ধরন দেখা ও import করা যায় তখনই যখন ডাটার নিজের মডিউল **এবং** সেই টিক দুটোই আছে (`GET /api/data-import/kinds`, `POST /api/data-import/:kind` — না থাকলে 403)।
- বেতন (Salary Setup bulk upload) আগের মতো Payroll layer `salary_bulk_upload` দিয়ে।
- যাঁরা আগে শুধু মডিউল থাকায় import করতেন, তাঁদের নতুন টিক দিতে হবে।
- Employee Details-এ Blood Group মিলিয়ে নেওয়া হয় (`b +ve` → B+, `AB(-)` → AB-); `Not Defined`-এর মতো অন্য কিছু ফাঁকা রাখা হয়, ফলাফলে লেখা থাকে। Gender, NID, Marital Status ইত্যাদি কলামের মাপের বেশি লম্বা হলে কেটে রাখা হয়, যাতে preview পাস করা লাইন Import-এ ডাটাবেস error না দেয়।
- Employee Details-এ **Job Base** মানে চাকরির ধরন — শুধু Permanent, Probation, Contractual বা Intern (Edit Employee-এর তালিকা; `Confirmed` → Permanent, `Contract` → Contractual, `Internship` → Intern পড়ে নেয়)। "Head Office" / "Project"-এর মতো জায়গার নাম নেয় না — preview-তে লেখা আসে আর আগের মান বদলায় না; জায়গা থাকে Division / Branch-এ (`jobBaseOf`, `DataImportRoutes.ts`)। HR Operations-এর কর্মী তালিকায় Service Details-এ status না থাকলে Job Base দেখে (Permanent → Confirmed, Probation → On Probation, Contractual → Contractual), না জানলে ফাঁকা — আগের মতো সবাইকে "On Probation" নয় (`fallbackServiceStatus`)।

- **মোছা employee আবার import:** Employee ID-ই কর্মীর Login ID। employee record মুছে login (user) রেখে দিলে সেই ID দিয়ে আবার import করলে আগে প্রতিটা সারি আটকাত ("already the Login ID of …")। এখন নতুন employee-র Employee ID যদি এমন কোনো login-এর Login ID (username / email) হয় যার কোনো employee record নেই, আর নাম মোটামুটি মেলে (Md. / Mohammad / Mst.-এর মতো শব্দ বাদে অন্তত একটা শব্দ এক), তাহলে employee তৈরি হয়ে সেই login-এর সাথেই যুক্ত হয় (`all_employees.user_id`)। Preview-তে লেখা থাকে "linked to the existing login of …"। নাম একদম না মিললে সারিটা কারণসহ আটকায়, যাতে ভুল মানুষের login-এ যুক্ত না হয়। একটা login একবারই যুক্ত হয়; Login ID / Password কলাম তখন উপেক্ষা হয়। আগেই import হয়ে গেছে কিন্তু login-এ যুক্ত নয় (`user_id` ফাঁকা) এমন employee-ও আবার import করলে একই নিয়মে সেই login-এ যুক্ত হয় ("Login linked")। যার কোনো পুরনো login নেই, Login ID / Password কলাম দিলে তার নতুন login তৈরি হয়। **Edit Employee-এ import করা মান:** Department / Branch-এর নাম Admin Panel → Departments / Branches-এ হুবহু (অক্ষর-সংখ্যা, ছোট-বড় হাতের পার্থক্য বাদে) থাকলে form নিজেই সেটা বেছে নেয়; না থাকলে নিচে হলুদে "On file: … — not in …" দেখায়, আর Save করলে সেই লেখা থেকে যায় (আগে মুছে যেত)। Job Status / Job Base-এর মতো তালিকার বাইরের মান (যেমন PiHR-এর Job Base "Project" / "Head Office") তালিকায় যোগ হয়ে দেখায়। Edit Employee-এর সব তারিখ dd-mmm-yyyy-তে দেখায় (`DateInput.tsx`, যেমন 02-Mar-1970): হাতে লেখা যায় (02-Mar-1970, 2 mar 1970, 02/03/1970, 1970-03-02) বা পাশের ক্যালেন্ডার চিহ্নে ফোন / browser-এর নিজের date picker; ভেতরে আগের মতোই YYYY-MM-DD। Employee Info-র অফিসের নম্বরের নাম "Contact No.", আর ব্যক্তিগত মোবাইল / email / ঠিকানার tab "Personal Contact"। **Login-এর automatic জোড়া:** যে employee-র login নেই আর তার Employee ID হুবহু কোনো জোড়াহীন সাধারণ login-এর username (Login ID), তারা নিজে থেকে জুড়ে যায় — server চালু হলে, Employees তালিকা বা Employee Tracking খুললে, নতুন employee বা Employee ID save করলে, আর import-এ (নাম না মিললেও)। New Employee-তে এমন ID দিলে "already the Login ID" আর আসে না, employee সেই login-এ যুক্ত হয় ("Also create a login account" চাপা থাকলে সেটা ছেড়ে দিতে বলে)। Admin / Superadmin-এর login, আর একই Employee ID দুই employee-তে থাকলে, নিজে থেকে নয়। **Unlinked logins** (Employees পাতার উপরে): যেসব login কোনো employee record-এর সাথে যুক্ত নয় (Employee Tracking-এ "No employee record"; যেমন employee মুছে আবার import করার পর, login-এর username Employee ID না হলে), তাদের তালিকা। প্রতিটার পাশে সম্ভাব্য employee আগে থেকে বাছা থাকে (`GET /api/employees/link-suggestions`): একই email, Employee ID = username, বা একই নাম (Md. / Mohammad / Mst. আর বিরামচিহ্ন বাদে) — শুধু যখন দুই দিকেই একটাই প্রার্থী। বদলানো যায় (type করে খোঁজা), তারপর Link বা "Link all picked" (নিশ্চিত করার পর) আগের `PUT /api/employees/:id/link-user` দিয়েই যুক্ত করে। Employees module লাগে, Link Existing-এর মতোই; Superadmin-এর account শুধু Superadmin দেখে। Employees তালিকায় "Duty Location / Branch" কলাম: যুক্ত Branch-এর নাম আর পাশে Project / Head Office (Branch-এর ধরন অনুযায়ী); Branches-এ নেই এমন import করা লেখা থাকলে সেটাই দেখায়। উপরের search branch-এর নাম দিয়েও খোঁজে। শুধু সাধারণ (`user`) login, এই group-এর — Admin বা Superadmin-এর login import দিয়ে কখনো কোনো employee record-এ যুক্ত হয় না (আগের মতো "already the Login ID of …" বলে আটকায়); দরকারে Users থেকে হাতে করতে হয়।


- **Import history ও attendance import-এর কারণ (১৪ নভেম্বর):** প্রতিটা আসল import (Check rows নয়) `data_import_runs`-এ থাকে — কোন import, কোন ফাইল, কে, কখন, কারণ, কত সারি যোগ / বদল / বাদ / ভুল, আর প্রতিটা সারির ফল (৫০০০ সারি পর্যন্ত)। HR Data Import পাতায় বেছে নেওয়া import-এর নিচে **Import history**: প্রতিটা import-এর "Rows" চাপলে সারির ফল, Excel-এ নামানো যায়। শুধু সেই import-গুলো দেখায় যা এই account চালাতে পারে (`GET /api/data-import/runs`, `/runs/:id`)। **Attendance import** (Check In / Check Out আর Attendance (Office In / Out)) করতে **কারণ লেখা বাধ্যতামূলক** — পাতায় "Reason for this attendance import *", না লিখলে Import বোতাম বন্ধ, আর server-ও (`REASON_KINDS`) কারণ ছাড়া নেয় না; Check In / Check Out-এ সারির নিজের Remarks না থাকলে হাজিরার remarks-এ "Imported: <কারণ>" বসে। অনেক ফাইল একসাথে import করলেও একই কারণ সব ফাইলে যায়, প্রতিটা ফাইল আলাদা log।
## ১৩. যোগাযোগ: Notice, Chat, Mail, Alerts

| ব্যবস্থা | কীভাবে চলে |
|---|---|
| **Notice** | Admin HTML লেখে → সার্ভার `NoticeSafety.ts` দিয়ে পরিষ্কার করে → টার্গেট (সবাই বা নির্দিষ্ট ব্যক্তি, `notice_targets`) → লগইনের পর popup ও Notice board |
| **Chat** | Socket.IO; রুম, ব্যক্তিগত মেসেজ; edit (১৫ মিনিট), unsend, forward, pin, reaction; ফাইল ডাটাবেসে। Module Access-এর সুইচে চালু। Chat তালিকায় ও মানুষ বাছার ঘরে (New Chat / Group / Community / Add Members) **Department** filter — একাধিক department বাছা যায় (`/api/chat/directory`-র department থেকে); Group-এ "Select all shown" দিয়ে বাছা department-এর সবাইকে একসাথে নেওয়া যায়। **Group / Community info (WhatsApp-এর মতো):** group photo (JPG/PNG/WebP, ৬৪০px-এ ছোট করে, `chat_rooms.avatar_data`), নাম বদল, description (১০০০ অক্ষর), কে ও কবে বানিয়েছে; Group settings (শুধু admin): "Only admins can edit group info" (শুরুতে চালু) ও "Only admins can send messages" (চালু থাকলে member শুধু পড়ে ও react করে, server-ও আটকায় — REST, socket, forward)। প্রত্যেকে নিজের জন্য: **Mute notifications** (৮ ঘণ্টা / ১ সপ্তাহ / সবসময়, `chat_room_settings`; mute থাকলে push যায় না, bell-এর সংখ্যায় গোনা হয় না, তালিকায় 🔕 আর ধূসর সংখ্যা), **Starred messages** (message menu → Star, `chat_starred_messages`; chat-এর info-তে এই chat-এর, তালিকার ⭐ বোতামে সব chat-এর; tap করলে message-এ যায়), **Search** (chat header-এর 🔍, লেখা ও ফাইলের নাম), **Clear chat** (নিজের জন্য সব message লুকায়, starred গুলো থাকে; অন্যরা আগের মতো দেখে)। **Reply / Forward:** message চেপে ধরলে (ফোন) বা ⌄ / right-click (কম্পিউটার) menu-তে; তাছাড়া ফোনে message ডানে টানলে Reply (WhatsApp-এর মতো), আর কম্পিউটারে message-এর পাশে mouse নিলে Reply ও Forward বোতাম — direct ও group দুই chat-এ। "Only admins can send" group-এ member-এর জন্য Reply খোলে না। **System note:** group বানানো, কাউকে যোগ / বাদ, বেরিয়ে যাওয়া, admin বানানো / সরানো, নাম / ছবি / description / setting বদল, link দিয়ে যোগ দেওয়া — chat-এর মাঝে ছোট লেখা (`message_type = 'system'`), unread বা push নয়, menu নেই। **@mention:** group mute করা থাকলেও যাঁকে @ করা হয়েছে তিনি notification পান। **Links ট্যাব:** Media-র পাশে chat-এ পাঠানো সব link। **Disappearing messages:** বন্ধ / ২৪ ঘণ্টা / ৭ দিন / ৯০ দিন — **চালু করতে** নিজের Module Access-এ **Disappearing messages** switch লাগে (`users.can_use_disappearing`, শুরুতে সবার বন্ধ; Superadmin সবসময়), কারণ সেই message ও ফাইল চিরতরে মুছে যায়; switch ছাড়া অপশনটা দেখায় না, server-ও আটকায় (403)। **বন্ধ করা** সবসময় যায়। তার ওপর direct chat-এ দুজনের যেকেউ, group-এ যিনি info বদলাতে পারেন; নতুন message-এ `expires_at` বসে, সময় পেরোলে কারো কাছে দেখায় না, আর background job (প্রতি ৫ মিনিট, এক worker) message ও ফাইল মুছে ফেলে। **Invite link (শুধু group admin):** `…/chat?invite=CODE` — Share / Copy / Reset (পুরোনোটা আর কাজ করে না) / Turn off; Chat আছে এমন যে কেউ link খুললে বা "Join with a link"-এ paste করলে group-এর নাম, সদস্য-সংখ্যা ও description দেখে যোগ দেন (`/api/chat/invite/:code`, `/join`)। |
| **Credence Mail** | নিজস্ব মেইল ক্লায়েন্ট; IMAP/SMTP দিয়ে মেইল সার্ভারের সাথে; পাসওয়ার্ড AES-256-GCM-এ এনক্রিপ্ট; গ্রুপ, ফিল্টার, টেমপ্লেট, নির্ধারিত পাঠানো। Mail খুললেই read: list আর Inbox-এর unread সংখ্যা সাথে সাথে বদলায়, server আগে নিজের ডাটাবেসে লেখে আর মেইল সার্ভারকে (`\Seen` / `\Flagged`) পরে, পেছনে জানায়; ১০ মিনিট পর্যন্ত sync সেই মেইলের read/star মেইল সার্ভারের পুরনো অবস্থা দিয়ে উল্টে দেয় না (`mail_messages.flags_changed_at`)। List-এর উপরে **Unread** বোতাম: শুধু না-পড়া মেইল (যেকোনো folder, `GET /api/mail/messages?unread=1`)। **My folders (১৭ নভেম্বর, Mail-এরই অংশ — Mail-এর অনুমতি থাকলেই আছে, আলাদা সুইচ নেই):** নিজের folder ও sub-folder — **মেইল সার্ভারেই আসল IMAP folder**, তাই Outlook / ফোনের mail app-এও একই folder (subscribe করা থাকে)। বাঁদিকে "Folders": "+ New folder" (নাম + কোথায়), প্রতিটার "⋯" — New sub-folder · Rename (ভেতরের folder সাথে যায়) · Delete (লাল confirm; ভেতরের সব mail সার্ভারে INBOX-এ সরিয়ে তবেই folder মোছে — কোনো mail মোছে না)। Mail সরানো: টিক দিয়ে বা mail খুলে **Move to folder**, বা টেনে এনে folder-এ ফেলা (computer); Delete / Spam / Archive / Inbox-এ ফেরত সার্ভারেও। **Rules:** "Move it to folder" — নতুন mail এলে সার্ভারেও সেই folder-এ সরে। Outlook / ফোনে বানানো folder-ও তালিকায় আসে (৬০ সেকেন্ডে একবার সার্ভারের তালিকা মেলানো, `?refresh=1`-এ সাথে সাথে), folder খুললে সেই folder sync হয়। **Sent / Trash / Spam / Drafts-এর ভেতরের folder** (Roundcube / Outlook-এ যেমন "Sent ▸ Monthly Reports ▸ Zone-1"): সেই system folder tree-তে শিরোনাম হয়ে থাকে (চাপলে Sent নিজেই খোলে, Rename / Delete নেই — শুধু New sub-folder; server-ও আটকায়, `mail_folders.system_role`), ভেতরের folder আগের মতো sync হয়; Sent-এর ভেতরের folder-এ list "To:" দেখায়। Roundcube-এর **Archive** folder-ও এখন সাধারণ folder হিসেবে আসে (Gmail-এর All Mail / Starred-এর মতো virtual folder বাদ)। **পেছনে sync:** যাঁরা online, তাঁদের mailbox-এ প্রতি ৫ মিনিটে এক login-এ প্রতিটা folder-এর অবস্থা (IMAP STATUS — কোনো mail নামে না) জিজ্ঞেস করা হয়; শুধু যেখানে নতুন mail, সেই folder sync হয় (Outlook / server-এর rule-এ সরাসরি folder-এ যাওয়া mail-ও folder না খুলে আসে; কখনো না খোলা folder একবারে ৩টা করে)। folder-এর নতুন mail-এ আলাদা alert নেই, তালিকা নিজে বদলায়। **পুরোনো mail:** প্রতিটা folder (Inbox / Sent / Spam-ও) শুরুতে শেষ ২০০টা নিয়ে আসে; তালিকার শেষে **"Older mail from the server"** চাপলে আগের ১০০টা করে (`POST /api/mail/older {label}`; rule চলে না, alert নেই; "আর কত বাকি" দেখায়)। লম্বা folder নাম কাটা না পড়ে দুই লাইনে আসে। সার্ভারের ধরন নিজে বোঝে: `/`-যুক্ত (`Projects/Gulshan Tower`) বা cPanel-ধরনের `INBOX.` prefix ও `.` (`INBOX.Projects.Gulshan Tower`)। কাজের ধরন: প্রতিটা folder নিজের sync "role" `f:<id>` (`mail_folders`), mail-এর label `Folder:<id>` — তাই sync, read/star, সরানো, মোছা Inbox-এর একই code-এ। API: `GET/POST /api/mail/folders`, `PATCH/DELETE /api/mail/folders/:id`, `POST /api/mail/messages/batch {action:"move", to:"Folder:<id>"}`, `POST /api/mail/sync {folderId}`। |
| **Alerts (বেল)** | সার্ভারে `createAlert()`; অ্যাপে পুশ (Firebase), ওয়েবে Web Push। বেলের popup-এর "Clear all" ও মুছুন শুধু popup থেকে সরায় (`alerts.hidden_in_bell`, `POST /api/alerts/bell-clear`, `/:id/bell-hide`); Alerts পেজে (বেলের "View all") কোনো alert কখনো মোছা যায় না — Clear all বা মুছুন নেই, server-এ DELETE route-ও নেই; সব alert ৫০টা করে পাতায় (Prev / Next, ২৫–২০০ প্রতি পাতা; `GET /api/alerts?page=&page_size=&show=all|unread|read`), All / Unread / Read ট্যাব সংখ্যাসহ, আর প্রতিটা alert-এ Read ↔ Unread বোতাম (`POST /api/alerts/:id/read`, `/:id/unread`)। মানচিত্র (Leaflet) নিজের stacking layer-এ থাকে, তাই popup সবসময় মানচিত্রের উপরে খোলে |
| **AI Assistant** | কর্মীর প্রশ্ন → স্থানীয় নিয়মে উত্তর; Gemini চালু থাকলে প্রশ্ন ও ফল Google-এ যায়। সব ডাটা **প্রশ্নকারীর নিজের token দিয়ে** অ্যাপের নিজের API থেকে আনে, তাই যা দেখার অধিকার নেই তা দেখায় না; নিজে কিছু লেখে না। **রিপোর্ট:** Attendance Report Builder (শর্ত দিয়ে যেকোনো হাজিরার প্রশ্ন — `attendance_custom_report`, layer `custom_report`), Reports & Insights-এর ১৫টা (হাজিরা, remote check-in, movement / bill claim, category, conveyance bill, disbursement, ছুটির আবেদন, ধরন অনুযায়ী ছুটি, asset register / handover / requisition, ride history, vehicle utilization — `company_report`), Department Summary, Payroll Salary sheet ও Month comparison, HR Operations-এর Employee Reports (salary register, loan, training, document, nominee, শিক্ষা, অভিজ্ঞতা, blood group directory…), Mobile Bill, Employee Tracking (এখন কে, Stay Report), Duty Roster, Break, PEPM (MPR entries, Budget submission, Dispatch), Management Dashboard, Grievance, আর লগ (Payroll activity, entry edit, office punch)। প্রতিটা আসে সেই রিপোর্টের **নিজের API** থেকে প্রশ্নকারীর token দিয়ে, তাই পাতার মতোই module, layer, Department / Tracking সীমা ও কোম্পানি যাচাই হয়; যেখানে API পাতার চেয়ে ঢিলা (PEPM entries — admin role সব পায়), সেখানে Assistant আগে পাতার নিয়ম (Reports module + Read layer, server-এর `hasModuleLayer`) যাচাই করে। সময়কাল ("গত মাস", "এ বছর", "অক্টোবর", "আজ") local bot নিজে বোঝে; **হাজিরার প্রশ্নে মাস:** নিজের হাজিরা ও নিজের দেরির দিন সবসময় **বেতনের মাসে** (Payroll → Salary month setting, `salary_month_settings`; My Attendance যেমন) — "এই মাস", "গত মাস", "অক্টোবর" মানে সেই বেতনের মাস (যেমন ২৬ তারিখ শুরু হলে নভেম্বর = ২৬ অক্টোবর – ২৫ নভেম্বর, আজ পর্যন্ত)। HR-এর রিপোর্টে (অন্যের হাজিরা `employee_attendance`, Attendance Report Builder) আগের মতো **ক্যালেন্ডার মাস**, Monthly Attendance Report-এর মতো; প্রশ্নে "salary month / বেতনের মাস" (বা "গত salary month") বললে তবেই Payroll থেকে সেই বেতনের মাসের তারিখ — দুই ক্যালেন্ডার মাস জুড়লে দুটো মাসের রিপোর্ট থেকে শুধু ওই দিনগুলো গোনা হয়। উত্তরে "বেতনের মাস" ও তারিখ লেখা থাকে; Gemini-কেও এই নিয়ম আর তারিখ জানানো হয়। Login কোনো Employee record-এ যুক্ত না থাকলে (যেমন Superadmin) "নিজের" প্রশ্নের উত্তরে বলে নিজের তথ্য নেই — Employees দেখার অধিকার থাকলে নিজেই কীভাবে যুক্ত করবেন (Employees → Link Existing), না থাকলে HR-কে বলতে; আর হাজিরা রিপোর্টের অধিকার থাকলে সেই মাসের পুরো কোম্পানির হাজিরা (Department অনুযায়ী) দেখায়। উত্তরে অন্য লিপির অক্ষর (Gemini কখনো "의" ঢুকিয়ে দেয়) বাদ যায়। দিন, সপ্তাহ, বছর আগের মতো; Gemini যেটা দিয়ে উত্তর দেয় (রিপোর্টের নাম সহ) তা শিখে রাখে। **ফর্ম পূরণ (খসড়া কার্ড):** "ছুটি চাই…" → ছুটির আবেদন, "কাল ১০টায় অফিস থেকে গুলশান যাব গাড়ি লাগবে" → Book a Ride (`prepare_ride_booking`), "গতকাল চেক ইন দিতে ভুলে গেছি ৯:১০-এ এসেছি" → Timesheet-এর Correct Attendance (`prepare_attendance_correction`, শুধু যাঁর Remote Attendance + Timesheet চালু), "ব্যাংকে যাচ্ছি movement check in করো" / "পৌঁছে গেছি check out" → Check In/Out (`prepare_movement_claim`, শুধু যাঁর Check In/Out চালু; খোলা claim থাকলে তার Check Out কার্ড — বোতাম চাপার মুহূর্তের লোকেশন ও সময় নেয়, `/api/claims/check-in`, `/api/claims/:id/check-out`)। Assistant শুধু কার্ড পূরণ করে; কর্মী দেখে নিজে বোতাম চাপলে পাতার মতোই একই API-তে (`/api/leave-applications`, `/api/vehicles/requisitions`, `/api/attendance/corrections`) তাঁর নিজের token দিয়ে যায়, সব যাচাই সেখানে। Gemini থাকলে Gemini বোঝে; না থাকলে local bot নিজের parser দিয়ে (তারিখ, সময়, কোথা থেকে / কোথায়, ইন / আউট) একই কার্ড বানায়, আর Gemini যেসব কথায় এগুলো দিয়েছে তা `assistant_learned`-এ শিখে রাখে। **Voice** (Module Access → "AI Assistant — voice", `users.can_use_assistant_voice`, শুরুতে বন্ধ; Gemini লাগে): 🎤 চেপে বলা প্রশ্ন ১৬ kHz WAV হয়ে `POST /api/assistant/transcribe`-এ যায়, Gemini লিখে দেয়, তারপর লেখা প্রশ্নের মতোই উত্তর; বলা প্রশ্নের উত্তর নিজে পড়ে শোনায়, প্রতিটি উত্তরে "শুনুন" বোতাম — ডিভাইসের নিজের কণ্ঠ, না থাকলে Gemini-র কণ্ঠ (`POST /api/assistant/speak`); Assistant-এর উপরে 🔊 বোতামে প্রত্যেকে নিজের কণ্ঠ বাছেন — ফোনের নিজের কণ্ঠ (স্বয়ংক্রিয়, বা ফোনে একাধিক বাংলা কণ্ঠ থাকলে তার একটি) অথবা Gemini-র ১৫টা কণ্ঠের একটি (নারী / পুরুষ, যেমন মিষ্টি ও প্রাণবন্ত — Aoede), প্রতিটি চেপে আগে শুনে দেখা যায়; বাছাই ওই ডিভাইসে মনে থাকে, server শুধু তালিকার নাম নেয় (`TTS_VOICES`, অন্যথায় `GEMINI_TTS_VOICE`) — উত্তর বাক্যে ভাগ হয়ে যায়, ছোট প্রথম অংশ তৈরি হলেই বাজা শুরু, বাকিগুলো বাজতে বাজতে তৈরি হয়; একবার তৈরি অংশ ব্রাউজারে আর ১০ মিনিট সার্ভারে মনে থাকে, তাই আবার শুনলে সঙ্গে সঙ্গে বাজে। রেকর্ড কোথাও জমা থাকে না, এক মিনিট পর্যন্ত। **Email (রিপোর্ট পাঠানো):** Assistant-এর উত্তরের Email বোতাম (যাঁর "Email reports" চালু) খোলে **Credence Mail-এর নিজের New message window** (`openMailCompose`, `src/components/mail/ComposeLauncher.tsx` — Mail → Write-এর একই `MailCompose`): প্রশ্নকারীর নিজের mailbox, তাঁর default **signature**, template, Cc / Bcc, আর রিপোর্টের PDF আগে থেকেই সংযুক্ত; Send করলে `/api/mail/send` দিয়ে তাঁর নিজের ঠিকানা থেকে যায়, কপি Mail → Sent-এ; বন্ধ করলে Drafts-এ থাকে। Mail চালু না থাকলে বা mailbox যুক্ত না থাকলে window খোলে না, কী করতে হবে বলে দেয় — server-এর `.env` SMTP account-এ কখনো যায় না। অন্য পাতার রিপোর্ট Email আগের মতো server-এর SMTP থেকে (`/api/reports/email`, যেটা `via: "own"` দিলে প্রেরকের mailbox দিয়েও পাঠাতে পারে)। |


**Chat কোথা থেকে খোলে:** কম্পিউটারের ওয়েবে নিচে ডানদিকের গোল বাবল (তিনটা বিন্দু) — popup-এ খোলে। ফোনে (ফোনের browser, Android app, iPhone Home Screen app) More (⊞) এখন নিচের bar-এর শেষ ট্যাব, সব পেজে — অন্য ট্যাবের মতোই চাপলে সাদা বৃত্ত তার উপর যায় আর Self Service-এর popup bar-এর উপরে খোলে; popup-এর উপরে ডান কোণে গোল ✕ Close, More-এ আবার চাপলে বা অন্য ট্যাবে চাপলেও বন্ধ হয়। ফোনের Dashboard-এও AI Assistant-এর পাশের tab অন্য পেজের মতোই একই জায়গায় থাকে আর একইভাবে কাজ করে (টেনে উপর-নিচ করা যায়, চাপলে খোলে)। Dashboard-এ কাচের গোল chat head (`ChatHead.tsx`), Messenger-এর মতো — শুরুতে ডানদিকে Assistant-এর tab-এর ঠিক উপরে: টেনে যেকোনো জায়গায় নেওয়া যায়, ছাড়লে কাছের বাঁ/ডান কিনারায় বসে (header আর bar-এর মাঝে), জায়গাটা ওই ফোনে মনে থাকে (localStorage); চাপলে Chat পেজের উপরে একটা window-এ খোলে (bubble উপরে ডানে সরে যায়), bubble-এ আবার চাপলে, Chat-এর ← বা বাইরে চাপলে বন্ধ; শুধু Home-এ দেখায়, More খোলা থাকলে লুকায়, স্ক্রল করলে কিনারায় সরে যায়, না-পড়া মেসেজের লাল সংখ্যা দেখায় (`useChatUnread.ts`), আর শুধু যাদের Chat আছে (`chatAllowed`) তাঁরাই দেখেন। ফোনে More-এর Chat tile অ্যাপের ভেতরেই পুরো পর্দায় Chat খোলে, নতুন tab-এ নয়; কম্পিউটারে header-এর Chat আগের মতো নিজের tab-এ। Browser থেকে install করা app-এ (PC-র taskbar / Start menu থেকে খোলা) browser-এর Back বোতাম থাকে না, তাই উপরের Chat আইকন সেখানে নতুন window খোলে না — app-এর ভেতরেই পুরো জানালা জুড়ে খোলে, Chats-এর বাঁদিকে ← Back দিয়ে ফেরা যায়। কোনোভাবে `/chat` পাতায় পৌঁছালে তার Back app-এ (`/`) ফিরিয়ে নেয়।

**Chat popup থেকে নতুন tab-এ (৩০ নভেম্বর):** কম্পিউটারে Chat-এর popup-এ (নিচে ডানের বাবল, Dashboard-এর chat head) "Chats"-এর পাশে ↗ **Open in a new tab** — চাপলে Chat নিজের browser tab-এ (`/chat`) খোলে আর popup বন্ধ হয়; কোনো কথোপকথন খোলা থাকলে নতুন tab-এ সেটাই খোলে (`/chat?room=<id>`, `ChatStandalone.tsx`; শুধু নিজের room হলে খোলে, তারপর ঠিকানা থেকে `?room` সরে যায়)। ফোন আর Android app-এ বোতামটা নেই (সেখানে tab নেই)। নতুন permission নেই — Chat module যাঁর আছে তাঁরই popup।

**ফাইল পাঠানোর আগে preview ও caption (৩০ নভেম্বর, WhatsApp-এর মতো):** 📎 দিয়ে বাছা (একসাথে কয়েকটা), Ctrl+V-তে paste করা (screenshot, বা Explorer / Finder-এ Ctrl+C করা ফাইল) বা chat-এ টেনে ফেলা ফাইল আর সাথে সাথে চলে যায় না — liquid-glass popup খোলে (`src/components/chat/ChatAttachPreview.tsx`): বড় করে preview (ছবি; অন্য ফাইলের নাম, আকার, ধরন), **প্রতিটা ফাইলের আলাদা caption**, নিচে সব ফাইলের ছোট ছবি (বাছলে সেটার caption, × দিয়ে বাদ, + দিয়ে আরও; সর্বোচ্চ ৩০টা), Send-এ সংখ্যা। Send (বা Enter) চাপলে ফাইলগুলো ক্রমানুসারে একটা একটা message হয়ে যায়, প্রতিটার নিচে তার caption (`POST /api/chat/rooms/:id/messages?caption=…`, ৪০০০ অক্ষর পর্যন্ত — message-এর `content`); কোনো message-এ Reply করা থাকলে প্রথম ফাইলটা সেই reply। ৫০ MB-র বেশি ফাইল লাল দেখায়, সেটা বাদ না দিলে Send হয় না। Esc / ✕ / বাইরে চাপলে কিছু যায় না; অন্য chat খুললে popup বন্ধ। "Only admins can send" group-এ যিনি পাঠাতে পারেন না তাঁর জন্য paste / drop খোলে না। নতুন permission নেই — Chat module আর room-এর সদস্য হওয়া (আগের মতো)।

**Chat-এ Head Office / Project filter (৩০ নভেম্বর):** Notice-এর audience-এর মতো — Chat তালিকায় আর লোক বাছার popup-এ (New Chat / Group / Community / Add Members) Department-এর আগে **All Head Office · N** আর **All Projects · N** chip; প্রত্যেকে তাঁর Branch-এর ধরন দিয়ে (Admin Panel -> Branches: Head office / Project site; Branch না থাকলে Division-এর লেখা — `placeOf`, EmployeeFilters.ts), `/api/chat/directory` এখন প্রত্যেকের `place` দেয়। একটা বা দুটোই বাছা যায়; বাছলে তালিকায় শুধু সেই জায়গার মানুষের one-to-one chat (group নয়, Department filter-এর মতো), popup-এ শুধু তাঁরা, আর Department-এর তালিকাতেও শুধু সেই জায়গার department ও তার সংখ্যা। Clear দুটোই মোছে। Branch-এ ধরন দেওয়া না থাকলে chip দেখায় না। নতুন permission নেই — Chat module যাঁর আছে তাঁর, আর directory-তে আগের মতোই শুধু Chat-চালু সক্রিয় account।

**New Chat-এ project দিয়ে খোঁজা (১ ডিসেম্বর):** লোক বাছার popup-এর খোঁজে (New Chat / Group / Community / Add Members) নাম, ID, designation, department-এর সাথে এখন কোথায় কাজ করেন সেটাও মেলে — Branch / Project · Division · Unit, Employee Directory-র মতো (`/api/chat/directory` প্রত্যেকের `location` দেয়)। Project-এর নাম লিখলে তার মানুষ আসে, আর মিল জায়গা থেকে হলে নামের নিচে 📍 দিয়ে জায়গাটা দেখায়। নতুন permission নেই — Chat module যাঁর আছে তাঁর।

**Enter-এ Send (৩০ নভেম্বর):** কম্পিউটারে Chat-এর লেখার ঘরে **Enter** চাপলে message চলে যায়, **Ctrl+Enter** (Mac-এ ⌘+Enter) বা Shift+Enter-এ নতুন লাইন — আগে উল্টো ছিল (Enter-এ নতুন লাইন, Ctrl+Enter-এ Send)। ফোন ও Android app-এ keyboard-এর return আগের মতো নতুন লাইন দেয়, Send বোতামে পাঠানো হয় (WhatsApp-এর মতো)। বাংলা লেখার IME-তে অক্ষর বাছার সময়ের Enter-এ পাঠায় না।

---

## ১৪. Background jobs (একটি worker-এ)

| কাজ | কত পরপর | ফাইল |
|---|---|---|
| ZKTeco ডিভাইস থেকে punch আনা | ৫ মিনিট | `zkSync.ts` (node-cron) |
| অপেক্ষমাণ approval নতুন approver-এ সরানো | ১০ মিনিট | `server.ts` |
| HR/সাইট/টাস্ক/টার্গেট রিমাইন্ডার | ৩০–৬০ মিনিট | `HrRemindersRoutes.ts`, `TaskRoutes.ts`, `TargetRoutes.ts`, `SiteAttendanceRoutes.ts` |
| ছুটির বছর rollover পরীক্ষা | ৬ ঘণ্টা | `LeaveRoutes.ts` |
| Onboarding মেয়াদ শেষ | ১ ঘণ্টা | `OnboardingSelfServiceRoutes.ts` |
| Mail: নির্ধারিত পাঠানো / ফোল্ডার watch / পুরোনো blob পরিষ্কার | ১ মিনিট / ১ মিনিট / ৬ ঘণ্টা | `MailRoutes.ts` |
| Vehicle ride মেয়াদ | ১ মিনিট | `VehicleManagementRoutes.ts` |
| নির্ধারিত HR রিপোর্ট | ১০ মিনিট | `HrOpsReportsRoutes.ts` |

---

## ১৫. ডিপ্লয়মেন্ট

```mermaid
flowchart LR
  DEV["ডেভেলপমেন্ট<br/>npm run dev<br/>(tsx server.ts + Vite এক পোর্টে)"] --> BLD["npm run build<br/>Vite → dist/ ফ্রন্টএন্ড<br/>esbuild → dist/server.cjs"]
  BLD --> PM["PM2 cluster<br/>(ecosystem.config.cjs)"]
  PM --> NG["Nginx (HTTPS, proxy)"]
  NG --> U["ব্যবহারকারী"]
  PM --> DBS[(MySQL)]
  PM --> RDS[(Redis)]
```

Node ≥ ২২। `.env`-এর মূল চাবি: `DB_*`, `JWT_SECRET`, `ADMIN_EMAIL/PASSWORD`, `CORS_ORIGINS`, `MAIL_ENCRYPTION_KEY`, `REDIS_URL`, `GEMINI_API_KEY` বা একাধিক key `GEMINI_API_KEYS="key1,key2"` (ঐচ্ছিক — একটার সীমা শেষ হলে সেটা বিশ্রামে যায় আর পরেরটা একই প্রশ্নেই উত্তর দেয়; chat, কথা লেখা ও পড়া সবখানে; সব শেষ হলে local bot), `ESIGN_CERT_*` (ঐচ্ছিক)।

Chat-এর attachment (voice, ছবি, video, document) ডাটাবেসে নয়, `.env`-এর `CHAT_ATTACHMENT_DIR` folder-এ ফাইল হিসেবে থাকে (না দিলে app folder-এর `uploads/chat`); ভেতরে `voice/`, `image/`, `video/`, `document/`, বছর ও মাস অনুযায়ী। কোনো এক ধরন অন্য জায়গায় রাখতে `CHAT_VOICE_DIR` / `CHAT_IMAGE_DIR` / `CHAT_VIDEO_DIR` / `CHAT_DOCUMENT_DIR`। server-কে folder-এ লিখতে দিতে হবে, আর **ব্যাকআপে ডাটাবেসের সাথে এই folder-ও** নিতে হবে। PM2-এর সব worker একই folder দেখবে (একই মেশিন বা shared disk)।

---

## Book a Ride: ফোনের প্রথম পাতা

ফোনে (APK বা ছোট পর্দা) পেজের নাম header-এ logo-র জায়গায় বসে, পেজের ভেতরের শিরোনাম, tab আর "1 Route — 2 Ride details" সারি থাকে না; ফোনের Back প্রথমে খোলা তালিকা থেকে booking-এ, তারপর Book a Ride থেকে বের করে। Ride Status, Approved by Me, My Trips, Direct Book (যার যেটা আছে) একটা **My rides** বোতামের ভেতরে, পাশে খোলা ride-এর সংখ্যা। Pickup আর destination একটা card-এ (সবুজ বিন্দু → বেগুনি চৌকো); নিচে chip: Home / Work (save করা জায়গা, switch থাকলে), Projects (মানচিত্রে সব প্রজেক্ট), Map; Recent-এর ৩টা, বাকিগুলো "See all recent"-এ। লেখার সময় একটাই তালিকা: জায়গার প্রস্তাব, মিলে যাওয়া প্রজেক্ট, "Use … as typed" আর "Choose on map"। কম্পিউটারের পেজে মানচিত্রের বাঁ-উপরে **Projects** বোতাম: location দেওয়া সব প্রজেক্ট নামসহ pin হয়ে মানচিত্রে আসে, পাশে খোঁজার ঘরসহ তালিকা (`/api/vehicles/places/projects`); pin বা তালিকায় চাপলে প্রজেক্টের নামেই যেটা সক্রিয় (pickup বা destination) সেটা বসে। Zoom বোতাম ডান-নিচে।

## Dashboard থেকে popup: Book a Ride আর My Asset requisition

কম্পিউটারের Dashboard-এ **Book a Ride** কার্ডের "Where are you going?" চাপলে পাতা বদলায় না — Dashboard-এর ওপরেই liquid-glass popup খোলে (`BookRideCard.tsx`), ভেতরে Self Service → Book a Ride-এর একই দুই ধাপ ("1 Route — 2 Ride details") ও একই request (`POST /api/vehicles/requisitions`)। দুই জায়গার form একটাই component (`RideBookingFlow.tsx`), তাই নিয়ম, সময় যাচাই আর অনুমতি আগের মতোই server-এ। জমা দিলে popup বন্ধ হয় আর `credence:records-changed` event-এ কার্ডে নতুন ride সাথে সাথে আসে; "Ride Status" আগের মতো Vehicle পাতায় নিয়ে যায়। বড় পর্দায় map পাশে, ছোট window-এ ফোনের মতো সাজানো; Esc বা পেছনে চাপলে বন্ধ। **My Asset** কার্ডের "New requisition"-ও এখন Dashboard-এর ওপরেই `NewAssetRequisitionModal` খোলে (`POST /api/assets/requisitions`, আগের মতো); জমা দিলে কার্ডের "Open requests" সাথে সাথে বাড়ে। কার্ড দুটো যাদের আগে দেখাত তাদেরই দেখায় — নতুন কোনো অনুমতি বা API নেই।

## ফোনে বাঁ কিনারা থেকে টেনে side menu

ফোনে (APK বা ছোট পর্দার browser) home screen-এ (Dashboard) পর্দার যেকোনো জায়গা থেকে, আর অন্য পাতায় একদম বাঁ কিনারা (৩২px-এর মধ্যে) থেকে আঙুল ডানে টানলে side menu (`GlobalSidebar`-এর drawer) আঙুলের সাথে সাথে বেরিয়ে আসে; এক-তৃতীয়াংশের বেশি টেনে ছাড়লে বা জোরে টানলে পুরো খোলে, কম হলে ফিরে যায়। খোলা menu বা তার পাশের অন্ধকার জায়গা বাঁয়ে টানলে বন্ধ হয় (hamburger, পাশে চাপা — আগের মতোই)। উপর-নিচ টানা হলে page আগের মতো scroll হয়; popup খোলা থাকলে, map-এর ওপর বা `data-no-edge-swipe` দেওয়া জায়গা (যেমন Holiday Calendar, যার নিজের swipe-এ মাস বদলায়) থেকে শুরু হলে কিছু হয় না; Dashboard-এর মাঝখান থেকে লেখার ঘরে বা পাশে scroll হওয়া সারিতে শুরু হলেও না; কম্পিউটারে (md-এর বড়) বন্ধ। `src/lib/useEdgeSwipeDrawer.ts`। menu-তে কী দেখাবে তা আগের মতোই অনুমতি অনুযায়ী — নতুন কোনো অনুমতি বা API নেই।

## Book a Ride: pickup / destination মানচিত্রে বাছাই

মানচিত্র পুরো পর্দা জুড়ে, মাঝখানে স্থির pin ("This is your pickup point")। মানচিত্র থামলে pin-এর নিচের ঠিকানা আসে (`/api/vehicles/places/reverse`), আর নিচের প্যানেলে প্রস্তাব: ৫ কিমির মধ্যে সবচেয়ে কাছের অফিস / প্রজেক্ট সাইট (Projects-এর location, দূরত্বসহ — `/api/vehicles/places/nearby`), নিজের save করা জায়গা, আগে ব্যবহার করা গন্তব্য। খোঁজার icon চাপলে খোঁজার ঘর মানচিত্রের উপরে বসে (পেছনটা ঝাপসা হয় না), ফল নিচের প্যানেলে নম্বরসহ আসে আর মানচিত্রে প্রতিটার নম্বর দেওয়া চিহ্ন বসে; pin প্রথম ফলে চলে যায়, যে ফলে চাপা হয় সেটাই বাছাই হয়। Pin-এর ডগা ঠিক মানচিত্রের কেন্দ্রে, তাই যেখানে pin সেখানকার জায়গাই যায়; **Projects** বোতামও মানচিত্রের উপরেই খোলে (ঝাপসা নয়): location দেওয়া সব প্রজেক্ট মানচিত্রে নিজের pin আর নামসহ দেখায়, সবগুলো একসাথে পর্দায় আঁটে, নিচে তালিকা (কাছেরটা আগে, দূরত্বসহ — `/api/vehicles/places/projects`); নাম বা এলাকা লিখলে মানচিত্র আর তালিকা দুটোই ছোট হয়; pin বা তালিকায় চাপলে সেটা বাছাই, Back চাপলে মানচিত্র আগের জায়গায় ফেরে; "Add missing place" pin-এর জায়গার নিজের দেওয়া নাম বসায়। Bookmark দিয়ে জায়গাটা Home / Work / Other হিসেবে ড্রাইভারের জন্য নোটসহ save হয় (`ride_saved_places`, একজনের নিজের, Home ও Work একটাই করে, সর্বোচ্চ ৩০টা) — এটা Self Service switch **Book a Ride — saved places** (`users.can_save_ride_places`, শুরুতে বন্ধ); না থাকলে বোতাম লুকানো আর API 403। Save করা জায়গা বাছলে ride-এ ঠিকানার সাথে ড্রাইভারের নোটও যায়।

## ১৬. যা এই workflow-তে ধরা নেই

আসল ফোন অ্যাপের ভেতরের প্রবাহ (GPS, ক্যামেরা), প্রতিটি ছোট রিপোর্ট ও পেজ, মডিউলভিত্তিক সব এজ-কেস। বিস্তারিত দেখতে `docs/CredenceHR-Code-Guide-for-Laravel-Developers-BN.md` ও সংশ্লিষ্ট `*Routes.ts` ফাইলের শুরুর মন্তব্য পড়ুন (প্রতিটি ফাইলে প্রবাহ লেখা আছে)।

---

## Android app: ফোনের Back বোতাম

ফোনের Back প্রথমে সবচেয়ে উপরের খোলা popup / sheet / ধাপ বন্ধ করে (`backButtonStack.ts`, প্রতিটা popup `useBackButtonClose` দিয়ে নিজেকে রাখে)। কিছু খোলা না থাকলে পুরো পাতা এক ধাপ পেছায় (`App.tsx`): Chat / Alerts / Profile / যেকোনো Self Service পাতা → যেখান থেকে খোলা হয়েছিল (Dashboard); Admin Panel-এর কোনো পাতা → Admin Dashboard → User Dashboard। শুধু User Dashboard-এ "Press back again to exit", ২ সেকেন্ডের মধ্যে আবার চাপলে app বন্ধ।

**Approve Application → History (১৬ নভেম্বর):** Bill Disbursement-এর মতো একটা টেবিল — উপরে Search, Approved / Rejected / All, আর Type, Employee, Department, Layer, Decided from / to; তারপর এক লাইনে কতগুলো সিদ্ধান্ত, Approved, Rejected আর অনুমোদিত Bill Claim-এর মোট টাকা; টেবিলে Decided on, Type, Employee (নামের নিচে Employee ID · পদবি), Department, Detail (নিচে নিজের মন্তব্য), Layer, Decision, Details; ২৫টা করে পাতা (PagerBar)। ফোনে একই তথ্য কার্ডে। `GET /api/my-approvals/history` এখন প্রত্যেক আবেদনকারীর `requested_by_code / requested_by_designation / requested_by_department` (Employee record থেকে) আর Bill Claim-এর `amount` পাঠায়; আর শুধু দরকারি কলাম ও From তারিখ থেকে পড়ে (আগে প্রতিটা Bill Claim-এর সংযুক্ত ফাইলও টেনে আনত, তাই ধীর ছিল)।

## Timesheet → Correct Attendance: কে কখন জানতে পারে

কর্মী সংশোধনের আবেদন দিলে Approval Template / Supervisor-এর প্রথম ধাপের approver alert আর ফোনে push পান — "Attendance Correction Awaiting Your Approval" (click করলে Approve Application)। এক ধাপ approve হলে পরের ধাপের approver-ও একইভাবে জানেন (`ApprovalRoutes.ts` notifyNextStepApprovers)। শেষে approve বা reject হলে কর্মী নিজে alert পান, reject-এর কারণসহ; click করলে Timesheet খোলে (`server.ts` finalizeAttendanceCorrection / rejectAttendanceCorrection)।

## Vehicle Management → Inventory → Drivers

Inventory-তে দুটো ভাগ: Vehicles আর Drivers। Driver যোগ হয় শুধু Employees থেকে (নাম · Employee ID · পদ · বিভাগ লিখে খোঁজা); নাম, মোবাইল, বিভাগ Employee record থেকে আসে, এখানে রাখা হয় শুধু License নম্বর, ধরন, মেয়াদ, সাধারণ গাড়ি আর Active / Inactive (`vehicle_drivers`, `VehicleManagementRoutes.ts`)। Login নেই এমন কর্মীকে driver করা যায় না (live map-এ অবস্থান লাগে)। তালিকায় কেউ থাকলে ride-এ গাড়ি দেওয়ার সময় (Assign, Approve & Assign, Direct Book, Direct Assign) শুধু Active driver বাছা যায় — কে ফাঁকা, কার ride booked বা চলছে, কার License শেষ পাশে লেখা থাকে (`GET /api/vehicles/driver-picker`); License শেষ হলে server নেয় না। তালিকা খালি থাকলে আগের মতো যেকোনো অ্যাকাউন্ট। কেউ নিজে গাড়ি চালিয়ে নিতে চাইলে তাঁকে আগে Drivers-এ License সহ যোগ করতে হয় — তারপর তাঁর নিজের ride-এ তাঁকেই driver বাছা যায়; booking-এ আলাদা "নিজে চালাব" বিকল্প নেই। License শেষের ৩০ দিন আগে (বা শেষ হলে) Vehicle Management-এর লোকজন আর Superadmin একবার alert পান। তালিকা দেখা Vehicle Management module-এ; যোগ / বদল / বাদ "Manage drivers" layer-এ।

**Vehicles: Edit / Delete (Module Access → Vehicle Management → "Edit / delete vehicles", `manage_vehicles`, শুরুতে বন্ধ):** তালিকার প্রতিটা গাড়িতে Edit (Vehicle No. — আলাদা থাকতে হয়, Model, Type, Status: available / maintenance / **retired**) আর Delete। Ride-এ থাকা বা ride দেওয়া গাড়ির status হাতে বদলানো যায় না। যে গাড়ির ride-এর ইতিহাস আছে সেটা মোছা যায় না — Retired করতে বলে (ইতিহাস থাকে, ride-এ আর দেখায় না); ইতিহাস না থাকলে মুছে যায়। API: `PUT` / `DELETE /api/vehicles/:id` (layer ছাড়া 403), `GET /api/vehicles/my-access`। গাড়ি যোগ করা আগের মতোই।

**Drivers — নিজে থেকে আর একাধিক গাড়ি:** যে active কর্মীর পদে (designation) "Driver" আছে (Driver, Senior Driver…), তিনি নিজে থেকেই Drivers তালিকায় আসেন ("Auto — designation"); login না থাকলে "No login — can't be picked for a ride"। হাতে সরালে আর নিজে থেকে ফেরেন না (`vehicle_driver_skips`), হাতে আবার যোগ করলে ফেরেন। একজন driver-এর **একাধিক usual vehicle** (`vehicle_driver_vehicles`; পুরনো `usual_vehicle_id` একবার কপি হয়ে প্রথমটা হিসেবে থাকে) — ride-এ driver বাছার সময় সেই গাড়িগুলোর যেকোনোটায় তিনি "usual driver" হিসেবে উপরে আসেন।

## আরও কিছু notification

- **নতুন ফোন (Device Access):** Superadmin approve করলে অ্যাকাউন্টটা "New phone approved" পায়, ফিরিয়ে দিলে "New phone not approved" (`DeviceRoutes.ts`)।
- **Device Access-এর তালিকা:** ওপরে **Phone change requests** — অপেক্ষার অনুরোধ আগে (যেটা আগে এসেছে সেটা ওপরে, Move to this phone / Allow one more / Turn away), তার নিচে সিদ্ধান্ত হয়ে যাওয়াগুলো ক্রমিক নম্বরসহ, নতুনটা আগে (Moved / Allowed one more / Turned away / Allowed (limit raised), কখন আর কে)। প্রতিটা অনুরোধ আলাদা সারি (`user_device_requests`), তাই একই ফোন আবার চাইলে আগেরটা মুছে যায় না। প্রতিটা অ্যাকাউন্ট আর অনুরোধে Employee ID, **Dept** আর **Location** (কর্মীর branch / work station) দেখায়, খোঁজাও যায় এগুলো দিয়ে।
- **Asset ফেরত চাওয়া:** নিচে "Asset: কার হাতে দেওয়া, ফেরত কীভাবে যায়" দেখুন।
- **E-sign বাতিল:** HR সই নেওয়া বাতিল করলে যাঁর সইয়ের অপেক্ষায় ছিল তিনি "Signature no longer needed" পান (`ESignRoutes.ts`)।

## Asset: কার হাতে দেওয়া, ফেরত কীভাবে যায়

- **দেওয়া (Fulfill & Hand Over):** store keeper ফর্মে লেখেন কার হাতে দিলেন — কর্মী নিজে, নাকি তাঁর হয়ে অন্য কেউ (Employee হলে নাম · ID · পদ · বিভাগ লিখে খুঁজে; বাইরের কেউ হলে নাম আর মোবাইল দুটোই লাগে), কবে (ভবিষ্যতের সময় নেয় না) আর অবস্থা। Asset কর্মীর নামেই থাকে; কর্মী alert-এ জানেন কার হাতে দেওয়া হলো, আর আগের মতো Accept & Acknowledge করেন। Fulfill আর Approve & Fulfill দুই পথেই একই (`asset_assignments.handed_to_*`, `handed_over_at`)।
- **ফেরত পাঠানো:** কর্মী My Asset → Return / Replace-এ কারণ (Not needed / Replace — faulty / Leaving / Other), নিজের চোখে অবস্থা (Good / Damaged / Lost) আর "কীভাবে store-এ পৌঁছাবে" (নিজে আনবেন, নাকি কারও মাধ্যমে — Employee বা নাম + মোবাইল) দেন। Damaged / Lost / Other হলে note লাগে। একই item-এ দ্বিতীয়বার ফেরত পাঠানো যায় না। ফেরত যায় **যিনি দিয়েছিলেন সেই store keeper-এর কাছে**: তিনি "Asset coming back to you" alert পান; Asset Management-এর লোকজন আর Superadmin "Asset return requested" পান। দুটো alert-ই click করলে My Asset → Returns to receive খোলে।
- **গ্রহণ (Receive):** My Asset-এ "Returns to receive" ট্যাব শুধু তখনই দেখায় যখন কিছু ফেরত আসছে — store keeper নিজের দেওয়া item দেখেন, Asset Management সবগুলো (Admin Panel → Asset Management → Returns to receive-এও)। Receive-এ কার কাছ থেকে পেলেন (আগে থেকে ভরা) আর অবস্থা মিলিয়ে দেন: Good → stock-এ (available), Damaged → Maintenance, Lost → disposed। কর্মী "Return received" alert পান, item তাঁর নাম থেকে সরে যায়। store keeper না থাকলে বা তাঁর অ্যাকাউন্ট বন্ধ হলে Asset Management গ্রহণ করে।
- **ইতিহাস:** প্রতিটা item-এ History — দেওয়া (কে, কার হাতে, কার হয়ে), Acknowledge, ফেরত পাঠানো (কার মাধ্যমে, কারণ), গ্রহণ (কে, কার কাছ থেকে, অবস্থা), নতুনটা উপরে (`GET /api/assets/:id/timeline`)। Asset Management সব দেখে; কর্মী নিজের অংশ; যে store keeper দিয়েছিলেন তিনিও।

## Admin Dashboard: Coming up — next 60 days

HR Operations → Dashboard-এর "Coming up — next 60 days" (probation ও চুক্তি শেষ, ডকুমেন্টের মেয়াদ, অবসর, increment; ৩০ দিন আগের মেয়াদোত্তীর্ণ থেকে ৬০ দিন সামনে, পাশে Confirm / Extend / Renew / Increment বোতাম) Admin Dashboard-এও দেখায় — শুধু যাঁদের HR Operations আর তার "Reminders — receive & view" layer আছে। এটা দেখালে ছোট "HR Alerts" (৩০ দিন) বক্সটা আর আলাদা করে দেখায় না; layer না থাকলে আগের মতো HR Alerts থাকে।

অবসরের (retirement) রিমাইন্ডার default-এ বন্ধ থাকে — Coming up বা HR Alerts কোথাও দেখায় না। কোনো কোম্পানি চাইলে HR Operations → Settings-এর রিমাইন্ডার তালিকায় "Retirement" টিক দিয়ে আবার চালু করতে পারে। আগে যেসব কোম্পানির সেটিংয়ে retirement সেভ করা ছিল, সেখান থেকে একবার (marker `reminder_retirement_off_v1`) সেটা সরিয়ে দেওয়া হয়েছে।

**HR Quick reports** (`HrQuickReports.ts`, `src/components/HrQuickReports.tsx`): HR Operations → **Reports** tab-এ এখন দুটো ভাগ — **Quick reports** (তৈরি রিপোর্ট, এক ক্লিকে) আর **Build your own** (আগের Employee Reports, নিজে কলাম/filter বেছে)। Sidebar-এ HR Operations-এর নিচে "Quick Reports" আর "Employee Reports" আলাদা। Quick reports-এ উপরে ৫টা কার্ড, কার্ড চাপলে নিচে সেই রিপোর্ট; Period (This month / Last month / Last 3 months / This year / Custom) আর Department বদলানো যায়, Excel / PDF এক ক্লিকে, row চাপলে সেই কর্মীর Service Book।
- **Probation / Confirmation:** confirm হননি এমন কর্মী যাঁদের probation ৩০ দিনের মধ্যে শেষ (Due soon) বা শেষ হয়ে গেছে (Overdue, কত দিন দেরি), আর Period-এ confirm হয়েছেন যাঁরা। Probation শেষের তারিখ Employee Reports-এর মতোই: Service Details-এর probation end, না থাকলে যোগদান + probation মাস (কর্মীর, না হলে HR Settings-এর default)। Service status ফাঁকা হলে শুধু গত ৬ মাসে শেষ হওয়াগুলো ধরা হয়, যাতে পুরোনো কর্মীরা সবাই "Overdue" না দেখায়।
- **New joiners:** Period-এ যোগ দিয়েছেন যাঁরা, Department অনুযায়ী সংখ্যা, probation কবে শেষ, onboarding checklist কতটা হয়েছে (n/a বাদে)।
- **Transfers:** `employee_transfers` থেকে Period-এ কার্যকর — কোন Department থেকে কোথায়, পদ বদল, কারণ; ভবিষ্যতে কার্যকর হলে "From <তারিখ>"। Department filter "থেকে" বা "যেখানে" যেকোনোটা মেলালে দেখায়।
- **Resignations & exits:** `exit_requests` (cancelled বাদ) — Period-এ জমা পড়া, এখন notice-এ (Settled নয় আর last working day পার হয়নি), ৩০ দিনের মধ্যে চলে যাবেন, Settled; প্রতিজনের last working day কত দিন বাকি, clearance কতটা হয়েছে (`exit_clearance_items`)। পাশে এ বছরের কারণ (Better offer / Higher study / Family / personal / Other — কারণের লেখা থেকে), Department অনুযায়ী সংখ্যা, আর turnover (এ বছর যাঁদের last working day পার হয়েছে ÷ এ বছর কর্মরত সবাই)। Type: Resignation / Termination। **কোনো টাকার অঙ্ক নেই** — settlement Exit / Offboarding আর Payroll-এই থাকে।
- **Religion:** সক্রিয় কর্মী ধর্ম অনুযায়ী (সংখ্যা, %), "Not recorded" আলাদা লাল; একটা ধর্ম চাপলে তাঁদের তালিকা (উৎসব বোনাস / ছুটির জন্য), "Not recorded" চাপলে যাঁদের তথ্য বাকি। একই ধর্মের ভিন্ন বানান (Muslim / Islam, Hindu / Hinduism…) এক নামে গোনা হয়।

**Quick reports-এ আরও ৫টা কার্ড** (মোট ১০টা; একই পাতা, একই অনুমতি — HR Operations + "Quick reports" layer; হিসাব Employee Reports-এর একই `buildFacts` থেকে, তাই সংখ্যা মেলে; **কোনো টাকার অঙ্ক নেই**):
- **Attendance watch:** Period-এর মাসে হাজিরা ৮০%-এর নিচে, বা মাসে ৩ বারের বেশি দেরি — উপস্থিত / কাজের দিন, অনুপস্থিত, ছুটি, দেরি (extreme সহ), %।
- **Leave watch:** Period-এর বছরে Casual বা Sick বাকি ২ দিন বা কম, বা Leave Without Pay নিয়েছেন।
- **Contracts ending:** contract ৬০ দিনের মধ্যে শেষ, বা শেষ হয়ে গেছে (গত ৬ মাসে)।
- **Headcount mix:** সক্রিয় কর্মী Gender / Branch / Project / Employment category অনুযায়ী (সংখ্যা, %, bar); bar চাপলে তাঁদের তালিকা; "male / Male" এক ধরা হয়।
- **Records to fix:** মেয়াদ শেষ document, e-signature বাকি, app login নেই।
Admin Dashboard-এর "HR reports" কার্ডে এই ৫টাও (`AdminDashboardHrReports.tsx`, `hrQuickShared.ts`)।

**Quick reports → Overtime (OT)** (১১ নম্বর কার্ড; একই পাতা, কিন্তু নিজের layer — HR Operations-এর `quick_ot` "Quick report: Overtime (OT)", Admin Panel → Users → Module Access-এ আলাদা টিক; যাঁদের Quick reports ছিল তাঁরা একবার নিজে থেকেই পান, `hr_quick_ot_grant`): Period-এ কে কে OT করেছেন, কত ঘণ্টা, কোন দিন, কোন মাসে — HR Operations আর Admin Dashboard-এর "HR reports" দুই জায়গা থেকেই এক ক্লিকে। হিসাব `ot_entries` থেকে, আগে Period-এর OT attendance থেকে মাস ধরে ধরে নতুন করে হিসাব হয় (`recalcOt`, `OvertimeRoutes.ts` — যেদিন কেউ approve/reject করেছেন সেটা বদলায় না), তাই Duty Roster → OT Approval আর Payroll-এর সাথে মেলে। শুধু যাঁরা OT পান (`gets_ot`), reject হওয়া দিন বাদ। উপরে Total OT / Approved (Payroll-এ যায়) / Waiting approval / Off-day-holiday-র ঘণ্টা; chip: সবাই, approval বাকি, off-day OT; Period একাধিক মাস হলে মাস অনুযায়ী bar — চাপলে শুধু সেই মাসের ঘণ্টা, আর উপরের বাক্সগুলোও (Total / Approved / Waiting / Off-day, কতজন) সেই মাসের হিসাবে বদলায়। টেবিলে প্রতিজনের মোট, approved, বাকি, off-day, কত দিন, আর দিনগুলো ("14 Oct 2 h, 20 Oct 6 h")। Excel-এ তিনটা sheet: মূল তালিকা, **By day** (প্রতিজন প্রতিদিন: In, Out, ঘণ্টা, status) আর **By month** (প্রতিজন × মাস)। সর্বোচ্চ এক বছর। ঘণ্টা শুধু — টাকার অঙ্ক নেই (সেটা Payroll-এ)।

**Build your own → Ready Reports-এ আরও ২৫টা** (এক ক্লিকে, Report Builder-এর preset — `src/components/HrOpsReports.tsx` PRESETS; নতুন data লাগে না): পুরুষ / নারী; এ মাসে ও এ বছরে নতুন যোগদান; Contract শেষ হচ্ছে (৬০ দিন); গত ৯০ দিনে confirm; Branch / Project / Employment category / Job status অনুযায়ী লোকবল; Supervisor অনুযায়ী team; App login নেই; Exit চলছে; কম হাজিরা (৮০%-এর নিচে); ঘনঘন দেরি (মাসে ৩-এর বেশি); ছুটি প্রায় শেষ (Casual / Sick ২ দিন বা কম); Leave Without Pay; ১২ মাসে increment নেই, এ বছরের bonus, Grade অনুযায়ী বেতন (এই তিনটা বেতনের — payroll অনুমতি ছাড়া বেতনের ঘর আগের মতোই লুকানো); শৃঙ্খলাভঙ্গের রেকর্ড; Performance rating; কোনো training নেই; মেয়াদ শেষ document; সই বাকি document; claim অপেক্ষায়।

**Admin Dashboard → "HR reports" কার্ড:** একই ৫টা সংখ্যা (probation ≤ ৩০ দিন ও overdue, এ মাসের joiner ও transfer, notice-এ থাকা resignation, ধর্ম অনুযায়ী সংখ্যা)। কার্ড চাপলে HR Operations → Reports → Quick reports-এ সেই রিপোর্টটা খোলে। শুধু যাঁদের HR Operations আর তার নতুন layer **"Quick reports"** আছে তাঁরাই দেখেন — layer-টা শুধু দেখার, তাই যাঁদের HR Operations-এ কোনো layer টিক করা নেই তাঁরা default-এ পান, আর যাঁদের আগে থেকে "HR Operations" (read) টিক ছিল তাঁরা একবার (startup marker `hr_quick_reports_grant`) পেয়েছেন; Module Access-এ untick করলে বন্ধ থাকে।

## Profile → My Service Book

কর্মীর নিজের Service Book (নিজের Employee 360, শুধু দেখা যায়) এখন **Profile** পাতায়। Desktop-এ উপরে বড় ছবিসহ header (ক্যামেরা বোতামে Personal Data খুলে ছবি বদল), বাঁ দিকে মেনু (My Service Book, Contact & Account, Personal Data, My Asset, Appearance, Notifications, Fingerprint, Change Password / Username, Feedback, Logout), ডানে যেটা বাছা — শুরুতে My Service Book। ফোনে দুটো ট্যাব: আগে Settings (খুললে এটাই দেখায়), তারপর Service Book। শুধু যাঁদের Module Access-এ "My Service Book" (`users.can_view_service_book`, ডিফল্টে বন্ধ) চালু, তাঁরাই দেখেন; Superadmin সবসময় দেখেন, তবে তাঁর লগইন কোনো Employee record-এর সাথে যুক্ত না থাকলে Service Book ট্যাবই দেখায় না — "contact HR" বার্তাও না (`/api/auth/me`-এর `has_employee`); server-এ `/api/hr-ops/my/p360` আগের মতোই এই সুইচ যাচাই করে। My Letters & Service Record-এ আর Service Book ট্যাব নেই — সেখানে সবার জন্য Service Record। Assistant-এর "My Service Book খুলুন" বোতাম সরাসরি Profile-এর Service Book খোলে।

**Service Book-এর status (On Probation / Confirmed / Contract):** HR-এর Service Details (grade, probation) থেকে আসে। সেটা না থাকলে Employee record যা বলে তাই — Job Status, Employment Category বা Job Base-এ "Probation", "Contract", "Permanent / Confirmed / Regular" লেখা থাকলে সেই status, Inactive হলে Separated; কিছু না বললে কোনো status দেখায় না (`hrServiceStatus.ts`)। আগে Job Base "Permanent" না হলেই "On Probation" দেখাত, তাই Job Base-এ Head Office / Project লেখা সবাই probation-এ দেখাত।

**Service Book-এর Supervisor:** কর্মীর নিজের supervisor (HR Operations → Transfer / Supervisor, `employee_supervisors`) থাকলে সেটা; না থাকলে তাঁর Department-এর Supervisor (Departments পাতা, `departments.supervisor_user_id` — approval-এর "Supervisor is 1st layer"-ও এটাই), পাশে "(Department)" লেখা। Department-এর Supervisor নিজেই হলে ফাঁকা। এটা শুধু দেখানো — HR-এর action-এ (transfer ইত্যাদি) "আগের supervisor" হিসেবে শুধু নিজের supervisor ধরা হয়।

**Dark mode (Profile → Settings → Appearance → Mode):** চারটা বিকল্প — **Light**, **Dark**, **Dark Glass**, **Like this device** (ফোন / কম্পিউটার dark করলে app-ও dark, বদলালে সাথে সাথে বদলায়)। প্রতি device-এ মনে থাকে (`localStorage` `mpr_color_mode`, `src/lib/colorMode.ts`); `index.html` প্রথম ছবি আঁকার আগেই `<html data-dark>` বসায়, তাই সাদা ঝলক দেখায় না। web, Android app, iPhone app আর iPhone-এর Home Screen app — সব একই। রং charcoal, একদম কালো নয়: পাতা `#25282c`, card `#2f3237`, সরু কিনারা `#3a3e44`, লেখা হালকা ধূসর; sidebar, উপরের header, phone Home-এর উপরের অংশ আর নিচের bar-ও charcoal, খোলা পাতা sidebar-এ বাঁ দিকের accent দাগে চেনা যায়। accent রং (বোতাম, চিহ্ন) আর Approved / Absent-এর মতো রং-চিহ্ন থাকে, শুধু হালকা পটভূমির chip গাঢ় হয়ে যায়। যেকোনো background theme-এর সাথে চলে (`index.css`-এর "Dark mode" অংশ: neutral রঙের ধাপ উল্টে দেওয়া, রঙিন হালকা আভা গাঢ় করা)। Android-এ status bar-এর ঘড়ি / ব্যাটারি dark-এ সবসময় সাদা (`Navbar.tsx`), browser-এর উপরের bar-এর রং (`theme-color`) dark-এ charcoal।

**Dark Glass:** Dark-এর সব কিছু, সাথে liquid glass চেহারা — প্রায় কালো পাতার পেছনে accent, নীল আর সবুজের নরম আলো; card, sidebar, উপরের header, phone Home-এর banner, নিচের bar আর popup স্বচ্ছ ঝাপসা কাচ, পেছনের আলো হালকা দেখা যায় (`<html data-dark data-glass>`, `index.css`-এর "Dark Glass" অংশ)। এটাও প্রতি device-এ মনে থাকে; "Like this device" সাধারণ Dark দেয়।

**App-এর theme (Profile → Settings → Appearance):** default theme এখন **Orange** — CredenceHR-এর brand কমলা, "Orange Fade" palette (`#ff6700` মূল রং / বোতাম, `#fb7216`, `#ff8532`, `#fd8f45`, `#ffa162`; header, sidebar আর banner-এর gradient হালকা থেকে গাঢ় `#ff8532 → #fb7216 → #ff6700` (আগের মতো দিক); লেখার জন্য গাঢ় ধাপ `#e05a00` / `#b34700`; `index.css` `--or-*` আর `html[data-ui="orange"]`) পুরো app-এ (app icon আর launch screen আগের `#F47920`-ই): ফোনের header ও welcome banner, desktop-এর sidebar, বোতাম, link, Leave Summary card, নিচের বার, Welcome slides, Tutorials (`src/lib/backgroundTheme.ts` `orange`, `<html data-ui="orange">`; index.css Tailwind-এর violet / purple / fuchsia রং কমলায় বদলে দেয়, blue / indigo আর সবুজ / হলুদ / লাল status রং যেমন ছিল)। আগের theme-গুলো বাছাই হিসেবে থাকে: **Apple Glow (Violet)** (আগের default), **Classic**, **Minimal Mono**। যিনি আগে নিজে কোনো theme বেছেছিলেন তাঁর সেটাই থাকে; যিনি কখনো বাছেননি তিনি Orange পান। পছন্দটা ডিভাইসে থাকে (localStorage `mpr_bg_theme_v2`)।

**Android-এর নিচের navigation bar (নতুন APK):** অ্যাপ আর ফোনের নিচের navigation bar-এর (৩ বোতাম বা gesture-এর দাগ) পেছনে আঁকে না। WebView ঠিক তার উপরে শেষ হয় (`MainActivity` insets listener, margin), bar-এর পেছনের ফালিটা সাদা আর তাতে গাঢ় বোতাম। আগে popup / sheet-এর নিচের বোতাম (যেমন Profile photo approvals-এর Approve) আর অনেক পাতার শেষ অংশ ঐ bar-এর নিচে চাপা পড়ত, কারণ প্রতিটা popup-কে নিজে জায়গা ছাড়তে হতো আর অনেকগুলো তা ছাড়ত না। এখন page-কে `--native-safe-area-inset-bottom` 0 জানানো হয়। পুরনো APK-এর জন্য footer ছাড়া Mail-ধাঁচের popup (`MailPopup`) নিজেই সেই জায়গা ছাড়ে। **পুরনো APK আর iPhone-এ সব popup-এ:** যে APK-গুলো এখনো bar-এর পেছনে আঁকে (আর iPhone-এর নিচের home দাগ), সেখানে `index.css`-এর একটা নিয়ম প্রতিটা পূর্ণ-পর্দা popup / sheet-এর (`fixed inset-0`) নিচে bar-এর সমান একটা স্বচ্ছ border দেয় (`--nav-room`): ভেতরের card bar-এর উপরে থামে, পেছনের ঝাপসা পর্দা নিচ পর্যন্ত যায়। ভেতরে `--native-safe-area-inset-bottom` 0 হয়ে যায়, তাই যে popup আগে থেকেই জায়গা রাখত সে দুবার রাখে না। keyboard খোলা থাকলে keyboard-এর নিয়মটা খাটে। নিজে সামলায় এমন layer-এ `data-nav-self` দিলে নিয়মটা খাটে না। নতুন APK আর computer-এ কিছু বদলায় না (মান 0)। একই নিয়ম পাশ থেকে খোলা menu-তেও (`fixed top-0 bottom-0`, নিচের Logout) খাটে; script দিয়ে বসানো dropdown / ছোট card (SearchSelect, filter, calendar-এর দিন) `src/lib/navRoom.ts`-এর `usableHeight()` দেখে bar-এর উপরে খোলে; Notice খুললে পুরো পর্দার card (phone) bar-এর উপরে থামে; ভাসমান বোতাম / toast আর Mail পাতার উচ্চতা একই মান নেয়।

**ফোনের পাতার header-এর রং (Profile → Settings → Appearance):** ফোনে (APK, iPhone Home Screen, মোবাইল ব্রাউজার) Timesheet, Check In/Out, Leave, My Tasks, My Targets, Approve Application, Documents to Sign, My Duty Roster, Break Time, Bill Claim, My Loan / Advance, My Payslip, My Asset, My SIM & Bill, SIM & ID Card, Book a Ride, My Letters & Service Record, Credence Mail, Alerts, Employee Directory, Grievance & Disciplinary ও My Resignation-এর header-এ রঙিন bar নেই; বাঁয়ে গোল সাদা Back (ফোনের Back-এর মতোই এক ধাপ পেছনে), মাঝে শিরোনাম, ডানে একটি গোল বোতাম — Timesheet-এ Alerts, বাকিগুলোয় ⋮ (Home — সরাসরি Dashboard-এ, Alerts, Chat, Profile, Menu; অপঠিত থাকলে লাল ফোঁটা; Employee Directory-তে নিচে স্ক্রল করলে ⋮-এর পাশে গোল Search বোতামও আসে), পেছনে নরম আলো শুধু উপরে, যা নিচে নামতে নামতে পাতার সাদাটে সমতল রঙে মিশে যায় (এই পাতাগুলোয় থিমের background gradient নিচে দেখায় না), স্ক্রল করলে কাচের মতো ঝাপসা। আলোর রং কর্মী নিজে বাছেন — Violet & pink, Warm orange বা Sky blue; না বাছলে থিমের রং (Classic → Sky blue, Apple Glow → Violet, Orange → Warm orange)। পছন্দটা এই ডিভাইসেই থাকে (localStorage `mpr_header_glow`, `<html data-glow>`), server-এ কিছু যায় না। Desktop আগের মতোই।

**ফোনের Self Service তালিকার card (`src/components/SelfCard.tsx`):** উপরের সব পাতায় তালিকার প্রতিটি জিনিস (দিন, claim, ছুটি, task, target, আবেদন, payslip, asset, SIM, letter, alert, grievance…) Employee Directory-র card-এর মতো — হালকা রঙিন gradient, গোল কোণ, বাঁয়ে গোল আইকন/আদ্যক্ষর, নাম আর এক লাইনের বিবরণ, নিচে ছোট chip, ডানে গোল বোতাম। রং অবস্থা অনুযায়ী: সবুজ = হয়ে গেছে / On time / Paid, হলুদ = অপেক্ষায় / Delay / চলছে, গোলাপি = Absent / Rejected / Overdue, বেগুনি-নীল-আকাশি = অবস্থা নেই এমন সাধারণ তালিকা; Weekend / Holiday / বন্ধ জিনিস হালকা। শুধু phone-এ; desktop-এর তালিকা আগের মতোই।

**Employee Directory-র person card (`EmployeeDirectory.tsx` `EmployeeContactCard`):** কারো নামে চাপলে liquid-glass card — ফোনে নিচ থেকে ওঠা sheet, computer-এ দুই কলাম। ছবির কোণে Active / Inactive বিন্দু, ID-তে চাপলে copy; Call, Email আর Chat বোতাম (Chat শুধু যখন নিজের ও তাঁর দুজনেরই Chat চালু: `POST /api/chat/rooms` direct, তারপর `credence:open-chat-room` event-এ App Chat সেই কথোপকথনে খোলে)। Mobile / Phone ঘরে কয়েকটা নম্বর একসাথে থাকলে (কমা, slash, এমনকি কিছু ছাড়াই জোড়া লাগানো ১১ অঙ্কের নম্বর) প্রতিটা আলাদা লাইনে, একই নম্বর একবার, `01896-055404` রূপে, পাশে Copy ও Call (`src/lib/phoneNumbers.ts`)। Directory-র card / তালিকাতেও প্রথম নম্বরটাই এভাবে দেখায়।

**নতুন profile ছবি — Superadmin-এর অনুমোদন:** Personal Data-য় নতুন ছবি দিলে সেটা সাথে সাথে বসে না — `profile_photo_requests`-এ "অপেক্ষায়" থাকে, পুরনো ছবিই সবখানে দেখায়; Personal Data-য় নতুন ছবিসহ "New photo waiting for approval" আর **Cancel request**। আবার নতুন ছবি দিলে অপেক্ষার ছবিটাই বদলে যায় (একটাই অনুরোধ)। সব Superadmin alert পান ("New Profile Photo to Approve"), Admin Panel → Users → **Photo approvals** (অপেক্ষার সংখ্যাসহ; alert চাপলেও খোলে): পুরনো আর নতুন ছবি পাশাপাশি, **Approve** করলে নতুন ছবি বসে, **Reject** করলে কারণ লিখতে হয় আর পুরনো ছবি থাকে; দুই ক্ষেত্রেই কর্মী alert পান, Reject-এর কারণ Personal Data-য় দেখায়। সিদ্ধান্তের পর অনুরোধের ছবির কপি মুছে যায়। Superadmin-এর নিজের ছবি আর onboarding চলাকালীন joiner-এর ছবি (HR পুরো onboarding দেখে) সরাসরি বসে। **ছবির নিয়ম (৩ ধাপ, `PhotoRulesSheet.tsx`, লেখা English):** যাঁর ছবিতে অনুমোদন লাগে (`photo_needs_approval`), তাঁর ক্যামেরা বোতাম আর Personal Data-র নীল badge "New photo shows after Superadmin approval · Photo rules" আগে খোলে liquid-glass নির্দেশনা — ১) What a good photo looks like (ধূসর পাসপোর্ট-ধাঁচের নারী ও পুরুষ reference, ✓ Good, আর ৪টা নিয়ম), ২) These will be rejected (সাদা পেছনে ছেলে / মেয়ের কার্টুন, ওপরে লাল ✕: Sunglasses / mask / cap, Group / someone else, Blurry / dark, Flowers / nature / logo, Filters / stickers, Too far away — চাপলে কারণ; আর Text / frame, Old photo), ৩) Confirm and pick ("This is a clear, recent photo of me" সুইচ চালু করলে তবেই **Take photo** — সামনের ক্যামেরা — বা **Gallery**)। Superadmin Reject-এ একই নিয়মের তালিকা থেকে এক চাপে কারণ বসান (`PHOTO_REJECT_REASONS`), তাই কর্মী যে নিয়ম দেখেছেন সেই লেখাতেই কারণ পান। API: `POST /api/profile/photo` (→ `pending`), `GET/DELETE /api/profile/photo/pending`, `GET /api/profile/photo-requests`, `GET …/:id/image`, `POST …/:id/approve|reject` (`profileRoutes.ts`)।

## Employee Tracking: কে কাকে দেখবে

Admin Panel → Users → Module Access → Employee Tracking টিক দিলে নিচে "Who they can see on Employee Tracking" খোলে: বিভাগের checklist আর "Add an employee" (নাম · Employee ID · পদ · বিভাগ লিখে খোঁজা)। কিছু বাছা না থাকলে ওই অ্যাকাউন্ট সবাইকে দেখে; বাছা থাকলে শুধু টিক দেওয়া বিভাগের কর্মী আর আলাদা করে যোগ করা কর্মীরা (`PUT /api/users/:id/tracking-scope`, `TrackingScope.ts`)। এই সীমা live map, Currently Tracked / Not Tracked, notice পাঠানো, Notice Report, path history, Stay Report ও Live Follow-এ সার্ভারেই বসে। বিভাগের নাম বদলালে সীমাও সাথে বদলায়।

**Employee Tracking পাতা (Live):** পুরো চওড়া ধূসর map, তার উপর ভাসমান "Right now" কার্ড — Under tracking now / Not tracked / On the move, আর গত ৩০ মিনিটের প্রতি মিনিটের location update-এর bar chart (`GET /api/tracking/status`-এর `updates_per_minute`, শুধু ওই অ্যাকাউন্টের Tracking সীমার মানুষের ping গোনা হয়)। নিচে চারটা কার্ড: Under tracking (বিভাগ অনুযায়ী), Not tracked (বিভাগ অনুযায়ী, Send notice — শুধু যাঁর Notices module আছে, Notice Report), Employees by place (গত ২০ মিনিটের location, ~১০০ মিটারের মধ্যে এক জায়গা, ঠিকানা Nominatim থেকে), Phone status (battery ১৫%-এর নিচে, GPS বন্ধ, battery saver, "While using the app", অনুমতি সরানো, অ্যাপ বন্ধ…), আর Reporting now তালিকা (map-এ দেখাও, path, Live Follow)। প্রতিটা কার্ড ছোট (minimize) করা যায়, "Collapse all cards / Expand all" আছে; কোনটা ছোট তা ওই ব্রাউজারে মনে থাকে। নতুন কোনো অনুমতি নেই — সবই আগের `tracking` module + Read layer আর Tracking সীমার ভিতরে।

**সবচেয়ে কাছের project আর নিজের Branch থেকে দূরত্ব (১৮ নভেম্বর):** `GET /api/tracking/live` প্রতিটা মানুষের শেষ location-এর সাথে পাঠায় `nearest_project` (কোম্পানির location দেওয়া সব project-এর মধ্যে সবচেয়ে কাছেরটা, সোজা-লাইন দূরত্ব; project-এর radius-এর ভেতরে = At site, radius না থাকলে ২০০ m; ১ km-এর মধ্যে = Near; নাহলে Away) আর `own_branch` (Employee record-এর Branch, তার location ও radius থেকে দূরত্ব: At own branch / Away from branch; Branch-এর location না থাকলে শুধু নাম), সাথে Employee ID, পদবি, Department। Reporting now-এর প্রতিটা নামের পাশে দুটো ঘর (Nearest project, Own branch); Employees by place-এর প্রতিটা জায়গার নিচে কাছের project ও কতজন নিজের branch-এর বাইরে, আর **Open report** — full-screen liquid-glass report (`TrackingPlacesReport.tsx`): সময় (৩০ মিনিট / ২ ঘণ্টা / আজ), খোঁজা, Department, Project; ৭টা সংখ্যা (Everyone, At a project, Near, Away, At own branch, Away from branch, Not reporting — চাপলে ছাঁকে); By place / By project / By person; Excel (তিনটা sheet) ও PDF। Map-এ "Projects" বোতাম: প্রতিটা project-এর জায়গা (কমলা বিন্দু) আর radius-এর বৃত্ত (`GET /api/tracking/sites`, যেটা location ছাড়া project-গুলোর নামও দেয় — report-এ সতর্কতা হিসেবে দেখায়)। নতুন অনুমতি নেই: Employee Tracking-এর আগের `tracking` module + Read layer, আর Tracking সীমার মানুষই।

**তালিকা থেকে একজনের অবস্থান:** Dashboard-এর "Currently Under Tracking" / "Currently Not Tracked" কার্ড (ফোনে Employee Tracking tile) আর Employee Tracking পাতার বিভাগভিত্তিক তালিকায় যার একবারও location এসেছে, তার সারিতে চাপলে map popup খোলে (`TrackingPersonMap.tsx`, liquid-glass): সর্বশেষ অবস্থান (`GET /api/tracking/latest?user_id=`, accuracy-র বৃত্ত), আজকের পরিষ্কার পথ (`/api/tracking/history`, `cleanPath`), ঠিকানা, কত মিনিট আগে ("Live" ২০ মিনিটের মধ্যে হলে), battery, fake GPS হলে সতর্কতা; খোলা থাকলে প্রতি ৩০ সেকেন্ডে নতুন করে আনে। "Google Maps" আর "Full path & live follow" — শেষেরটা Employee Tracking পাতায় ঐ কর্মীর পুরো পথ খোলে (Live Follow সেখান থেকেই)। নতুন অনুমতি নেই: একই `tracking` module + Read layer + Tracking সীমা।

**"Under tracking now" আর সবুজ বিন্দু একই নিয়মে:** গত ২০ মিনিটে যার location এসেছে, সে সবসময় Under tracking-এ গোনা হয় — map ও Reporting now-এর সবুজ বিন্দুর মতোই। আগে এমন কেউ বাদ পড়ত, যদি তার account-এ Employee Tracking switch বন্ধ থাকত (যেমন Superadmin, যার ping সবসময় যায়), বা ফোনের শেষ heartbeat অন্য কিছু বলত। তাতে সবুজ ৪–৫ জন থাকলেও সংখ্যা ১ দেখাত। যে login account location পাঠাচ্ছে কিন্তু কোনো active employee-র সাথে যুক্ত নয় (`all_employees.user_id`), সে-ও এখন গোনা হয়, বিভাগ "No employee record" নামে। শুধু যে সবাইকে দেখতে পারে, তার জন্য — Tracking সীমা থাকলে এমন account দেখায় না। নতুন location না থাকলে আগের মতোই ফোনের heartbeat দিয়ে বিচার হয় (দাঁড়িয়ে থাকা, GPS বন্ধ, অনুমতি নেই…)।

**Map থেকে Live:** map-এ কারো ছবিতে চাপলে ছোট card খোলে (নাম, কত আগে, battery) আর দুটো বোতাম — **● Live** (সেই মানুষের Live Follow popup খোলে) ও **Path** (তাঁর চলার পথ)। নাম লেখা হিসেবেই বসে, HTML হিসেবে নয়। **Live all** (map-এর ডান কোণে): map-এ যাঁরা দেখা যাচ্ছেন (খোঁজা থাকলে শুধু তাঁরা, সর্বোচ্চ ১০০ জন) সবার ফোন একসাথে live হয় (`POST /api/tracking/live/watch-many`, ৪৫ সেকেন্ড পরপর নবায়ন; বন্ধ করলে বা পাতা ছাড়লে `unwatch-many`)। প্রতিটা নতুন অবস্থান socket-এ আসে, ২ সেকেন্ড পরপর একসাথে map-এ বসে; বোতামে কত সময় বাকি দেখায়, ১৫ মিনিট পর নিজে বন্ধ হয় — live অবস্থায় ফোনের battery বেশি খরচ হয়। দুটোই Live Follow-এর মতো শুধু `tracking` module-এর **live** layer থাকলে (UI-তে না থাকলে বোতাম দেখায় না, server-ও আটকায়), আর শুধু ওই অ্যাকাউন্টের Tracking সীমার মানুষ (সীমার বাইরের id চুপচাপ বাদ যায়)।

## একই ফোনে account বদল

Log out করে অন্য account-এ ঢুকলে header, drawer ও Profile-এর ছবি নতুন account-এর আসে: `useProfilePhoto` token বদলালে আগের ছবি সাথে সাথে মুছে দেয় আর browser cache ছাড়া আনে; সার্ভার নিজের ছবির উত্তর `no-store` পাঠায়। নতুন account-এর ছবি না থাকলে নামের আদ্যক্ষর দেখায়।

## Android app update

```mermaid
flowchart TD
  A([HR: নতুন APK রাখে server-এর downloads/ ফোল্ডারে]) --> V["server APK-এর ভেতর থেকে versionCode পড়ে<br/>GET /api/app/android-latest"]
  O([কর্মী app খোলে]) --> C{"server-এর APK কি ফোনের app-এর<br/>চেয়ে নতুন? (App.getInfo().build)"}
  V --> C
  C -- না / আজ Later চেপেছে --> N["কিছু দেখায় না"]
  C -- হ্যাঁ --> R{"ফোনের app min_version_code-এর<br/>চেয়ে পুরনো? (default: ১৪ নভেম্বরের আগের)"}
  R -- হ্যাঁ --> Q["Update required: Later / বন্ধ নেই,<br/>update না করলে app চলে না"]
  R -- না --> P{"ফোনের app কতটা পুরনো?"}
  P -- versionCode 1 (এই ব্যবস্থার আগের APK) --> L["Update popup: link Copy / Share<br/>→ Chrome-এ খুলে install"]
  P -- নতুন APK --> U["Update popup: Update now<br/>→ ফোনের browser নামায় → Install"]
  P -- AppUpdater-সহ APK (১৮ নভেম্বর থেকে) --> I["Update now → app-এর ভেতরেই download (%)<br/>→ প্রথমবার: Allow from this source<br/>→ Android-এর Install পর্দা → Update"]
  I -- download ব্যর্থ --> F["Try again / Download in browser"]
```

- **App-এর ভেতর থেকেই update (১৮ নভেম্বর, নতুন APK):** `AppUpdaterPlugin.java` (`src/lib/appUpdater.ts`) নতুন APK app-এর cache-এ নামায়, popup-এ কত % আর কত MB দেখায় (Cancel চাপা যায়, তখন Later থাকে না)। নামানো শেষে Android "Install unknown apps" অনুমতি না দেওয়া থাকলে popup "Allow and install" দেখায়: Settings-এর সেই পাতা খোলে, "Allow from this source" চালু করে ফিরলে সাথে সাথে Android-এর নিজের "Do you want to update this app?" পর্দা খোলে; একবার চালু করলে পরের update-এ আর চায় না। Android নিজে সবসময় একবার Update চাপতে বলে — Play Store ছাড়া কোনো app নিঃশব্দে update হয় না। নতুন version-এ app চালু হলে উপরে একবার "CredenceHR updated to …" দেখায়। নামানো ব্যর্থ হলে কারণসহ "Try again" আর "Download in browser" (আগের পথ)। যে APK-তে এই plugin নেই সেগুলো আগের মতোই browser-এ পাঠায়, তাই সবাইকে শেষবার একবার browser দিয়ে update করতে হবে।

- প্রতিটা build-এর versionCode আগেরটার চেয়ে বড় (২০২৬-এর ১ জানুয়ারি থেকে কত মিনিট, `android/app/build.gradle`)। GitHub আর Android Studio দুই জায়গাতেই এক নিয়ম।
- পর্দাগুলো server থেকে আসে, তাই এই popup-এর আগে বানানো পুরনো APK-তেও popup দেখায় (`src/components/AppUpdatePrompt.tsx`)। শুধু এক চাপে নামানোটা নতুন APK-তে হয় (`MainActivity.java`-র DownloadListener)।
- **Update required (১৭ নভেম্বর):** `GET /api/app/android-latest` এখন `min_version_code` দেয় — default 456877, অর্থাৎ ১৪ নভেম্বর ২০২৬-এর আগে বানানো app (Employee Tracking-এ "Old app — update needed"); server-এর `ANDROID_MIN_BUILD` দিয়ে বদলানো যায় (0 = কাউকে বাধ্য করা হয় না), আর server-এর APK-এর versionCode-এর বেশি কখনো নয়, তাই update করার মতো কিছু থাকলেই চাওয়া হয়। ফোনের app এর চেয়ে পুরনো হলে popup-এর নাম "Update required", বন্ধ করার বোতাম আর "Later" নেই, সব পর্দার উপরে থাকে — update না করে app ব্যবহার করা যায় না (versionCode 1-এর app link Copy / Share করে)। পর্দা server থেকে আসে বলে পুরনো app-ও এটা দেখায়; তবে পুরনো app-এর নিজের (native) tracking service আগের মতো চলতে পারে যতক্ষণ না update হয়।
- "Later" চাপলে ওই version-এর জন্য এক দিন আর দেখায় না। Popup সব app ব্যবহারকারীর জন্য, কোনো অনুমতির দরকার নেই, কারণ APK নিজেই লগইন পাতায় সবার জন্য খোলা।
- **iPhone:** App Store ছাড়া iPhone-এ app দেওয়া যায় না (Apple-এর সই লাগে)। তাই iPhone/iPad-এ login পাতা Safari-র "Add to Home Screen"-এর তিন ধাপ দেখায় (`AddToHomeScreen.tsx`), আর একই web app আইকন থেকে পুরো পর্দায় খোলে (`manifest.webmanifest`)। Home Screen থেকে খুললে APK বা iPhone কোনো বোতামই দেখায় না। Phone-এর width-এ web header-ও app-এর মতো purple (আগে সাদা ছিল, status bar-ও সাদা দেখাত)। iPhone-এ notification আসে Web Push দিয়ে (iOS 16.4+, শুধু Home Screen থেকে খোলা app-এ); Apple-এর push সার্ভার VAPID-এর `sub`-এ `example.com` নেয় না, তাই `WEB_PUSH_CONTACT` না থাকলে সাইটের নিজের ঠিকানা যায়।
- **ফাইল নামানো (PDF / Excel) app-এ:** APK আর iPhone app-এর WebView ব্রাউজারের মতো ফাইল নামায় না, তাই সব Excel (`saveWorkbookCrossPlatform`) আর PDF (`savePdfCrossPlatform`, `src/lib/saveFile.ts`) app-এ ফাইলটা ফোনে রেখে Share sheet খোলে (Save to Files / Downloads, Drive, WhatsApp…); ব্রাউজার আর Home Screen web app-এ সাধারণ download।
- **AI Assistant-এর কণ্ঠ iPhone-এ:** iPhone শুধু আঙুলের চাপে শব্দ বাজাতে দেয়, আর Bangla device voice নেই বলে উত্তর আসে server থেকে কয়েক সেকেন্ড পরে। তাই 🎤 আর "শুনুন" চাপার মুহূর্তেই একটা নীরব শব্দ বাজিয়ে একটাই audio player চালু রাখা হয় (`unlockAudio`, `src/lib/assistantVoice.ts`), পরের সব অংশ সেটাতেই বাজে।
- **AI Assistant-এর কণ্ঠে লাইনের ফাঁকে শব্দ নেই:** Gemini-র কণ্ঠ কয়েক টুকরোয় আসে। আগে প্রতিটা টুকরো `<audio>`-এর src বদলে বাজত, তাই প্রতিবার ফোনের sound output বন্ধ হয়ে আবার খুলত, আর লাইনের ফাঁকে রেডিওর মতো খসখস শব্দ শোনা যেত। এখন সব টুকরো একটাই চালু Web Audio context-এ পরপর বসানো হয় (`assistantVoice.ts`): প্রতিটার দুই মাথায় ১২ ms fade, মাঝে ০.১২ সেকেন্ড নিঃশব্দ বিরতি। Web Audio না থাকলে বা চালু না হলে আগের মতো `<audio>`-তে বাজে।

## Approval Chain → Templates: Request Type হারিয়ে যেত না আর

আগে প্রতিবার server চালু হওয়ার সময় `approval_templates` / `employee_template_assignments`-এর `request_type` ENUM প্রথমে পুরনো ছোট তালিকায় (conveyance, leave, timesheet, asset) নামিয়ে তারপর বড় করা হতো। যে MySQL / MariaDB-এ sql_mode strict নয় (অনেক shared hosting), সেখানে ছোট করার ধাপেই Vehicle Requisition, Mobile Limit Request আর Loan / Advance-এর template ও assignment-এর type খালি ('') হয়ে যেত — save হতো, কিন্তু restart-এর পর তালিকা থেকে উধাও। একই কারণে `vehicle_requisitions.status`-এর 'assigned' / 'expired' ride-ও খালি হয়ে যেত। এখন `enumWiden.ts` (`widenEnum`) কলামের বর্তমান তালিকা পড়ে শুধু যা নেই তা যোগ করে, কখনো কোনো মান বাদ দেয় না। চালু হওয়ার সময় আগে খালি হয়ে যাওয়া template-এর type ফিরিয়ে আনা হয় (যে approval request-এ ব্যবহার হয়েছে, অন্য assignment, Vehicle Maintainer layer, শেষে নাম দেখে); না বোঝা গেলে log-এ লেখা থাকে, Templates থেকে আবার set করতে হয়। খালি ride status `expired_at` থাকলে 'expired', না হলে 'assigned' হয়।

## Server চালু হলে কী বদলায় না

server চালু হওয়ার সময়ের এককালীন কাজগুলো এখন একবারই চলে; কোনটা হয়ে গেছে তা `startup_migrations`-এ লেখা থাকে (`startupOnce.ts`)। আগে প্রতি restart-এ: শুধু Head office-এর জন্য দেওয়া holiday / weekend Project site-এর calendar-এও কপি হয়ে যেত; কোনো Request Type-এর সব template মুছে দিলে পুরনো Approval Chain থেকে "Migrated Global Chain" template আবার তৈরি হতো; আর Superadmin-এর নিজে বদলানো password ও নাম `.env`-এরটায় ফিরে যেত। এখন Holiday-এর কপি একবারই হয় (Project site calendar খালি থাকলে), template migration একবারই (কোনো template না থাকলে), আর `.env`-এর `ADMIN_PASSWORD` / `ADMIN_NAME` বসে শুধু যখন `.env`-এ সেগুলো বদলানো হয়েছে — তাই password ভুলে গেলে `.env` বদলে restart করলে আগের মতোই নতুনটা বসে। Role সবসময় superadmin রাখা হয়।

## Vehicle Management → Ride Requests: approver এখান থেকেই সিদ্ধান্ত দেন

Admin Panel → Vehicle Management → **Ride Requests** board-এ যে request **এই account-এর approval-এর অপেক্ষায়** (তার নিজের queue, `GET /api/my-approvals`), তার card-এ "Waiting on you" অংশ: Remarks, **Approve**, **Reject** (Remarks লাগে, নিশ্চিত করতে বলে)। শেষ Layer হলে **Approve & assign vehicle** — vehicle আর driver বেছে **Approve & confirm ride** চাপলে approval শেষ আর ride confirm একসাথে (`PUT /api/vehicles/requisitions/:id/approve-and-assign`); শুধু approve করতে **Approve only** (তারপর আগের মতো Assign Vehicle & Driver)। শেষ Layer "Vehicle Maintainer" হলে শুধু Assign Vehicle & Driver (assign-ই approval)। অন্যের অপেক্ষায় থাকা request আগের মতো শুধু অবস্থা দেখায়। Server আগের মতোই যাচাই করে request সত্যিই এই account-এর অপেক্ষায় কিনা (`performApprovalAction`, approve-and-assign) — নতুন কোনো অনুমতি নেই (`VehicleManagementAdmin.tsx`)।

## Book a Ride: start না হওয়া ride বাতিল ও বন্ধ

- **Cancel:** ride শুরু হওয়ার আগ পর্যন্ত বাতিল করা যায়। Pending — rider নিজে। Approved কিন্তু গাড়ি দেওয়া হয়নি — rider, যিনি শেষ approve করেছেন, বা Vehicle Management / Vehicle Maintainer; যাঁরা গাড়ি দিতেন তাঁরা জানেন যে আর গাড়ি লাগবে না। গাড়ি ও driver দেওয়া কিন্তু Start Ride হয়নি — rider, driver, যিনি গাড়ি দিয়েছেন বা Vehicle Management; গাড়িটা সঙ্গে সঙ্গে ছাড়া পায় (নতুন booking-এ বাছা যায়), rider / driver জানেন। Book a Ride → Ride Status-এ "Cancel Request", Approved by Me / My Trips-এ আর Admin Panel → Vehicle Management → Ride Requests-এ "Cancel Ride"। শুরু হয়ে যাওয়া ride বাতিল হয় না (Complete করতে হয়)।
- **কেউ start না করলে:** গাড়ি দেওয়া ride-এর শুরুর সময় এলে driver ও যিনি দিয়েছেন একবার reminder পান। পরিকল্পিত শেষ সময় (শুরু + আনুমানিক ঘণ্টা) পেরিয়ে Ride deadline-এর grace time-ও চলে গেলে ride নিজে থেকে "expired" হয়ে বন্ধ হয়, গাড়ি ছাড়া পায়, আর rider ("দরকার হলে আবার book করুন"), driver ও যিনি দিয়েছেন — সবাই "Ride Closed — Never Started" alert পান (`VehicleManagementRoutes.ts` expireOverdueRides)। আগে এমন ride চিরকাল গাড়ি আটকে রাখত।
- **Est. Duration:** Book a Ride, Direct Book আর Emergency Requisition-এ সময় বাছা যায় 15 / 30 / 45 মিনিট, 1 ঘণ্টা থেকে 6 ঘণ্টা, Half day (4 ঘণ্টা), Full day (8 ঘণ্টা), বা Custom (যত মিনিট বা ঘণ্টা) — `DurationPicker.tsx`। রাখা হয় ঘণ্টায় (`estimated_duration_hours`), দেখানো হয় "45 min", "1 hr 30 min", "Half day (4 hrs)" (`src/lib/rideDuration.ts`)। server নেয় ৫ মিনিট থেকে ২৪০ ঘণ্টা (১০ দিন)।
- **Approve Application: আলাদা কার্ড, ফিল্টার আর আগের ধাপ:** প্রতিটা request নিজের কার্ডে (মাঝে ফাঁক); কার্ডের মাথায় ক্রমিক নম্বর, **Submitted তারিখ-সময়**, কতদিন অপেক্ষায় (আজ সবুজ, ১–২ দিন হলুদ, ৩+ দিন লাল) আর Layer। তালিকার উপরে **ফিল্টার**: নাম / Employee ID / Designation / Department / লেখা দিয়ে খোঁজা, ধরন অনুযায়ী চিপ (যা অপেক্ষায় আছে শুধু সেগুলো, সংখ্যাসহ; Leave-এর তিন রকম এক চিপে), Waiting (Today / ১–২ দিন / ৩+ দিন), Submitted (আজ / ৭ দিন / ৩০ দিন / নিজে তারিখ), কে পাঠিয়েছেন (`SearchSelect`, Name · ID · Designation · Department), Sort (পুরোনো আগে — default, বা নতুন আগে); ফোনে খোঁজা + "Filters" popup (liquid-glass)। Select all / Approve selected শুধু যা দেখাচ্ছে তার ওপর। প্রতিটা কার্ডে **"Before it reached you"** (computer-এ কার্ডের ডানদিকে, ফোনে details-এর নিচে): আগের প্রতিটা Layer-এ কে (নাম, Designation / Department), Approved / Returned / Rejected, কখন, Remarks, আর কী বদলেছেন — Bill Claim-এ Approved amount আগে → পরে, Asset-এ item-এর qty / নাম / যোগ / বাদ; শেষে "Now waiting on you"। লম্বা হলে শেষের দুই ধাপ খোলা (যে ধাপে বদল বা Return আছে সেটাও), বাকিগুলো "N earlier steps — show"-এ; লম্বা মন্তব্য দুই লাইনে, চাপলে পুরোটা। Data: `GET /api/my-approvals`-এর প্রতিটা item-এ `trail` (approval_requests.actions_json + asset_requisition_events) আর `requested_by_code / _designation / _department` — নতুন route বা অনুমতি নেই, শুধু এই approver-এর নিজের তালিকার request।
- **Attachment অ্যাপের ভেতরেই দেখা:** Bill Claim (আর অন্য request)-এর attachment চাপলে নতুন tab নয় — অ্যাপের নিজের liquid-glass popup খোলে (`AttachmentViewer.tsx`): ছবি সরাসরি (চাপলে বড়), PDF পাতায় পাতায় (pdf.js, APK-তেও চলে), অন্য ফাইলে "Download"। Download ব্রাউজারে সাধারণ download, APK / iPhone app-এ Share sheet (`saveBlobCrossPlatform`, saveFile.ts)। আগে নতুন tab-এ খুলত, যা APK-র WebView-এ কিছুই করে না আর ফোনের browser প্রায়ই আটকে দেয়। কোথায়: Approve Application / Pending Approvals-এর কার্ড ও Details popup (`RequestDetails.tsx`, `/api/approval-details/file`), আর claim করা ব্যক্তির Bill Claim details (`BillClaimDetailModal.tsx`, `/api/bill-claims/:id/file`)। একই route, একই অধিকার যাচাই — নতুন অনুমতি নেই।
- **হস্তান্তরের শেষ Layer-এ Reject:** Asset Requisition-এর "Asset Fulfiller" আর Vehicle Requisition-এর "Vehicle Maintainer" Layer-এ approver আগে শুধু Fulfill & Hand Over / Assign & Confirm পেতেন, Reject ছিল না। এখন Self Service → **Approve Application**-এ সেই কার্ডে কারণ লেখার ঘর আর **Reject** — কারণ (যেমন "stock-এ নেই", "গাড়ি ফাঁকা নেই") না লিখলে হয় না, তারপর নিশ্চিত করতে বলে (`confirmDialog`, লাল)। একই `POST /api/my-approvals/:id/act` (`rejected`), server আগের মতোই যাচাই করে request এই approver-এর অপেক্ষায় কিনা; employee-র requisition / ride rejected হয়, কারণ দেখেন। Dashboard-এর Pending Approvals কার্ড আগের মতো (সেখানে যোগ করা হয়নি)। নতুন অনুমতি নেই — সেই Layer-এর approver হওয়াটাই অনুমতি।
- **Approve Application-এ ride:** Vehicle Requisition-এর card-এ route-এর নিচে কবে (তারিখ · সময় · Est. duration) আর Purpose দেখায় (`/api/my-approvals`-এর `vehicle_requisition_details`)। Vehicle Maintainer layer-এর "Assign Vehicle & Driver"-এর driver তালিকা অন্য সব Assign form-এর মতোই Inventory → Drivers থেকে আসে (কে ফাঁকা, কার License শেষ পাশে লেখা)।

## অপেক্ষায় থাকা অনুমোদন: Supervisor বা approver বদলালে

Leave, Conveyance, Mobile Limit, Loan / Advance, Timesheet, Asset ও Vehicle — Approval Engine-এর সব আবেদন এখন যাঁর কাছে থাকার কথা তাঁর কাছেই যায়, জমা দেওয়ার পরে কিছু বদলালেও (`server.ts` reconcilePendingApprovals, `approvalReconcile.ts`)। Supervisor / Department Supervisor বদল, কাউকে block বা inactive করা (Job Status Resigned / Terminated সহ), কর্মী transfer, Template বদল — যেকোনোটা save হলেই মিলিয়ে নেওয়া হয়, আর প্রতি ২ মিনিটে একবার এমনিও।

- **Supervisor-এর ধাপে অপেক্ষায়:** কর্মীর এখনকার active Supervisor-এর কাছে চলে যায়; তিনি "Approval waiting on you" পান, কর্মী জানেন কার কাছে গেল। আগের Supervisor যা approve করে ফেলেছেন তা যেমন ছিল থাকে। কোনো active Supervisor না থাকলে Template-এর প্রথম Layer-এ যায়; Template-ও না থাকলে "No approver set" — Superadmin alert পান ও নিজে সিদ্ধান্ত দিতে পারেন, আর Supervisor বসানো হলেই নিজে থেকে তাঁর কাছে চলে যায়। Emergency Requisition-এ হাতে বাছা approver Supervisor বদলেও থাকেন, শুধু inactive হলে সরে।
- **Template Layer-এ অপেক্ষায়:** Layer-এর লোক প্রতিবার Template থেকে পড়া হয়, block / inactive কাউকে approver ধরা হয় না। Layer-এ একজনও active না থাকলে Superadmin একবার alert পান ("Approval stuck — nobody active on the Layer"), Approve Application-এ "Layer N has nobody active — you decide as Superadmin" দেখে সিদ্ধান্ত দিতে পারেন। Layer-এ কাউকে যোগ করলে (বা কেউ আবার active হলে) তিনি alert পান আর আবেদন তাঁর Approve Application-এ আসে। চালু Layer-এ নতুন কাউকে যোগ করলেও তিনি জানতে পারেন কোন আবেদন সেখানে অপেক্ষা করছে।
- **Ad-hoc approver** inactive হলে আবেদন Layer-এ ফিরে আসে।
- **নতুন আবেদন** কখনো block / inactive Supervisor-এর কাছে যায় না।

## Remote Attendance: একাধিক check-in project, তারিখসহ

Admin Panel → Users → Module Access → **Allowed projects for check-in**-এ একজনের জন্য এখন একাধিক project দেওয়া যায়, প্রতিটার নিজের From / To তারিখ (ফাঁকা = সীমা নেই) — `AttendanceProjects.ts`, টেবিল `user_attendance_projects`।

- **Any project** (তালিকা খালি) = আগের মতো যেকোনো project-এ check-in। **Only these projects** = শুধু তালিকার যেসব project-এর তারিখের মধ্যে আজকের দিন পড়ে। তালিকা আছে কিন্তু আজ কোনোটা চালু নেই → check-in হয় না। **(১৮ নভেম্বর ঠিক করা):** আগে সাধারণ User-এর ক্ষেত্রে "Any project" মানে ছিল শুধু তাঁর Project access (`user_project_permissions`, Budget / MPR-এর জন্য দেওয়া) — তাই project access না থাকা User-এর Dashboard-এ My Attendance card দেখাত না, check-in-ও হত না। এখন Any project মানে সবার জন্যই কোম্পানির যেকোনো project (`getAllowedProjectIds`, `AttendanceRoutes.ts`); দূরত্ব-যাচাই (project-এর radius) আগের মতোই।
- Chip-এ চাপলে From / To popup খোলে; মেয়াদ শেষ হওয়া project ধূসর, শীঘ্রই শেষ হবে এমনটা হলুদ দেখায়। একসাথে অনেকজনকে: Users → বাছাই → **Check-in projects…** (Add / Remove / Make it the list)।
- **ফোনে check-in / check-out:** My Attendance কার্ডে project বাছার ঘর নেই। একটাই চালু project থাকলে সেটাই। একাধিক থাকলে In বা Out-এর Set Now চাপলে GPS দিয়ে যে project-এর radius-এর ভেতরে আছেন সেটা নিজে বাছা হয়; In আর Out আলাদা project-এ দেওয়া যায়।
- **নিজের project-এর বাইরে থেকে হাজিরা (approval সহ):** নিজের কোনো check-in project-এর radius-এর ভেতরে থাকলে আগের মতোই সাধারণ In / Out, সাথে সাথে হাজিরা। বাইরে থাকলে (অন্য কারো project-এ, বা কোনো project-এর এলাকাতেই না) আর আটকায় না: map-এ হলুদ সতর্কবার্তা, **কারণ লেখা বাধ্যতামূলক**, বোতাম "Send for approval"। তখন `attendance`-এ কিছু লেখা হয় না — `attendance_corrections`-এ একটা অনুরোধ হয় (`offsite_in` / `offsite_out`, কোথায় দেওয়া: অক্ষাংশ, দ্রাঘিমাংশ, দূরত্ব, জায়গার নাম; remarks-এ "[Off-site In: …] কারণ"), যা Timesheet → Correct Attendance-এর **একই approval chain** দিয়ে যায় (Conveyance claim-এর মতো: প্রথমে কর্মীর Supervisor, তারপর তাঁর Timesheet Approval Template-এর layer; Supervisor বা Template কোনোটাই না থাকলে "এখনো কোনো approver নেই" হয়ে অপেক্ষা করে — Superadmin সিদ্ধান্ত দিতে পারেন, আর Supervisor / Template বসালে অনুরোধ নিজে থেকে তাঁর কাছে চলে যায়; **কখনো নিজে থেকে approve হয় না**)। Approver-রা Approve Application / Pending Approvals-এ দেখেন, alert-এ "Off-site Attendance Awaiting Your Approval"। শেষ layer approve করলে `finalizeAttendanceCorrection` সেই সময় ও জায়গা `attendance`-এ লেখে — তখন থেকে হাজিরা হিসেবে গোনা হয় (report, বেতন, দেরি); reject হলে দিনটা আগের মতো থাকে। অপেক্ষার সময় কার্ডে In / Out-এর নিচে "Waiting for approval"; সেদিন আর In দেওয়া যায় না, আর নিজের project-এ এসে Out দিলে সেটা একই অনুরোধে যুক্ত হয় (`POST /api/attendance/check-in` / `check-out`-এ `offsite: true`, `AttendanceRoutes.ts` `offsitePunch`; `GET /api/attendance/day-status`-এর `pending_offsite`)।
- **কার্ডে কী দেখায় (`GET /api/attendance/day-status`):** In Time = দিনের প্রথম In, যেখানেই দেওয়া হোক, নিচে "at <project>" বা "Office device · <মেশিন>"। Out Time = In-এর পরের **দিনের শেষ punch**: যেকোনো project-এর Remote Check Out বা office মেশিনের (ZKTeco) punch, যেটা সবচেয়ে পরে, নিচে তার জায়গা। Dashboard-এর "Checked in at …" chip-ও একই হিসাব (`today-summary`)।
- **দিনে একটাই In:** এক project-এ In দেওয়ার পর অন্য project-এ আবার In দেওয়া যায় না ("You've already checked in today at …")। অন্য project-এ দেওয়া Out সেদিনের In-এর সারিতেই বসে, আর কোথায় দেওয়া হলো তা `attendance.check_out_project_id`-এ থাকে (Timesheet-এ `check_out_project_name`)। মেশিনে আগে Out থাকলেও পরে Remote Out দেওয়া যায় — শেষেরটাই দিনের Out।
- **Correct Attendance:** সেই দিনে যে project চালু ছিল শুধু সেগুলো বাছা যায়; একটাই থাকলে সেটা বসে যায়। server-ও একই যাচাই করে (অন্য project দিলে 403)। Data Import-এ project ফাঁকা থাকলে সেই দিনের একমাত্র চালু project ধরা হয়।
- **Office / Team Attendance-এর দিন সংশোধন:** অফিস মেশিন (ZKTeco) বা টিমের হাজিরার দিনের Timesheet সারির কোনো project নেই (`project_id` 0), অথচ সংশোধন সেদিনের `attendance` সারিতে লেখা হয়, যার project লাগে। তাই এমন দিন Absent দিনের মতো ধরা হয়: কর্মীর check-in project থেকে বাছা যায় (একটাই থাকলে নিজে থেকে বসে, কিছু জিজ্ঞেস করে না), আর In / Out আগের মতো সেদিনের সময় দিয়ে ভরা থাকে (`AttendanceCorrectionModal.tsx`)। আগে এখানে project 0 পাঠানো হতো আর server "Project is required." বলে ফেরাত; এখন project ছাড়া এলে "Pick the Project for this day."।
- পুরনো একক `users.attendance_project_id` প্রথম চালুতে একবার তালিকায় কপি হয়; এরপর তালিকায় ঠিক একটা project থাকলে সেটাই ওই ঘরে থাকে (পুরনো রিপোর্টের জন্য)।
- বদলাতে লাগে Users module + `edit_add` layer; সব বদল আগের মতো `user_access_audit`-এ।

- **অনুমোদিত off-site In / Out কার্ডে:** অনুমোদনের সময় আসল জায়গা `attendance.check_in_place` / `check_out_place`-এ লেখা হয় ("Outside every project area · 9.9 km from …"), আর My Attendance কার্ডে দেখায় "Off-site · …" — কাছের project-এর নাম নয়। off-site Out অনুমোদন হলে আগের অন্য project-এর `check_out_project_id` সরে যায়। পরে সাধারণ In / Out দিলে (বা সাধারণ Correct Attendance) সেই জায়গা মুছে যায়।

## হাজিরা: সব জায়গায় একই হিসাব

My Attendance card, Timesheet, Monthly / Daily Attendance Report (Department Summary, Custom Report, Admin Dashboard ও Assistant-সহ, যারা `computeMonthlyReport` থেকে নেয়) আর Payroll একই নিয়মে দিন গোনে:

- **GPS + অফিস মেশিন একই দিনে:** In = দুটোর মধ্যে আগেরটা, Out = সেই In-এর পরের **শেষ punch** (GPS Check Out বা মেশিনের যেকোনো punch)। আগে report ও Timesheet GPS-এর সারি থাকলে মেশিন দেখত না; এখন card-এর মতো (`dayPicture`)। Timesheet-এ সেদিন "Office Attendance" নামে একটা বাড়তি সারি আসে যা শুধু আগের In / পরের punch দেয়।
- **Site / Team Attendance (supervisor-এর team sheet):** নিশ্চিত (confirmed) Present / Late এন্ট্রি = সেদিন Present (আগমনের সময় In), Leave এন্ট্রি = Leave — কিছু না থাকলে, আর Weekend / Holiday-তে নয়; payroll যেভাবে গোনে। Report-এ উৎস "Team", Timesheet-এ "Team Attendance"। শুধু যাঁদের login আছে তাঁরা Monthly report-এ আসেন (আগের মতো); login-হীন site কর্মী Site Attendance, Employee 360 আর Payroll-এ।
- **Team-এর member নিজেও check in দিলে:** Site Attendance → Settings-এ "Use members' own check-in" (`site_attendance_settings.use_app_checkin`, শুরুতে চালু) চালু থাকলে supervisor-এর শিটে সেই member-এর পাশে নিজের check-in-এর সময় দেখায় ("App check-in 08:55", office device-এ দিলে "Device punch 09:32–18:05")। উৎস: সেদিনের Remote Attendance (`attendance`, তাঁর login) আর ZK punch (`zk_attendance_logs`, তাঁর Device PIN), দুটোর সবচেয়ে আগের In আর সবচেয়ে পরের Out। নতুন শিট খুললে তাঁরা আগে থেকেই mark করা থাকেন: shift / Late Policy-র grace-এর মধ্যে এলে P, পরে এলে L (আগমনের সময়সহ)। Supervisor শুধু দেখে Submit করেন; "Mark the rest present" এঁদের নিজের check-in দিয়েই mark করে। Supervisor A / LV দিলে লাল লেখা "— but marked Absent" আর "Use it" বোতাম দেখায়। জমার সময় server নিজে মিলিয়ে দেখে: আগমনের সময় নিজের check-in-এর সমান হলে entry-তে `from_app = 1` (phone-এর পাঠানো কিছু নয়)। HR-এর Today-তে "Checked in themselves" সংখ্যা, প্রতি team-এ কতজন, আর "Checked in, but marked Absent / Leave: …"; Register-এ সেই ঘরে সবুজ বিন্দু (Excel-এ `P*`)। গোনার নিয়ম আগের মতোই, নিজের check-in থাকলে সেটাই আগে (`SiteAttendanceRoutes.ts` `ownCheckIns`)।
- **Timesheet-এর calendar** (`GET /api/attendance/my-calendar`): কর্মীর নিজের Weekend / Holiday (Head Office বা Project site) তাঁর Duty Roster মিলিয়ে — roster-এর Off day ছুটি (Absent নয়), Holiday-তে shift থাকলে কাজের দিন; যোগদানের আগের দিন দেখায় না; team sheet-এর Leave দেখায় "Leave (team sheet)"।
- **বেতন বন্ধ হওয়া মাস:** যে বেতন-মাসে কর্মীর payroll **Processed বা Paid**, সেই মাসের কোনো দিনের Timesheet সংশোধন (আর বাইরে থেকে দেওয়া হাজিরা) নেওয়া হয় না, আর আগে থেকে অপেক্ষায় থাকা সংশোধন approve করা যায় না (কিছু লেখার আগেই আটকায়, তাই অনুরোধ অর্ধেক approve হয়ে থাকে না; reject করা যায়) — `PayrollRoutes.ts` `closedPayMonthFor`। বেতন-মাস ধরা হয় Payroll-এর salary month setting অনুযায়ী।

## Office Attendance: একাধিক ZKTeco মেশিন

Office Attendance → **Machines** popup-এ প্রতিটা মেশিন: নাম, office / branch / site, সংযোগ, PIN-এর ধরন, অবস্থা (Online / Quiet / Offline / Not heard from yet), শেষ কবে শোনা গেছে আর আজকের punch সংখ্যা (`zkMachines.ts`, `ZkMachinesModal.tsx`)।

- **Same network (LAN / VPN):** আগের মতো server নিজে মেশিন থেকে punch টেনে আনে (IP:port, `zkSync.ts`)।
- **Over the internet (Cloud push / ADMS):** দূরের সাইটের মেশিন নিজে punch পাঠায় — মেশিনে Menu → Comm. → Cloud Server Setting-এ server-এর ঠিকানা দিলে `/iclock/cdata`-তে আসে। VPN লাগে না। শুধু register করা, চালু, মিলে যাওয়া Serial number-এর মেশিনের punch নেওয়া হয় (আর "Only from this internet address" দেওয়া থাকলে শুধু সেই IP থেকে)।
- **PIN numbers:** *Same as the office* = punch যায় Employee-এর Device PIN-এর মালিকের কাছে (আগের মতো)। *Its own numbers* = এই মেশিনের PIN 15 অন্য কেউ হতে পারে; প্রতিটা PIN Unlinked PINs-এ আলাদা করে link করতে হয় (`zk_device_pins`)। link না হওয়া পর্যন্ত punch `M<machine>-<pin>` নামে জমা থাকে, link করলেই সেই কর্মীর হাজিরায় চলে যায়; মেশিন-ভিত্তিক PIN তালিকা আর unlink Machines popup-এ।
- **Offline alert:** সকাল ৭টা–রাত ৯টার মধ্যে কোনো চালু মেশিন এক ঘণ্টা কিছু না পাঠালে Superadmin ও Office Attendance module-এর লোকেরা একবার alert পান; মেশিন আবার শোনা গেলে alert আবার চালু হয়। Alert-এ চাপলে Admin Panel → Office Attendance খোলে, Machines popup খোলা অবস্থায় (alert type `zk_machine`; আগে Team Attendance-এ নিয়ে যেত)।
- মেশিন যোগ / বদল / মোছা Office Attendance module-এর (আগের মতো); PIN link / unlink "Link Device PINs" layer-এর।
- **নতুন Employee-র Device PIN = Employee ID:** Employees ফর্মে, HR Data Import-এ (নতুন সারি) বা Onboarding approve-এ নতুন Employee তৈরির সময় Device PIN ফাঁকা থাকলে Employee ID-ই PIN হয় — ZKT মেশিনে কর্মীকে এই ID দিয়েই enroll করা হয়। ওই PIN আগে থেকে অন্য কারও হলে: ফর্ম save আটকায় ও কার PIN বলে; Import সারি PIN ফাঁকা রেখে কারণ লেখে; Onboarding approve PIN ফাঁকা রাখে। App মেশিনে কোনো user পাঠায় না — মেশিনে enroll আলাদা।


## App খুললে কী লোড হয়

App (APK / iPhone / ব্রাউজার) খুললে শুধু Dashboard-এর কার্ডের ডাটা আসে। Check In/Out (তালিকাসহ), Bill Claim, Leave Application, Timesheet, Employee Directory, Notice Board-এর code আর ডাটা আসে সেই পাতা প্রথমবার খুললে; এরপর পাতাটা রেখে দেওয়া হয়, ফিরে এলে সঙ্গে সঙ্গে দেখায় (`UserPanel.tsx` seen)। PEPM-এর Budget / MPR No / entries আসে Budget, Jobs, Entries বা Job Edit খুললে। ফোনে শুধু ফোনের Dashboard আর ডেস্কটপে শুধু ডেস্কটপেরটা বসে (`src/lib/useMdUp.ts`) — আগে দুটোই বসে দুবার ডাটা আনত। Pending Approvals-এ গাড়ি ও driver-এর তালিকা আসে শুধু গাড়ি বসানোর মতো আবেদন থাকলে।

## MPR Edit Log — নতুন পাতা (১৭ নভেম্বর)

Admin Panel → PEPM Management → MPR Edit Log (`src/components/MprEditLog.tsx`, server `MprEditLogRoutes.ts`)। চারটা ভাগ:

- **Pending approvals** — Job Edit-এর Add MPR / Delete MPR / New Job অনুরোধ, আগের মতো Approve / Reject (`/api/job-edits`)।
- **Edit history** (`GET /api/mpr-edit-log`) — এক save = এক কার্ড: একই মানুষ একই MPR সারিতে একই মিনিটে যা বদলেছেন। আগের মান কাটা, নতুন মোটা; Delivery Date কত দিন পিছাল / এগোল, Qty কত বাড়ল। উপরে সংখ্যা (save, আজ, Delivery Date পিছিয়েছে, Tried — not saved, কতজন)। ফিল্টার: Today / 7 days (default) / This month / All time, Project, কী বদলেছে, কে বদলেছেন, Job / MPR / item — computer-এ header-এর নিচে আটকে থাকে। ৫০টা করে ("Show more")। Export Excel = ফিল্টারে যা আছে, প্রতি বদল এক সারি।
- **Tried — not saved** — `PUT /api/entries/:id` বদল ফিরিয়ে দিলে (৪০০ / ৪০৩ / ৪০৯: Budget জমা হয়ে lock, নিয়ম ভাঙা…) কে, কখন, কী বদলাতে চেয়েছিলেন আর server-এর কারণ `entry_edit_attempts`-এ থাকে (`recordEditAttempt`), history-তে লাল কার্ড। তাই "করেছিলাম, হয়নি" আর "করিনি" আলাদা করা যায়।
- **Full history** (`GET /api/mpr-edit-log/entry/:id`) — এক MPR সারির শুরু থেকে সব save আর ফেরানো চেষ্টা, liquid-glass side sheet-এ।
- **Needs update** (`GET /api/mpr-edit-log/needs-update`) — Delivery Date পার, মাল পুরো আসেনি (Material Dispatch-এর `md_received_qty` + Close short করা অংশ < চাওয়া Qty); কত দিন পার, কতটা এসেছে, শেষ edit কবে বা "Never edited" / "tried, not saved"। পুরনো আগে।
- **People** (`GET /api/mpr-edit-log/people?days=7|30|month`) — MPR-এর মালিক ধরে: এখন overdue, সময়ের মধ্যে কয়টার তারিখ পার হয়েছে, তার কয়টা "সময়মতো" (মাল তারিখের মধ্যে এসেছে, বা Delivery Date পুরনো তারিখের দিন বা আগে বদলানো), কয়টা save, কয়টা ফেরানো চেষ্টা, শেষ edit।

অনুমতি: `editlog` module-এ এখন layer — `read` (Edit history ও Pending approvals; layer না দেওয়া পুরনো account-এ আগের মতো থাকে) আর `mpr_followup` (Needs update ও People, explicit-only — টিক দিয়ে দিতে হয়)। API একই layer যাচাই করে।

## Book a Ride: Round trip, Drop & pick up, One way (১৮ নভেম্বর)

আগে একটা booking মানে গাড়ি পুরো সময় যাত্রীর কাছে থাকত; কেউ গাড়ি ছেড়ে দিলে পরে আবার ডাকলে system জানত না। এখন booking-এ **Trip** বাছাই (`src/components/RideTrip.tsx`, server `VehicleManagementRoutes.ts`):

- **Round trip — car waits** — আগের মতো (Est. Duration, ফেরার সময়, late return)।
- **Drop & pick up later** — নামিয়ে দিয়ে গাড়ি ফিরে আসে, পরে আবার এসে নেয়। Pick-up: নির্দিষ্ট সময়ে, অথবা "I'll tell you" (যাত্রী "Pick me up now" চাপবেন)। Duration লাগে না।
- **One way** — শুধু নামিয়ে দেওয়া।

যাত্রী বাছেন; approver (My Approvals-এর card-এ "Trip … Change"), "Approved by Me", Vehicle Management (Ride Requests) বা Vehicle Maintainer ride শুরুর আগে বদলাতে পারেন (`PUT /api/vehicles/requisitions/:id/trip`) — যাত্রী alert পান, কে বদলেছেন (`trip_changed_by`) আর যাত্রী কী চেয়েছিলেন (`trip_type_asked`) থাকে।

Drop & pick up — এক ride, দুই ভাগ:
1. গাড়ি দেওয়া → Start Ride → **"Dropped — head back"** (driver; যাত্রী বা Vehicle Management-ও পারেন, `POST …/:id/dropped`) → status `dropped`, গাড়ি তখনই Available। যাত্রী, driver, যিনি গাড়ি দিয়েছিলেন আর Pick-ups-এর লোক alert পান।
2. Pick-up-এর গাড়ি দেওয়া (`PUT …/:id/pickup-assign`; একই গাড়ি/driver default, অন্যটাও চলে) — Vehicle Management → Pick-ups, অথবা Book a Ride → My Trips (যিনি drop চালিয়েছেন বা গাড়ি দিয়েছিলেন)। আগের গাড়ি/driver `drop_*`-এ যায়, ride আবার `assigned` (`leg = 'pickup'`) — তারপর আগের মতো "Set off for pick-up" (Start Ride), "Picked up", "Back — ride done" (Completed)।
3. মাঝে যাত্রী: **Pick me up now** (`…/pickup-now`), **Change time** (`…/pickup-time`), **Not needed** (`…/pickup-not-needed` — ride বন্ধ, দেওয়া গাড়ি ছাড়া হয়)।
4. Reminder (প্রতি মিনিটের ride check): pick-up-এর সময় কাছে আর গাড়ি দেওয়া হয়নি → Pick-ups-এর লোক, যিনি গাড়ি দিয়েছিলেন, drop driver; pick-up-এর সময় এসেছে কিন্তু রওনা হয়নি → pick-up driver। Pick-up ভাগ "never started" হিসেবে নিজে বন্ধ হয় না।

Round trip চলার সময় **Release car, pick me up later** (যাত্রী বা driver, কারণ বাধ্যতামূলক, `…/release`) — ride Drop & pick up হয়ে যায় (`released_mid_ride`, `release_reason`, `waited_minutes`), অথবা "Not needed" বাছলে One way হয়ে তখনই বন্ধ। Drop & pick up / One way-এ late return বা HR notice flag হয় না।

Vehicle Management-এ দুটো নতুন tab, প্রতিটার নিজের explicit-only tick: **Pick-ups** (layer `pickups`, `GET /api/vehicles/pickups` — বাকি pick-up, কোনটায় গাড়ি নেই, গাড়ি দেওয়া, সময় বদল) আর **Drop & pick up report** (layer `trip_report`, `GET /api/vehicles/trip-report?from=&to=` — ride, Drop & pick up, Released mid-ride, খালি যাত্রা, drop থেকে pick-up পর্যন্ত গাড়ি free থাকার সময়, pick-up গড়ে কত দেরি, "Pick me up now", Not needed, Round trip-এ গাড়ির অপেক্ষা; মানুষ ধরে; Excel)।

## Undelivered MPR ও Close short (১৭ নভেম্বর)

Budget-এর শেষ Delivery Date-এর মধ্যে যে MPR-এর মাল (বা বাকি Qty) আর আনা সম্ভব নয়, তা আগে Budget থেকে বাদও যেত না, আলাদাও রাখা যেত না। এখন Admin Panel → PEPM Management → Reports → **Undelivered MPR** (`src/components/MprUndelivered.tsx`, server `MprDispatchRoutes.ts`):

- **Undelivered** (`GET /api/mpr/undelivered?budget_id=&project_id=&show=passed|all`) — Budget বেছে (`GET /api/mpr/undelivered/budgets`) সেই Budget-এর যে MPR সারির মাল পুরো আসেনি: চাওয়া, এসেছে (received dispatch), পথে (sent), এখনো বাকি; default-এ শুধু Delivery Date পার বা Budget-এর শেষ তারিখের পরে পড়া সারি, চাইলে সব। উপরে সংখ্যা (সারি, পুরো আসেনি, বাকির মূল্য, Set aside)। Export Excel।
- **Close short** — সারি টিক দিয়ে "Close short…" (liquid-glass popup): প্রতিটা সারিতে কতটা set aside (সর্বোচ্চ = বাকি − পথে থাকা; পথে থাকলে সতর্কতা — আগে সেই dispatch Cancel করতে হবে) আর কারণ লেখা বাধ্যতামূলক (`POST /api/mpr/close-short`)। `entries.closed_short_qty / _at / _by / _reason`-এ থাকে; সারির Material Dispatch target চাওয়া Qty থেকে সেটুকু কমে (`targetOf`), তাই Purchase আর তা পাঠাতে পারে না, "Needs update"-এও আর বাকি দেখায় না। কিছু মোছে না; Budget-এর allocation আটকেই থাকে (পরে Carry forward ইত্যাদি সিদ্ধান্তের জন্য)। Dispatch timeline-এ "Closed short (set aside)" আর MPR Edit Log-এ "Close short" হিসেবে লেখা থাকে।
- **Set aside** — কী set aside হয়েছে, কে, কবে, কেন। Budget-এর শেষ Delivery Date পার না হওয়া পর্যন্ত **Undo** (`POST /api/mpr/close-short/undo`, confirm চায়) — Qty আবার বাকি হয়।

অনুমতি: PEPM Reports-এর নতুন layer `close_short` ("Undelivered MPR & Close short", explicit-only — টিক দিয়ে দিতে হয়)। পাতা দেখা আর Close short / Undo — দুটোই এই layer চায়, UI আর API দুই জায়গায়।

## Credence Mail: সহকর্মীর কাছে ভেতরে, নাকি mail server দিয়ে (১৭ নভেম্বর)

আমাদের domain-এর (Mail Administration → Our domains) এক ঠিকানা থেকে আরেক ঠিকানায় mail এখন **শুধু তখন CredenceHR-এর ভেতরে** যায়, যখন প্রাপক Credence Mail ব্যবহার করেন: নিজের আসল mailbox Credence Mail-এ যুক্ত (inside-only নয়), Mail চালু (`can_use_mail` বা Superadmin), login block নয়। বাকি সবার কাছে — কখনো Credence Mail খোলেননি, mailbox সরিয়ে (log out) দিয়েছেন, বা Mail বন্ধ — mail **mail server (SMTP) দিয়ে** তাঁর আসল mailbox-এ যায়: Outlook / ফোনে দেখা যায়, পরে Credence Mail-এ mailbox যুক্ত করলে সেখান থেকেই আসে। আগে এমন কারো জন্য ঠিকানা login বা Employee record-এ পেলেই একটা inside-only mailbox বানিয়ে mail ভেতরে রাখা হতো, তাই তিনি Credence Mail না খোলা পর্যন্ত কোথাও দেখতেন না।

Mail Administration → Internal delivery → **"A colleague not using Credence Mail"**: *Through the mail server* (default) / *Keep it inside CredenceHR* (আগের নিয়ম — যাঁদের আসল mailbox নেই তাঁদের জন্য; `mail_system_settings.unconnected_route` = `server` / `inside`, বদলাতে আগের মতো `mail_settings` layer)। যিনি নিজে শুধু inside-only mailbox থেকে লেখেন (mail server-এ ঢোকার উপায় নেই), তাঁর mail সহকর্মীর কাছে আগের মতো ভেতরেই যায়। আগে বানানো inside-only mailbox আর তাতে জমা mail যেমন ছিল থাকে। Mail লেখার পাতা আর Mail Administration-এর "Check an address" কারণ বলে: "… hasn't connected their mailbox in Credence Mail — it goes to their mailbox through the mail server" বা "… has Credence Mail turned off …" (`whyOutside`, `internalTargets` — `MailRoutes.ts`)।

**Mail লেখার সময় "Send through the mail server"** (Compose-এ টিক বক্স; আলাদা permission নেই — যাঁর Credence Mail চালু তিনিই পান): টিক দিলে ওই mail-এর কোনো প্রাপক ভেতরে পায় না, সবাই SMTP দিয়ে যায় (Outlook / ফোনের mail app-এও দেখা যায়, Sent-এর কপি mail server-এ থাকে)। প্রতি mail-এ ব্যবহারকারী নিজে ঠিক করেন; চাইলে "Always use this for new mails" চেপে নিজের ডিফল্ট রাখেন (`mail_settings.send_via_server`, `PUT /api/mail/settings` `sendViaServer`) — **২৬ নভেম্বর থেকে এটা শুরুতেই টিক দেওয়া** (সবার জন্য, মালিকের সিদ্ধান্তে): যিনি ভেতরে (internal) পাঠাতে চান তিনি টিক তুলে দেন, অথবা "Always use this for new mails" বন্ধ করে নিজের ডিফল্ট বদলান; `mail_settings.send_via_server`-এর ডিফল্ট এখন 1, আর একবারের মাইগ্রেশনে (কলামের ডিফল্ট তখনো 0 থাকলে) সবার মান 1 হয় — আগে কেউ নিজে বেছে নেননি কারণ অপশনটা একদিনের পুরোনো। পছন্দটা `mail_messages.via_server`-এ থাকে, তাই draft ও scheduled mail-ও মনে রাখে; `route-preview` টিকের সাথে মিলিয়ে দেখায়। inside-only mailbox (mail পাসওয়ার্ড দেওয়া নেই) থেকে এই অপশনে পাঠালে SMTP নেই বলে আগের "only inside CredenceHR" বার্তা আসে (`internalTargets` `viaServer`, `sendRouted` — `MailRoutes.ts`)।

## Chat-এর তালিকা: Archive, Pin, Unread, Favorites, List, Delete (১৭ নভেম্বর)

WhatsApp-এর মতো, প্রত্যেকের নিজের — অন্য কারো chat-এ কিছু বদলায় না, Chat module যাঁর আছে তিনিই পান (নতুন permission নেই, `requireChat` আর room-এর সদস্য হওয়া যাচাই)। Computer-এ chat-এর সারির উপর mouse নিলে ⌄ (বা right-click), ফোনে সারি আধা সেকেন্ড চেপে ধরলে নিচ থেকে liquid-glass sheet (`src/components/chat/ChatListActions.tsx`):

- **Archive / Unarchive** — তালিকার উপরে "Archived" সারিতে যায় (পাশে না-পড়া chat-এর সংখ্যা), নতুন মেসেজ এলেও সেখানেই থাকে; search করলে archive-এর chat-ও পাওয়া যায়। Archive করলে Pin ওঠে।
- **Pin / Unpin** — তালিকার উপরে, পাশে 📌, সর্বোচ্চ ৩টা (server-ও আটকায়)।
- **Mark as unread / read** — সবুজ বিন্দু; chat খুললে (`POST /api/chat/rooms/:id/read`) নিজে থেকে মোছে।
- **Favorites আর নিজের List** — উপরের chip: All · Unread · Favorites · নিজের list-গুলো · "+ List"; "Add to list"-এ টিক দিয়ে যোগ / বাদ, সেখানেই "New list"। List মুছলে chat থাকে। প্রতিজনের সর্বোচ্চ ২০টা list, একই নাম দুবার নয়।
- **Clear chat** — আগের মতো শুধু নিজের জন্য মেসেজ মোছে (star থাকে), এখন তালিকা থেকেও।
- **Delete chat** (one-to-one) — নিজের জন্য সব মেসেজ লুকায় আর chat তালিকা থেকে সরে; অন্যজন আবার লিখলে (বা নিজে আবার New Chat করলে) ফিরে আসে, পুরনো মেসেজ ছাড়া। Group / community-তে এর জায়গায় **Exit group**।
- **Message ticks (WhatsApp-এর মতো):** নিজের পাঠানো message-এ ✓ = পাঠানো হয়েছে, ✓✓ ধূসর = সবার ডিভাইসে পৌঁছেছে, ✓✓ নীল = সবাই দেখেছে। গ্রুপে "সবাই" মানে ছেড়ে-যাওয়া বাদে বাকি সব member; কে কে দেখেছে তা আগের মতো শেষ message-এর নিচে "Seen by …"। "পৌঁছেছে" ঠিক হয় server থেকে: ঘরে যাঁর socket চালু তিনি পাঠানোর মুহূর্তেই, আর যিনি অফলাইন ছিলেন তিনি আবার connect করলে (`chat_room_reads.delivered_up_to`, `markDelivered` / `markAllDelivered`); দেখা মানে chat খুলে পড়া (`last_read_message_id`), আর দেখা মানেই পৌঁছানো। Chat আবার খুললে `GET /api/chat/rooms/:id/receipts` থেকে আগের ticks ফিরে আসে (আগে খুললে সব ✓ হয়ে যেত)। Live বদল `message_delivered` / `message_read` event-এ।
- **Group মোছা (সবার জন্য):** group / community-র admin (বা Superadmin) Group info → "Delete Group for everyone"-এ চাপলে (লাল confirm) room, তার সব message, ছবি-ফাইল, pin, member চলে যায়; সবার screen থেকে group সরে যায় (`room_deleted`)। এক-এক জনের chat এভাবে মোছা যায় না। `DELETE /api/chat/rooms/:id`।
- **Inactive কর্মী Chat-এ দেখা যায় না:** যাঁর login block করা, বা যাঁর সব Employee record Inactive (Superadmin সবসময় থাকেন; Employee-record নেই এমন account-ও থাকে) — তিনি Chat-এর person-picker (directory), group-এ যোগ / forward-এর তালিকা, group-এর সদস্য-তালিকা ও @mention, আর "Seen by" / ticks-এর হিসাব (তাঁর জন্য ✓ আটকে থাকে না) থেকে বাদ; তাঁর সাথের এক-এক জনের chat তালিকায় আসে না। তাঁর পাঠানো পুরনো message যেমন ছিল তেমন থাকে; আবার Active করলে সব ফিরে আসে (`CHAT_PERSON_SQL` — `ChatRoutes.ts`)।

Server (`ChatRoutes.ts`): `chat_room_settings`-এ নতুন কলাম `archived`, `pinned_at`, `marked_unread`, `favorite`, `hidden_after_id` (Delete chat: এই id-এর চেয়ে নতুন মেসেজ না আসা পর্যন্ত লুকানো); নতুন টেবিল `chat_lists`, `chat_list_rooms`। `PUT /api/chat/rooms/:id/prefs` (`archived` / `pinned` / `marked_unread` / `favorite`), `POST /api/chat/rooms/:id/delete-for-me`, `GET|POST /api/chat/lists`, `PATCH|DELETE /api/chat/lists/:listId`, `PUT|DELETE /api/chat/lists/:listId/rooms/:id` — list শুধু নিজের (`user_id` যাচাই)। `GET /api/chat/rooms` প্রতিটা room-এ `archived`, `pinned`, `marked_unread`, `favorite`, `list_ids` দেয়। না-পড়া সংখ্যা (তালিকা আর bell) এখন নিজের লুকানো / clear করা মেসেজ গোনে না।

## Chat attachment: ফাইল folder-এ, ডাটাবেসে শুধু path

- **পাঠানো:** voice, ছবি, video বা document পাঠালে server ফাইলটা chat folder-এ লেখে (`chatFiles.ts`) — `voice/2026/11/<এলোমেলো নাম>.webm`-এর মতো; `chat_messages.attachment_path`-এ শুধু এই path থাকে। ফাইলের নাম কখনো পাঠানো নামে হয় না (পাঠানো নাম শুধু দেখানোর জন্য `attachment_filename`-এ)।
- **আকার:** একটা ফাইল সর্বোচ্চ ৫০ MB। app ফাইলটা সরাসরি পাঠায় (base64 নয়), তাই বড় video-ও ফোনের memory-তে দ্বিগুণ হয় না; পুরনো app-এর base64 পাঠানোও চলে (২৫ MB JSON সীমার মধ্যে)। Nginx-এ `client_max_body_size 55m` লাগবে (`deploy/nginx.conf.example`), না হলে বড় ফাইল server-এ পৌঁছায় না।
- **খোলা:** আগের মতো `/api/chat/messages/:id/attachment` — শুধু সেই chat-এর সদস্য পান; folder-টা ওয়েবে খোলা নয়। ফাইল পুরোটা memory-তে না তুলে সরাসরি পাঠানো হয়, video টেনে দেখার জন্য Range-ও চলে।
- **Forward:** কপি একই ফাইল দেখায়, নতুন কপি হয় না। **Delete for everyone:** ফাইলটা মুছে যায়, যদি না কোনো forward করা কপি তখনো সেটা দেখায়।
- **পুরনো attachment:** আগে ডাটাবেসে রাখা ফাইল server চালুর সময় পেছনে নিজে থেকে folder-এ চলে যায় আর ডাটাবেস থেকে মুছে যায় (একাধিক worker থাকলেও একজনই করে)। folder-এ লেখা না গেলে সেটা ডাটাবেসেই থাকে আর আগের মতো খোলে।


## Remote Attendance: Out Time আবার দেওয়া (Update Out Time)

ভুল করে আগেই Out Time দিয়ে ফেললে একই দিনে আবার দেওয়া যায় — শুধু যাঁর Module Access-এ **Remote Attendance — update Out Time** টিক দেওয়া (শুরুতে বন্ধ; Superadmin সবসময়)। কার্ডের Out Time-এর নিচে **Set again** → নিশ্চিত করার popup → আগের মতো GPS ও মানচিত্রে Confirm (project-এর এলাকার মধ্যে থাকতে হয়)। নতুন সময় আগেরটার জায়গায় বসে; প্রথম Out Time `attendance.check_out_first_at`-এ আর কতবার বদলানো হলো `check_out_update_count`-এ থাকে, কার্ডে "first was …" দেখায়। আগের Out Time-এর অনুমোদন মুছে নতুন সময় আবার অনুমোদনে যায়। Office device (ZKTeco)-এর দেওয়া Out Time এভাবে বদলায় না, আর Check In আগের মতো দিনে একবার (`AttendanceRoutes.ts` check-out)।

## পাশের menu: নতুন tab-এ খোলা

ব্রাউজারে পাশের menu-র প্রতিটা পাতা এখন আসল link (`/self/…`, `/admin/…`, Dashboard `/`), তাই right-click → "Open link in new tab", Ctrl / Cmd + click বা মাঝের বোতামে নতুন tab-এ খোলে; সাধারণ click আগের মতো একই tab-এ খোলে (`GlobalSidebar.tsx` navLinkProps)। নতুন tab-এ পাতাটা খোলে শুধু যদি সেই account-এর অনুমতি থাকে (আগের মতো address থেকে খোলার নিয়ম)। যেসব পাতার নিজস্ব address নেই (Leave Application, Check In/Out ও Conveyance-এর নিজের পাতা, PEPM-এর Entry / Jobs) সেগুলো আগের মতো বোতাম। ফোনের app-এ কিছু বদলায়নি।

## Notice: লেখা, কাকে, কখন, কে পড়েছে

Admin Panel → **Notices** → **New notice** — চার ধাপের একটা পাতা (প্রতিটা ধাপের নিচে ছোট করে লেখা কী বাছা হয়েছে; Review-এ কিছু বাকি থাকলে "Fix it" সেই ধাপে নিয়ে যায়)। ডান পাশের Live preview-তে কর্মীরা যা দেখবেন হুবহু তা-ই — Popup (`NoticePopup.tsx`-এর `NoticeSheet`), Opened (`NoticeDetail.tsx`-এর `NoticeArticle`), Board (`NoticeBoard.tsx`-এর `BoardCard`); ফোনে Preview বাটনে popup (`notice/NoticeComposer.tsx`)।

1. **Write:** template (Holiday, Meeting, Policy update, Urgent, Congratulations, Maintenance), Title, আর Word-এর মতো editor — Bold, Heading, list, checklist, রং, highlight, link, table, emoji; Enter-এ নতুন লাইন, বাংলা / English; Word, Google Docs বা WhatsApp থেকে paste করলে format থাকে (`notice/NoticeEditor.tsx`, browser-এর নিজের editing, আলাদা library নেই)। ছবি টেনে আনা, paste বা বাছা যায় (PNG, JPG, WebP, GIF; বড় ছবি নিজে ছোট হয়, ৫ MB পর্যন্ত), cover ছবি, আর PDF / Word / Excel / PowerPoint / text সংযুক্তি (২০ MB পর্যন্ত)। ঐচ্ছিক Lottie animation আগের মতো। নতুন notice শেষ না করে বন্ধ করলে এই browser-এ থাকে, পরে "Continue it"।
2. **Who gets it:** Everyone, Choose groups (Department ও / বা Branch, সাথে কাউকে যোগ), বা Specific people (Admin-সহ যে কাউকে, নাম · Employee ID · পদ · Department লিখে খোঁজা); যেকোনোটায় কাউকে "Leave out"। কতজন পাবেন সাথে সাথে দেখায়। Group-এর notice প্রতিবার Employee-র বর্তমান Department / Branch দেখে — নতুন কেউ যোগ হলে তিনিও পান।
**People who join later** (Who gets it ধাপে, Everyone / Groups-এর জন্য): **Only people here now** (default) — notice যখন বের হয় (`announced_at`) তার পরে যাঁর account খোলা হয়েছে বা যোগদানের তারিখ পরে (এক দিনের ছাড়সহ), তিনি এটা Board / popup / Dashboard-এ পান না, read report-এও গোনা হন না; **New joiners get it too** — পরে যোগ দেওয়া মানুষও পান (policy, নিয়মের মতো স্থায়ী notice-এর জন্য)। নাম ধরে বাছা মানুষ (Specific people, "Also these people") সবসময় পান। এই বদলের আগের সব notice "Only people here now" — যেটা নতুনদেরও দেখানো দরকার, Edit করে বদলাতে হয় (`notices.new_joiners`)।
**Animation library:** Write ধাপের "Animation"-এ আগে থেকে রাখা Lottie animation-এর তালিকা (চলমান ছোট ছবিসহ) — একটায় চাপলে notice-এ বসে, "None" দিলে সরে; চাইলে আগের মতো JSON paste বা link। Library-তে **Import .json** — একসাথে অনেকগুলো ফাইল বেছে বা টেনে এনে, প্রতিটার নাম ঠিক করে "Add all" (ভুল / ৩ MB-র বেশি ফাইল কারণসহ তালিকায় থেকে যায়, বাকিগুলো ওঠে) — ও মোছা শুধু Notices-এর 🔒 layer "Animation library (add / remove)" (`notice_animations`) যাঁর; বেছে নিতে Notices module-ই যথেষ্ট। Notice animation-টার নিজের কপি রাখে, তাই library থেকে মুছলেও আগের notice বদলায় না (`notice_animations`, `notice/AnimationLibrary.tsx`)।
3. **When & how:** Normal (শুধু Notice Board ও Dashboard), Important (login-এর পর popup — আগের সব notice এটাই), Urgent ("I have read this" না চাপা পর্যন্ত popup আসে)। Publish now / later আর Take down after (Dhaka সময়) — server প্রতি মিনিটে দেখে নিজে প্রকাশ করে ও সরায়। Pin on top, "I have read this", push (চালু থাকে), email (শুধু `notice_email` layer থাকলে দেখায়), আর পরদিন যাঁরা পড়েননি তাঁদের মনে করিয়ে দেওয়া (একবার)।
4. **Review & publish:** কোথায় কী যাবে তার সারাংশ, "See it as a popup", তারপর Publish now / Schedule / Save as draft।

তালিকায় প্রতিটা notice-এর অবস্থা (Live, Scheduled, Taken down, Paused, Draft), কাকে গেছে, কতজন খুলেছেন / পড়েছেন; Make a copy, Edit, Pause, Delete (ছবি ও ফাইলও মোছে)। **Who read it** (শুধু `notice_read_report` layer): কে খুলেছেন, কে "I have read this" দিয়েছেন, কে এখনো না — নাম ও Department অনুযায়ী, খোঁজা, Excel, আর "Send again to unread" (push)।

কর্মীর দিকে: popup একটা bottom sheet — ছবি থাকলে ছবি আর তার ওপর Important / Pinned, না থাকলে priority-র রঙে বড় আইকন; কে পাঠিয়েছেন, কবে, কত মিনিটের পড়া; লম্বা লেখা বা সংযুক্তি থাকলে "Read full" পুরো notice খোলে; কয়টা notice বাকি তা ফোঁটায় ("1 of 3"); "I have read this" না হয় "Got it"; Urgent-এ "Remind me later" শুধু এবারের মতো সরায়। Notice Board: খোঁজা, All / Unread / Urgent / Pinned / Has files, না-পড়া Urgent সবার ওপরে লাল কার্ডে (সেখানেই "I have read this"), তারপর Pinned, তারপর Latest (ছবি থাকলে বড় কার্ড, না থাকলে ছোট সারি, না-পড়ায় বেগুনি ফোঁটা)। চাপলে পুরো notice (`notice/NoticeDetail.tsx`): ওপরে ছবি ও শিরোনাম, লেখা, সংযুক্তি কার্ডে, নিচে বাটন। Popup দেখা বা Board-এ notice খোলা "opened" হিসেবে ধরা হয় (`notice_reads`) — শুধু Board-এ আসা আর নয়। কে পাঠিয়েছেন তা `/api/notices/active` ও `/board`-এ `from_name`। আগের সাধারণ লেখায় দেওয়া line break এখন ঠিক দেখায়।

**দেখা notice পরে কোথায়:** Notice Board-এ — কর্মীকে পাঠানো সব notice সেখানে থাকে। খোলা যায় বাঁদিকের মেনু → Self Service → Others → **Notice Board** (desktop ও ফোনের মেনু, সবার জন্য), ফোনের More (⊞) → Notice Board, আর desktop Dashboard-এর Notice Board কার্ড থেকে।

ছবি ও ফাইল থাকে `.env`-এর `NOTICE_FILES_DIR` folder-এ (না দিলে `uploads/notices`), database-এ শুধু path (`notice_files`); notice মুছলে বা ফাইল সরালে ফাইলও মোছে, ২ দিনের বেশি পুরনো ব্যবহার-না-হওয়া upload নিজে মোছে (`noticeFiles.ts`, `NoticeRoutes.ts`)।


## Chat call: "Connecting…"-এ আটকে না থাকা

সার্ভারে TURN (coturn VM, Windows NAT, `.env`, APK) কীভাবে বসানো হয়েছে, তার পুরো বিবরণ [docs/Call-Setup-TURN.md](../Call-Setup-TURN.md)-এ আছে।

Chat-এর audio / video call phone-to-phone (WebRTC); server শুধু call-টা পৌঁছে দেয় (Socket.IO, `CallRoutes.ts`)। মোবাইল microphone শুধু https-এ দেয়, তাই https চালুর পরেই আসল সংযোগ চেষ্টা শুরু হয়। দুই ফোন একে অপরকে খুঁজে পেতে Google-এর STUN সবসময় থাকে; মোবাইল data (carrier-grade NAT) বা কড়া office firewall-এ তা যথেষ্ট নয় — তখন **TURN relay** লাগে: `.env`-এ `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` (Cloudflare Calls TURN) বা নিজের coturn-এর `TURN_URLS` / `TURN_USERNAME` / `TURN_CREDENTIAL`। TURN না থাকলে server চালুর সময় সতর্কবার্তা দেয়। Call ধরার পরে ২৫ সেকেন্ডে সংযোগ না হলে (বা ICE failed হলে) call নিজে বন্ধ হয় আর কারণ দেখায় — TURN না থাকলে "Ask IT to set up the call relay (TURN)" (`CallLayer.tsx`)।


**কলের বোতাম আর শব্দ কোথায় বাজে:** কল চলার সময় নিচে নাম লেখা বোতামগুলো থাকে: **Mute**, **Earpiece / Speaker** (শুধু Android অ্যাপে), video কলে **Camera**, আর **End**। কলের পর্দা `document.body`-তে আঁকা হয়, তাই অন্য কোনো পাতা বা popup এটা ঢাকতে পারে না। ফোনের নিচের navigation bar-এর জন্য জায়গাও রাখা থাকে। Android অ্যাপে কল শুরু হলে `CallAudioPlugin.java` (`src/lib/callAudio.ts`) ফোনকে "কলে আছে" অবস্থায় নেয়: audio কল বাজে কানের speaker-এ (earpiece), video কল loudspeaker-এ। Speaker বোতাম দিয়ে বদলানো যায়। কানে ধরলে পর্দা বন্ধ হয় (proximity sensor), যাতে গালে লেগে বোতাম না চাপে। headset বা Bluetooth লাগানো থাকলে earpiece-এর বদলে সেটাতেই বাজে। কল শেষ হলে সব আগের অবস্থায় ফেরে। ওয়েবসাইটে (browser) কোথায় বাজবে তা browser ঠিক করে, তাই সেখানে Speaker বোতাম থাকে না। এর জন্য নতুন APK লাগবে; পুরনো APK-তে বোতামটা দেখা যায় না, বাকি সব আগের মতো চলে।

**Video কলে ক্যামেরা বদল:** **Flip** বোতাম সামনের ↔ পেছনের ক্যামেরা বদলায়। পুরনো ক্যামেরা আগে ছেড়ে নতুনটা খোলে (অনেক ফোন দুটো একসাথে খুলতে পারে না), আর নতুন ছবি কলে `RTCRtpSender.replaceTrack` দিয়ে বসে, কল নতুন করে জোড়া লাগে না। নিজের ছোট ছবি শুধু সামনের ক্যামেরায় আয়নার মতো উল্টো দেখায়। একটাই ক্যামেরা থাকলে সেটাই ফিরে আসে, আর "This phone has only one camera." দেখায়।

**অ্যাপ বন্ধ থাকলেও কল আসে (Android):** কল শুরু হলে server callee-র Android ফোনগুলোতে একটা high-priority push ("call_incoming", Firebase) পাঠায় — অ্যাপ খোলা থাকুক বা না থাকুক। অ্যাপ পর্দায় না থাকলে ফোন নিজের Incoming call পর্দা দেখায় (`IncomingCall.java`): lock screen-এর উপরে (Android 14+-এ "full screen" অনুমতি থাকলে, নইলে উপরে notification হয়ে), ফোনের ringtone বারবার বাজে, vibration হয়, ৪৫ সেকেন্ড পর্যন্ত। **Accept** অ্যাপ খোলে; socket সংযুক্ত হলে server বাজতে থাকা কলটা আবার জানায় (`announce`, page নিজেও `call:announce` চায়) আর page সেটা সাথে সাথে ধরে (`CallAudioPlugin.takePendingCall`)। **Decline** অ্যাপ না খুলেই `POST /api/calls/push-decline`-এ সেই কলের এককালীন চাবি পাঠায়। কল শেষ হলে, অন্য ফোনে ধরলে বা কেউ না ধরলে "call_cancel" push সেই পর্দা সরিয়ে দেয়। Callee-র কোনো সংযোগ নেই আর push-ও যায়নি (Firebase নেই, ফোনে token নেই) — তখনই আগের মতো "isn't online — they'll see a missed call"। নতুন APK লাগবে; কিছু ফোনে (Xiaomi, Oppo, Vivo…) CredenceHR-এর battery setting "No restrictions" না করলে push দেরিতে আসতে পারে।

**ফোনের নিজের ringtone ও full-screen কল-পর্দা (নতুন APK):** push এলে `IncomingCall.show` একটা phoneCall foreground service চালু করে (`IncomingCallService.java`)। সেটা ফোনের Sound settings-এ যে ringtone বসানো আছে সেটাই বারবার বাজায়, ring volume-এ, আর vibrate করে (`CallRinger.java`)। ফোন Silent হলে বাজে না, Vibrate হলে শুধু কাঁপে, Do Not Disturb চালু থাকলে কিছুই হয় না। শব্দটা notification channel-এর না, অ্যাপ নিজে বাজায় — তাই যেসব ফোন (Xiaomi, Oppo, Vivo) নতুন channel নিঃশব্দ করে দেয়, সেখানেও বাজে। এর call notification-এ (Answer / Decline) full-screen intent থাকে, যা আলাদা কল-পর্দা খোলে (`IncomingCallActivity.java`): lock screen-এর উপরে, screen জ্বালিয়ে, নাম, "Audio call · CredenceHR", Decline / Accept। Volume বোতাম চাপলে শুধু শব্দ থামে। ফোন ব্যবহার করার সময় Android নিজে শুধু উপরে notification দেখায়; "Display over other apps" অনুমতি দেওয়া থাকলে তখনও পুরো পর্দা খোলে। Service চালু করতে না দিলে আগের মতো সাধারণ বাজতে থাকা notification দেখায়।
- **অ্যাপ খোলা থাকলেও** Android অ্যাপে কল এলে page-এর beep-এর বদলে ফোনের ringtone বাজে (`CallAudioPlugin.startRinging`)। Website ও পুরনো APK-এ আগের beep-ই থাকে।
- অ্যাপ background-এ থাকলেও page-এর সংযোগ খোলা থাকতে পারে। তখন page কল পেলেও ফোনের কল-পর্দা সরায় না (`cancelIncoming` `ringingHere`, শুধু অ্যাপ পর্দায় থাকলে সরায়)। আগে এখানেই পর্দা চলে যেত, আর কল নিঃশব্দে বাজত। বাজার সময় অ্যাপ খুললে page নিজেই কলটা দেখায় ও বাজায় (`ringHandover`)।
- **iPhone / iPad (Home Screen app):** অ্যাপ বন্ধ থাকলে Apple কোনো web app-কে ringtone বাজাতে, লম্বা vibrate করতে বা call screen দেখাতে দেয় না। তাই কল বাজার সময় callee-র Apple subscription-গুলোতে (`*.push.apple.com` — iPhone / iPad Home Screen app, Mac Safari) প্রতি ৫ সেকেন্ডে একটা "📞 X · Incoming audio call · tap to answer" notification যায় (`WebPushService` `webRing`, TTL ৩০ s, urgency high)। `public/sw.js` প্রতিটাকে নতুন notification হিসেবে দেখায় আর আগেরটা সরিয়ে দেয়, তাই প্রতিবার ফোনের notification শব্দ ও vibration হয় — কল বাজার মতো। ধরলে, শেষ হলে বা ৪৫ সেকেন্ড পরে থামে; কলের chat-লাইনের push (Missed call / সময়) এলে শেষ notification-টাও সরে। Tap করলে সেই chat খোলে, আর অ্যাপ পর্দায় ফিরলেই page `call:announce` চায়, তাই কলটা সেখানে বাজে (group-এ "Join" bar)। অ্যাপ পর্দায় থাকলে page নিজেই বাজায়, notification তখন নিঃশব্দ। এমন subscription-এ পৌঁছালে caller-কে আর "isn't online" বলা হয় না। Group call-এও একইভাবে যায়, কেউ ঢুকলে বা Decline করলে তার notification থামে। Chat → Calls-এ iPhone Home Screen app-এ notification বন্ধ থাকলে হলুদ সারিতে "Turn on"। Silent / Focus mode-এ iPhone শব্দ করে না।
- **Chat → Calls → "Calls on this phone"** (Android অ্যাপ, Calls অনুমতি আছে এমন account; কিছু বন্ধ থাকলে Calls তালিকার উপরে হলুদ সারি, আর সপ্তাহে একবার নিজে থেকে জিজ্ঞেস করে, `CallSetupCard.tsx`): Notifications, Full-screen call screen (Android 14+), Battery not restricted, আর ঐচ্ছিক Display over other apps — প্রতিটার পাশে "Turn on" চাপলে ফোনের Settings-এর সেই পাতা খোলে। ফিরে এলে টিক নিজে থেকে বদলে যায়।

**কলের মাঝে অ্যাপ থেকে বের হলেও কল চলে (Android):** কল চলার সময় (`CallAudioPlugin.start` থেকে `stop` পর্যন্ত) একটা foreground service চলে (`CallService.java`, type microphone, ভিডিও কলে camera-ও)। notification-এ লেখা থাকে "Call in progress — tap to return", আর থাকে **Hang up** বোতাম। এটা না থাকলে Home চাপলে বা স্ক্রিন বন্ধ হলে Android 11+ কয়েক সেকেন্ডে অ্যাপ থামিয়ে দেয় আর মাইক বন্ধ করে, সংযোগ চুপ হয়ে যায়, আর কল কেটে যায়। notification-এ চাপলে আবার কলে ফেরা যায়। Hang up চাপলে page কল শেষ করে (`callHangup` → CallLayer `hangUp` / GroupCallLayer `leave`)। কল শেষ হলে service নিজে বন্ধ হয়। নতুন APK লাগবে।

**কল ছোট করা (WhatsApp-এর মতো):** কলের পর্দার উপরে বাঁ কোণে Minimize বোতাম আছে। চাপলে কলটা একটা ছোট ভাসমান জানালা হয়ে যায়: ভিডিও কলে অন্যজনের ভিডিও আর সময়, অডিও কলে ছবি, নাম আর সময়। জানালাটা টেনে যেকোনো পাশে রাখা যায়, ছাড়লে কাছের কিনারায় বসে যায়। পেছনের অ্যাপ স্বাভাবিকভাবে ব্যবহার করা যায়। জানালায় চাপলে কল আবার পুরো পর্দায় আসে, লাল বোতামে কল শেষ হয় (`CallLayer.tsx`)। বাজতে থাকা কল সবসময় পুরো পর্দায় দেখায়। Android অ্যাপে ভিডিও কলের মাঝে Home চাপলে ফোনের নিজের picture-in-picture জানালায় শুধু ভিডিও দেখায় (`MainActivity.onUserLeaveHint`, `CallAudioPlugin` "pictureInPicture")। কল শেষ হলে সেই জানালা নিজে বন্ধ হয়। picture-in-picture-এর জন্য নতুন APK লাগবে।

**Group call (audio / video):** Group বা Community chat-এর উপরে 📞 / 🎥 বোতাম (একই Calls অনুমতি; "Only admins can send messages" group-এ শুধু admin শুরু করতে পারেন)। শুরু করলে chat-এ "📞 X started a group … call" (সাধারণ chat push যায়) আর group-এর যাঁদের Calls আছে তাঁদের app-এ ring card (Join / Decline, ৪৫ সেকেন্ড)। Call চললে chat-এর উপরে সবুজ "Group call on · N joined · Join" bar, পরে যে কেউ ঢুকতে পারেন। প্রত্যেকে প্রত্যেকের সাথে সরাসরি যুক্ত (mesh WebRTC, `GroupCallRoutes.ts` শুধু signaling, `GroupCallLayer.tsx`), তাই একসাথে **সর্বোচ্চ ৮ জন**; video ছোট (৪৮০×৩৬০, ১৫ fps) রাখা হয় যাতে ফোনের data ও battery কম যায়। একই TURN relay (`/api/calls/ice-servers`)। বোতাম: Mute, Speaker (Android অ্যাপ), Camera, Flip, Leave। সবাই বেরিয়ে গেলে ২০ সেকেন্ড পরে call শেষ হয়, chat-এ "📞 Group … call ended · সময়"। কেউ ১-জন-১-জন call-এ থাকলে group call-এ ঢুকতে পারেন না, উল্টোটাও। অ্যাপ বন্ধ থাকলে group-এর সদস্যদের Android ফোনেও একই "call_incoming" push যায় (`group: "1"`)। ফোনের ringtone বাজে, কল-পর্দায় "Group audio call · <group>" দেখায়। Accept করলে অ্যাপ খুলে সরাসরি call-এ ঢোকে (`GroupCallLayer` `takePendingGroupCall`)। কেউ ঢুকলে বা অন্য ফোনে Decline করলে তার বাকি ফোনে, আর call শেষ হলে সবার ফোনে "call_cancel" যায়।

**নেট চলে গেলে কল কাটে না:** Wi-Fi ↔ mobile data বদল বা অল্প সময়ের network gap-এ কলের পর্দায় "Reconnecting…" দেখায়। Server কলটা `RECONNECT_MS` (৩০ সেকেন্ড) ধরে রাখে (`CallRoutes.ts`); socket ফিরে এলে `call:rejoin` দিয়ে সেই দিকের নতুন socket বসে, আর অন্য দিক `call:peer-away` / `call:peer-back` পায়। Media বন্ধ হলে caller ICE restart করে নতুন network-এ পথ খোঁজে (callee শুধু caller-কে বলে, যাতে দুই দিক একসাথে offer না দেয়)। ৩০ সেকেন্ডে socket না ফিরলে বা ৪০ সেকেন্ডে media না ফিরলে কল "Call dropped" হয়ে শেষ হয়। `call:rejoin` শুধু সেই কলের নিজের দিকের account-ই করতে পারে।

**নেট না থাকলে অ্যাপ reload হয় না:** নেট না থাকার সময় কোনো পাতা খুললে তার কোড-ফাইল নামতে পারে না। আগে অ্যাপ এটাকে নতুন version ধরে reload দিত, ফলে Android অ্যাপ "Can't reach the server" পাতায় চলে যেত, আর নেট ফিরলে পুরো অ্যাপ নতুন করে খুলত (চলতি কল, লেখা message হারাত)। এখন আগে দেখা হয় server সাড়া দেয় কিনা (`src/lib/chunkReload.ts`)। না দিলে পাতা অপেক্ষা করে ("No internet"), নেট ফিরলে নিজে খোলে। server সাড়া দিলে আর ফাইলটা না থাকলে তবেই নতুন version ধরে একবার reload হয়।

**New Chat / Group-এ লোক খোঁজা (মোবাইল):** লোক বাছার popup (liquid-glass) keyboard খুললে তার উপরে উঠে যায়, আর তালিকা বাকি জায়গায় scroll হয় (`useKeyboardInset`)। আগে তালিকা keyboard-এর নিচে ঢাকা পড়ত।

## MySQL বন্ধ হয়ে গেলে সার্ভার

- চলার মাঝে MySQL বন্ধ হলে বা restart নিলে ("Server shutdown in progress", ECONNREFUSED, ECONNRESET) সার্ভার আর বন্ধ হয়ে যায় না। ওই সময়ের request গুলো error পায়, লগে মিনিটে একবার "MySQL is not answering" লেখা হয়। MySQL আবার চালু হলে কিছু না করেই সব আগের মতো চলে।
- চালু হওয়ার সময় MySQL না পেলে সার্ভার প্রায় ৩০ সেকেন্ড অপেক্ষা করে, তারপর আগের মতো in-memory preview store-এ চলে।
- `DB_REQUIRED=true` (লাইভ সার্ভারে দিন) থাকলে সার্ভার MySQL না পাওয়া পর্যন্ত অপেক্ষা করে। in-memory store-এ কখনো যায় না, কারণ সেখানে অ্যাপ খালি দেখায় আর করা কাজ restart-এ হারিয়ে যায়।

## মোবাইল অ্যাপের আলাদা অনুমতি (Web / App)

Admin Panel → Users → Module Access-এ প্রতিটা module আর Self Service switch-এর পাশে দুটো switch থাকে: **Web** (ওয়েবসাইট) আর **App** (মোবাইল APK)। উপরে **Mobile App (APK) access** নামে একটা মূল switch আছে (`AppAccess.ts`, `ModuleAccessPage.tsx`)।

- **মূল switch বন্ধ থাকলে** অ্যাপে login হয় না (`APP_ACCESS_OFF`)। আগে থেকে login থাকা অ্যাপ পরের request-এই "The mobile app was turned off…" বলে বের হয়ে যায়। ওয়েবসাইট আগের মতোই চলে। আঙুলের ছাপ দিয়ে login-ও একই নিয়ম মানে (`finishLogin`)।
- **App switch**: অ্যাপ সবসময় Web-এর চেয়ে কম বা সমান পায়, কখনো বেশি না। Web বন্ধ থাকলে App switch ঝাপসা থাকে। module-এর ভেতরের layer (Read, Edit…) দুই জায়গাতেই একই।
- যতক্ষণ কোনো App switch আলাদা করে বদলানো হয়নি, অ্যাপ ঠিক ওয়েবসাইটের মতোই পায় (`app_access_custom = 0`)। একটা App switch বদলালে তখন থেকে অ্যাপের নিজের তালিকা থাকে (`user_app_access`), আর নতুন Web অনুমতি অ্যাপে নিজে থেকে যায় না। **Copy Web → App** চাপলে আবার "ওয়েবসাইটের মতোই" অবস্থায় ফেরে।
- পুরনো অ্যাকাউন্ট: অ্যাপ চালু, ওয়েবসাইটের মতোই (কেউ আটকায়নি)। নতুন অ্যাকাউন্ট: অ্যাপ বন্ধ, Module Access থেকে চালু করতে হয়। নতুন কর্মীর অস্থায়ী onboarding login এর বাইরে: সেটা অ্যাপে আগের মতোই চলে, কারণ ওটা দিয়ে শুধু My Onboarding খোলে।
- কারা বদলাতে পারে: Module Access যিনি দিতে পারেন (Superadmin, বা অনুমতি পাওয়া Admin শুধু User-এর জন্য)। Superadmin ও system owner-এর অ্যাপ কখনো সীমিত হয় না। প্রতিটা বদল `user_access_audit`-এ (`app-access`) থাকে।
- সার্ভারে কীভাবে মানা হয়: অ্যাপের token-এ `cl: "app"` থাকে। এমন request-এ `queryDB` নিজে থেকে ওই অ্যাকাউন্টের নিজের `admin_module_permissions` সারি থেকে অ্যাপে না-থাকা module বাদ দেয়, আর `users`-এর নিজের সারিতে অ্যাপে না-থাকা `can_*` switch 0 করে দেয় (`maskRowsForApp`)। তাই `requireModule`, `requireModuleLayer`, প্রতিটা Self Service check, আর অ্যাপ যে user object পায় (login, `/api/auth/me`), সবাই অ্যাপের ছোট অনুমতিই দেখে, আর অ্যাপের menu-ও সেভাবে লুকায়। Chat, Calls, Mail-এর ৩০ সেকেন্ডের access cache অ্যাপের request-এ ব্যবহার হয় না।
- সীমা: ফোনের browser দিয়ে ওয়েবসাইট খুললে সেটা Web হিসেবেই গণ্য হয়; শুধু APK আলাদা চেনা যায়।

## Employee Tracking: path পরিষ্কার রাখা ও Fake GPS ধরা

**Map-এর path (`src/lib/trackPath.ts` `cleanPath`):** জমা থাকা কোনো point মোছা হয় না; শুধু route-এ কোনটা আঁকা হবে তা বাছা হয়।
- **Rough** — ফোনের নিজের accuracy ±১০০ m-এর চেয়ে খারাপ (GPS না পেয়ে Wi-Fi / mobile tower-এর আন্দাজ, যা map-এ লম্বা সোজা লাফ আঁকত)।
- **Jump** — একটা মাত্র point লাইনের বাইরে: যেতে-আসতে ঘণ্টায় ১২০ km-এর বেশি লাগত, অথবা ২৫০ m+ দূরে অথচ আগের ও পরের point কাছাকাছি (১০ মিনিটের মধ্যে out-and-back)। সত্যিকারের যাত্রা একদিকে চলে বা কয়েকটা point রাখে, তাই থাকে।
- **Fake GPS** — ফোন বলেছে fix mock-location app থেকে (`location_pings.is_mock`); সবসময় লাল "!" চিহ্নে দেখায়, route-এ যায় না।
- উপরে "21 points · Show 3 rough · 1 fake GPS"; "Show … rough" চাপলে বাদ পড়াগুলো ধূসর দেখায়। Point-এ চাপলে "Accuracy: ± N m" আর সেই মাপের হালকা বৃত্ত। Report-এর table / PDF-এ সেই সারিতে Rough / Jump / Fake GPS লেখা। Live board-এ শেষ fix fake হলে ছবির ring লাল আর popup-এ সতর্কবার্তা। Stay Report fake GPS point-কে থাকা হিসেবে গোনে না।

**APK-এ (DutyTrackingService / LiveTrackingService, নতুন APK লাগে):** প্রতিটা fix-এ Android-এর `isMock()` দেখে `mock: true` পাঠায় (`MockLocation.java`); web watcher-ও (`backgroundTracking.ts`) plugin-এর `simulated` পাঠায়। পুরনো cached অবস্থান নতুন হিসেবে নেয় না (`setMaxUpdateAgeMillis`); চলার সময় প্রথম fix-এ একটু অপেক্ষা করে GPS-মানের fix নেয় (`setWaitForAccurateLocation`)। Battery বাঁচাতে বসে থাকার (idle) সময় আগের মতোই কম-শক্তির Balanced mode — আর সেখানে আগের অবস্থান থেকে নিজের ভুলের (±) সীমার মধ্যে থাকা rough fix-কে নড়াচড়া ধরে না (Wi-Fi drift): তাতে পুরো GPS অকারণে জাগে না, লাফও আঁকা হয় না।

**Remote Attendance Check In / Out-এ Fake GPS (নতুন APK লাগে):** Android অ্যাপে Check In / Out চাপলে অবস্থান নেওয়া হয় APK-এর নিজের `LocationAccess.getCurrentFix` দিয়ে (`src/lib/attendanceFix.ts`), যা অবস্থানের সাথে বলে fix-টা mock-location app থেকে এসেছে কিনা। Fake হলে map-ই খোলে না, "Fake GPS is on…" বার্তা দেখায়; map খোলা অবস্থায় "Use current location" চাপলেও একই। সার্ভারও (`POST /api/attendance/check-in` / `check-out`, off-site সহ) `mock: true` পেলে কিছুই রেকর্ড করে না — approval-এর জন্যও না — 400 ফেরত দেয় আর চেষ্টাটা `attendance_mock_attempts`-এ রাখে (কে, In না Out, অবস্থান, accuracy, project)। Web browser আর পুরনো APK এটা জানাতে পারে না; সেখানে আগের মতোই চলে।

## Employee Tracking: অ্যাপ বন্ধ থাকলেও location যায়

আগে প্রতিদিনের location পাঠানো হতো পাতার (WebView) timer দিয়ে। অ্যাপ background-এ গেলে Android সেই timer থামিয়ে দেয়, আর Recent apps থেকে সরালে পাতাটাই বন্ধ হয়ে যায়, তাই tracking বন্ধ হয়ে যেত। এখন নতুন APK-তে কাজটা করে Android-এর নিজের service, `DutyTrackingService.java`:

- এটা একটা foreground service ("Tracking is active" — "Your location is getting tracked" notification দেখায়; ১৪ নভেম্বরের আগে "Employee Tracking active")। নিজেই GPS fix জমায় আর `POST /api/tracking/ping`-এ পাঠায়: চলাফেরার সময় প্রতি ৩ মিনিটে, ১৫ মিনিট এক জায়গায় থাকলে প্রতি ১০ মিনিটে, পুরো পথের সব point একসাথে। প্রতি ২ মিনিটে ফোনের অবস্থা (Location on, অনুমতি, battery) যায় `/api/tracking/state`-এ।
- অ্যাপ background-এ থাকলে বা Recent apps থেকে সরালেও চলে। Android service বন্ধ করে দিলে নিজে আবার চালু হয় (`START_STICKY`)। ফোন restart বা অ্যাপ update হলে `BootReceiver` আবার চালু করে।
- সার্ভার "live" বললে (Live Follow, ride) `LiveTrackingService` চালু হয়, আগের মতোই।
- থামে logout হলে, tracking-এর অনুমতি তুলে নিলে (পাতা `clearTrackingSession` ডাকে), বা সার্ভার sign-in না মানলে (401/403)।
- প্রথমবার একবার জিজ্ঞেস করা হয় CredenceHR-কে battery optimisation থেকে বাদ দিতে। অনেক ফোন (Xiaomi, Oppo, Vivo, Samsung) নইলে background অ্যাপ বন্ধ করে দেয়।
- **Battery optimisation চালু থাকলেও** তিনভাবে চলতে থাকে:
  1. ফোন ঘুমিয়ে (Doze) থাকলে service-এর timer থেমে যায়, কিন্তু GPS fix এলে ফোন জাগে। তাই fix আসার সঙ্গে সঙ্গেই পাঠানো হয়, আর পাঠানোর সময়টুকু CPU জাগিয়ে রাখা হয় (৩০ সেকেন্ডের wake lock)।
  2. প্রতি ১০ মিনিটে একটা alarm (`setAndAllowWhileIdle`, `DutyAlarmReceiver`) বাজে, যা Doze-এও আসে। এটা তখনই একবার পাঠায়, আর Android service বন্ধ করে দিয়ে থাকলে আবার চালু করার চেষ্টা করে।
  3. **সার্ভারের পাহারা** (`TrackingWake.ts`, প্রতি ৫ মিনিটে): শেষ ২৪ ঘণ্টায় tracking করেছে কিন্তু ১২ মিনিট ধরে কোনো খবর নেই, এমন ফোনে একটা silent high-priority push (`tracking_wake`) যায়, প্রতি ফোনে ১৫ মিনিটে সর্বোচ্চ একবার। Android এমন push থেকে অ্যাপ বন্ধ থাকলেও tracking service আবার চালু করতে দেয়। যে ফোনে tracking চালু ছিল না (logout, অনুমতি নেই), সেটা push পেয়েও কিছু করে না।
- সীমা: ফোনের Settings থেকে অ্যাপ **Force stop** করলে, বা কিছু Xiaomi / Oppo ফোনে "Autostart" বন্ধ থাকলে, Android নিজেই অ্যাপের কাছে alarm বা push কিছুই পৌঁছাতে দেয় না। পরের বার অ্যাপ খুললে tracking আবার শুরু হয়।
- পুরনো APK-তে এই service নেই; সেখানে পাতা আগের মতোই পাঠায়।

## Employee Directory: খোঁজার সাথে Department-এর তালিকা

Search-এ নাম বা Employee ID লিখলে Department-এর তালিকা (ফোনে chip, কম্পিউটারে dropdown) শুধু সেই Department-গুলো দেখায় যেখানে ওই নামের কেউ আছে, আর প্রতিটার পাশে দেখায় সেখানে কতজন মেলে। "All"-এর পাশে মোট কতজন মিলেছে। Designation বা Company বাছলেও একইভাবে মেলে। কিছু না লিখলে আগের মতো সব Department আর প্রতিটার মোট লোক দেখায় (`EmployeeDirectory.tsx`)।

## IP দিয়ে খুললে domain-এ পাঠানো

`.env`-এ `IP_REDIRECT_TO=https://hr.credencegroupbd.com` থাকলে, কেউ browser-এ server-এর IP দিয়ে অ্যাপ খুললে (যেমন `http://203.95.222.58:3000/login` বা `http://192.168.66.4:3000/...`) একই পাতা domain-এ খোলে (302 redirect, পথ আর `?…` একই থাকে)। যা redirect হয় না: `/api`, `/iclock` (ZKTeco push), `/socket.io`, `/downloads`, GET ছাড়া অন্য request, আর Android অ্যাপের WebView (পুরনো APK এখনো IP থেকে চলে)। `127.0.0.1` / `localhost` (nginx-এর proxy) কখনো redirect হয় না। খালি থাকলে কিছুই হয় না। IP দিয়ে port 80/443 (360 ERP) nginx নিজে `https://360.credencegroupbd.com`-এ পাঠায়।

## Access Template: Module Access থেকে বানানো ও দেওয়া

Admin Panel → Users → Manage → **Module Access** পাতায়, "Copy access from…"-এর পাশে:

- **Save as template** (Users module-এর Edit / Add layer লাগে, একজনকে খোলা থাকলে): পর্দায় যা আছে (Save না করা বদলসহ) নাম দিয়ে template হয় — module, প্রতিটার ভেতরের layer, সব switch আর Mobile App (APK) access (`access_templates.access_json`)। Department-সীমা আর Tracking-এ কাকে দেখে, এগুলো প্রত্যেকের নিজের, template-এ যায় না। এর থেকে switch ও module-এর তালিকাও (`features_json` / `modules_json`) বসে, তাই Users তালিকার "Apply template…" আর Data Import-এর default template-ও একই দেয়।
- **Apply template…** (Users module লাগে): বাছলে form পূরণ হয়, "Copy access from…"-এর মতো — Save না চাপা পর্যন্ত কিছু বদলায় না, আর Save হয় প্রতিটা account-এর নিজের access endpoint দিয়ে (একই অনুমতি-যাচাই ও audit log)। Module Access থেকে বানানো template হুবহু বসে (পরে যোগ হওয়া, template-এ নেই এমন switch আগের মতো থাকে); পুরনো ধরনের template (শুধু switch + module) কেবল সেগুলো যোগ করে।
- Users → Access Templates তালিকায় এমন template-এ "Full access · layers + App" চিহ্ন; সেখানে switch / module বদলালে পুরো access-ও সেই মতো বদলায়।

## App restart-এর সময় "We'll be right back" পাতা

Deploy বা `pm2 restart`-এর সময় Node app কয়েক সেকেন্ড উত্তর দেয় না; nginx তখন নিজের সাদা "502 Bad Gateway" দেখাত। এখন nginx-এর `error_page 502 503 504 @credence_down` (`deploy/error-pages/README.md`) সেই সময় `deploy/error-pages/credence-down.html` দেখায় — app-এর কমলা পর্দা, icon (ফাইলের ভেতরেই, app ছাড়াই চলে) আর এক লাইন ইংরেজি লেখা। পাতাটা প্রতি ৫ সেকেন্ডে (এক মিনিট পর ১০ সেকেন্ডে) একই ঠিকানায় `HEAD` পাঠিয়ে দেখে; app উত্তর দিলেই নিজে reload হয়ে আগের পাতায় ফেরে। `/api/...` ও `/socket.io/...`-এ পাতা নয়, ছোট JSON error যায়। Status code 502-ই থাকে।

## Claim লেখার মাঝে পাতা নতুন করে শুরু না হওয়া

- **নিচে টেনে refresh (pull-to-refresh):** শুধু পাতার একদম উপরে, পাতার নিজের অংশে টানলে reload হয়। Popup / form-এর ভেতরে, input বা textarea-তে, আলাদা scroll হওয়া বাক্সে, বা `.liquid-glass-backdrop` / `[role=dialog]` / fixed অংশে টানলে কিছুই হয় না (`src/lib/usePullToRefresh.ts`) — আগে Claim form-এর ভেতরে উপরে scroll করতে গেলে পুরো অ্যাপ reload হয়ে লেখা হারাত। ছেড়ে দিলে অ্যাপের পেছনের পর্দা ঝাপসা হয়ে মাঝখানে theme-এর রঙে ছোট Infinity loader দেখায় (লোগো নয়; `ThemedInfinity.tsx` — অ্যাপের নিজের loader-এর SVG রূপ (`assets/infinity-loader.svg`, `infinity-loader.json`-এর export; নিজে-চলা SVG, কোনো animation player লাগে না), সাতটা stroke-রঙ `--g-accent` থেকে `color-mix` দিয়ে হিসাব করা (`.chr-il`, index.css), তাই Orange / Violet / Mono-তে আলাদা)। ওয়েব ব্রাউজারে প্রতিটা লোড বা Reload-এ (`index.html`) কমলা লোগোর বদলে theme-এর হালকা পর্দা ও একই loader আসে (HTML-এর সাথেই আঁকা), অ্যাপের কোড লোডের মুহূর্তে (`BootVeil.tsx`) একই loader থাকে — মাঝে ফাঁকা পর্দা থাকে না। Reload-এর পর loader অন্তত একটা পুরো ঘুরন (প্রায় 1.7 সেকেন্ড) চলে তারপর অ্যাপ দেখায় (`LoaderHold`, `BootVeil.tsx`) — অ্যাপ আগে তৈরি থাকলেও loader আধখানা এঁকে মিলিয়ে যায় না; পেজ আগেই 1.7 সেকেন্ড পেরোলে বাড়তি অপেক্ষা নেই। Android / iOS অ্যাপে শুধু টেনে reload করার পরের একবারের শুরুতে এটা আসে (`mpr_pull_reload` চিহ্ন); অ্যাপের সাধারণ শুরুতে লোগো ও খোলার animation আগের মতোই।
- **না পাঠানো form-এর খসড়া:** Bill Claim-এর নতুন claim (তারিখ, bill-এর সারি, বিবরণ, বাছাই করা ref) আর Check In/Out-এর Purpose লিখতে লিখতে এই ফোনে রেখে দেওয়া হয় (`src/lib/formDraft.ts`, key `chr_draft:<user id>:<form>`)। অ্যাপ reload / বন্ধ হয়ে আবার খুললে (যেমন camera বা file বাছতে গিয়ে Android অ্যাপ বন্ধ করে দিলে) form আবার খোলে, লেখা ফিরে আসে, উপরে সবুজ লেখা "Your unsent claim was brought back." আর "Start over" বোতাম। সংযুক্ত ফাইল রাখা যায় না — সেটা আবার দিতে বলা হয়।
- খসড়া প্রতি account-এর আলাদা (একই ফোনে অন্য login দেখে না), ৩ দিন পর বাদ, claim পাঠালে বা Start over-এ মুছে যায়, Cancel করলে আর নিজে খোলে না, আর sign-out-এ সব খসড়া মুছে যায় (`App.tsx`)। অন্যের হয়ে বা পুরনো claim edit করলে খসড়া রাখা হয় না।

## Check In/Out: এক নাম সব জায়গায়

আগের "Movement Claim" এখন সব জায়গায় **Check In/Out** — ফোনের নিচের menu-র বোতাম (আগে "Claim"), পাতার শিরোনাম (আগে "My Claims"), তালিকা খালি থাকার লেখা, popup-এর শিরোনাম, server-এর ভুলের বার্তা ("You are already checked in — check out first…") আর Assistant-এর উত্তর। অনুমতি, API (`/api/claims/*`) আর ডাটাবেস আগের মতোই; শুধু দেখানো নাম বদলেছে। Bill Claim আলাদা জিনিস, তার নাম বদলায়নি।

## Check In/Out: পুরো পর্দার map (Book a Ride-এর মতো)

ফোনে Check In/Out পাতার **Add Check In/Out** বোতাম (আর তালিকায় খোলা claim-এর **Check Out**), আর website-এ Check In / Check Out বোতাম এখন পুরো পর্দার map খোলে (`src/components/CheckInOutMap.tsx`; ফোনে পুরো পর্দা, বড় পর্দায় বড় card — বাঁয়ে map, ডানে panel)। আগের ছোট form-এর popup আর ছোট map-এর popup (`ClaimMapConfirm.tsx`) নেই।

**Map দ্রুত খোলা (ফোন ও APK):** Home খোলার পর ফোন অলস হলে Check In/Out-এর map-এর code (Leaflet সহ) আগেই নেমে থাকে (`UserPanel.tsx`, শুধু যাঁর Check In/Out চালু)। Map খোলে শেষ জানা অবস্থানে (১২ ঘণ্টার মধ্যে; `credence_last_fix`, `src/lib/currentCoords.ts`) — শুধু map-এর দৃশ্যের জন্য; Check In/Out-এর অবস্থান সবসময় নতুন GPS fix, তবে ফোনের ৩০ সেকেন্ডের মধ্যের fix গ্রহণযোগ্য (`maximumAge`)। একবার দেখা map-এর ছবি (OpenStreetMap tile) service worker (`public/sw.js`, এখন প্রতিবার app খুললেই register হয়) ফোনে রাখে — সর্বোচ্চ ৬০০টা, ৩০ দিন; একসাথে আগাম নামানো হয় না (OSM-এর নিয়ম)।

- নিজেই বোঝে কোনটা: খোলা claim নেই → **Check In**, আছে → **Check Out** (`GET /api/claims/status`)।
- map-এ নীল ফোঁটা = আপনি এখন; নিচের sheet-এ ঠিকানা (`/api/vehicles/places/reverse`), coordinate, "My location" বোতাম (GPS আবার পড়ে)।
- Check In: Purpose (খসড়া হিসেবে থাকে, আগের মতো; কর্মী নিজে লেখেন — কাছের project site বা browser / keyboard-এর কোনো সাজেশন আসে না, ১২ নভেম্বর থেকে), Remarks, **Check In here**।
- Check Out: Check In-এর জায়গার pin, সেখান থেকে আপনার কাছে ড্যাশ লাইন আর কত দূর এসেছেন, Remarks, **Check Out here**।
- একই API (`POST /api/claims/check-in`, `/api/claims/:id/check-out`), একই অনুমতি (`requireMovementClaimAccess`, Module Access → Check In/Out) আর একই approval। শেষে ফোনে উপরে ছোট বার্তা ("Checked in — have a safe trip!"), তালিকা নতুন হয়।

## Bill Claim: আগের "Conveyance Bill Claim" — নাম, API আর ডাটাবেস

"Conveyance Bill Claim" এখন সব জায়গায় **Bill Claim** — Dashboard-এর tile, পাতার শিরোনাম ("My Bill Claims"), "New Bill Claim" popup, পাশের menu, Module Access, Approval-এর ধরন, alert-এর লেখা, server-এর বার্তা, আর ভেতরের নামও:

| কী | আগে | এখন |
|---|---|---|
| টেবিল | `user_claims`, `user_claim_items`, `user_claim_references`, `user_claim_history`, `conveyance_claim_department_access` | `bill_claims`, `bill_claim_items`, `bill_claim_references`, `bill_claim_history`, `bill_claim_department_access` |
| কলাম | `*.user_claim_id`, `users.can_view_conveyance_claims` | `*.bill_claim_id`, `users.can_view_bill_claims` |
| API | `/api/user-claims/*`, `/api/users/:id/conveyance-claim-access`, `…/conveyance-claim-departments` | `/api/bill-claims/*`, `/api/users/:id/bill-claim-access`, `…/bill-claim-departments` |
| Admin module / URL | `conveyance`, `/admin/conveyance` | `bill_claim`, `/admin/bill-claim` (পুরনো link-ও এখানে খোলে) |
| Approval | request type `conveyance`, source `user_claim`, alert `conveyance_claim` / `conveyance_approval` | `bill_claim`, `bill_claim`, `bill_claim` / `bill_claim_approval` |
| Data Import layer | `import_conveyance` | `import_bill_claims` |

পুরনো ডাটাবেস server চালু হওয়ার সময় নিজে বদলে যায় (`billClaimRename.ts`, base schema-র ঠিক পরে, বাকি migration-এর আগে): টেবিল / কলাম / index rename, ENUM-এর মান বদল, আর দেওয়া অনুমতি (module, layer, App access, Access Template) নতুন নামে সরানো — ডাটা হারায় না, আর আবার চালালে কিছু করে না। **Conveyance Bill** (`conveyance_bills`, `conveyance_bill_items`, `/api/conveyance-bills`, Disburser ধাপ) আলাদা জিনিস — claim approve হলে যে বিল তৈরি হয় — তার নাম আগের মতোই।

## Payroll: বেতনের অঙ্ক দেখার আলাদা অনুমতি

Payroll module-এর নতুন layer **"See salary amounts"** (`salary_amounts`, Module Access → Payroll)। এটা না থাকলে:
- Payroll-এর প্রতিটা পাতায় (Dashboard, Payroll List, Approval-এর Salary sheet / Top Sheet / Month comparison, Loans, Bonus, Adjustment, Salary Setup…) সব টাকার অঙ্ক `*****` দেখায়; নাম, বিভাগ, মাস, দিন, status, কতজন — এসব দেখা যায়।
- সার্ভারই লুকায় (`payrollAmountMask.ts`, `/api/payroll`-এর সব উত্তরে): তাই Excel / PDF, Assistant বা সরাসরি API — কোথাও আসল অঙ্ক যায় না। Approval-এর সংযুক্ত ফাইল (scan) খোলা যায় না।
- Payroll-এ কিছু বদলানো যায় না (salary বানানো, edit, approve, pay…) — লুকানো অঙ্কসহ ফর্ম save হলে আসল বেতন ০ হয়ে যেত। পাতার ভেতরের এডিট বোতামও লুকায়।
- HR Operations → Reports-এর Salary / loan কলামও এই layer চায় (scheduled report-এ মালিকের অনুমতি দেখা হয়)।
- কর্মীর নিজের payslip, My Loan — এগুলো আলাদা, কখনো লুকায় না।

নতুন account-এ এটা টিক না দিলে থাকে না (explicit-only)। চালু হওয়ার সময় একবার (startup marker `payroll_salary_amounts_grant`), তখন যাঁদের Payroll ছিল তাঁরা সবাই এটা পেয়েছেন, যাতে কেউ আগের দিনের দেখা হারান না; Superadmin চাইলে Module Access থেকে খুলে নিতে পারেন।

## Mobile App (APK) চালু: একসাথে অনেকের, আর নতুন account-এ নিজে থেকেই

আগে নতুন account-এ Mobile App বন্ধ থাকত, আর Module Access-এ একজন একজন করে চালু করতে হতো। এখন (`AppAccess.ts`, `AppAccessBanner.tsx`):
- **Users পাতার উপরে**: "N accounts can't use the Mobile App yet" — **Show them** (শুধু তাঁদের তালিকা) আর **Turn on for all N** (একবার জিজ্ঞেস করে সবার চালু)। তালিকায় তাঁদের নামের পাশে "No app"; ফিল্টার "Mobile App off"।
- **কয়েকজন টিক দিয়ে**: উপরের বারে **Mobile App: Turn on / Turn off** — Department ফিল্টার করে "সবাই" টিক দিলে পুরো Department একবারে।
- **"New accounts get the Mobile App"** (Superadmin, workspace ধরে; শুরুতে চালু): যে account-এ নিজের কিছু ঠিক করা নেই (`users.can_use_app` = NULL, নতুন সব login — Users, Employees, Data Import) সে এই setting মানে; তাই নতুন কর্মী প্রথম দিন থেকেই app-এ ঢুকতে পারেন, website-এর সমান অনুমতি নিয়ে। বন্ধ করলে নতুনরা শুধু website; যাঁদের হাতে চালু / বন্ধ করা আছে তাঁরা যেমন আছেন।

পরীক্ষা: `docs/test-logs/2026-11-12/scripts/app-access-*.mjs` — API ১৮/১৮, browser ৯/৯।

## Designations: সব company মিলে একটা তালিকা, প্রতিটার স্থায়ী Code (১৭ নভেম্বর)

Admin Panel → Employee Management → **Designations** (module `designations`, `DesignationRoutes.ts`, `DesignationsPanel.tsx`):
- **Code:** প্রতিটা পদের নিজে থেকে দেওয়া code `DSG-001`, `DSG-002`… — নাম বদলালেও বদলায় না, merge / delete হলেও সেই code আর কাউকে দেওয়া হয় না (`designations.code_no` শুধু বাড়ে, পুরোনো সারি `is_deleted` / `merged_into` হয়ে থাকে)।
- **একটা তালিকা সব company-র** (`designations`-এ company নেই); কর্মীর সংখ্যা সব company মিলিয়ে।
- **শুরুতে ও সবসময় কর্মীদের থেকে:** কর্মীর designation এখনও লেখা (`all_employees.designation` — সব পাতা ও report যা পড়ে), সাথে `all_employees.designation_id`। একটা linking pass (Designations খুললে, form-এর তালিকা চাইলে, প্রতি ১০ মিনিটে, Rename / Merge-এর আগে) প্রতিটা কর্মীর লেখা তালিকায় মেলায়: বড়-ছোট হাতের অক্ষর, বাড়তি ফাঁকা, বিন্দু আলাদা পদ বানায় না (লেখাও ঠিক নামে বদলায়); নতুন নাম এলে নতুন পদ (সবচেয়ে বেশি মানুষের বানানটা নাম); merge করে সরানো নাম বা পুরোনো code (Excel-এ "DSG-006") এলে রাখা পদে যায়। তাই Employees form, Excel import, Onboarding, HR action — কোনোটা আলাদা করে বদলাতে হয়নি।
- **একই পদের ভিন্ন বানান:** "Senior Executive / Sr. Executive / Sr Executive" (Sr→Senior, Jr→Junior, Asst→Assistant, Dy→Deputy, Mgr→Manager…) হলুদ ঘরে দল হয়ে আসে, **Merge** — কোনটা রাখবে বাছা (যার মানুষ বেশি সেটা আগে থেকে বাছা)। নিজে থেকে কিছু মেশায় না। নতুন যোগ / rename-এ: হুবহু একই নাম → আটকায় ("already exists (DSG-007)"); কাছাকাছি → জিজ্ঞেস করে, "Add anyway"।
- **Rename / Merge সবখানে:** কর্মী (সব company), আর যেসব নিয়ম নাম ধরে চলে — OT rates, Leave workflows, company assignment, Job postings, Onboarding। ইতিহাস (Transfer, আগের অভিজ্ঞতা) আগের নামেই; Service Book-এ পদোন্নতি হিসেবে যায় না। Popup আগে দেখায় কতজন / কোথায় বদলাবে, সবুজ ঘরে "Code … stays the same"।
- **Level ↑↓** (১ = সবার উপরে), **Active / Inactive** (Inactive পদ form-এর তালিকায় আসে না), **Delete** শুধু যার কেউ নেই।
- **Employee form** (Edit / New employee, Transfer-এর "New Designation"): Designation ঘরে লিখলে তালিকা থেকে খোঁজে (`<Combobox free>`, `GET /api/designations/options`); তালিকায় নেই এমন নাম লিখলে লেখা থাকে "New designation — it is added to Designations when you save"।
- **অনুমতি:** module Designations — read (দেখা), edit_add (যোগ / rename / merge / level / active), delete_trash (মোছা); Superadmin সবসময়। নামগুলো (form-এর তালিকা) Admin Panel-এর যেকোনো account পড়তে পারে।

## Department: Head of Department আর টিম ধরে Supervisor

Admin Panel → Departments → Edit (`DepartmentTeams.ts`, `DepartmentTeamsEditor.tsx`):
- **Head of Department** — একজন (`departments.head_user_id`)।
- **Teams** — প্রতিটা টিমের নাম, নিজের **Supervisor**, সদস্য (একজন কর্মী একটাই টিমে)। একটা টিমে টিক দেওয়া যায় "বাকি সবাইও" — যাঁরা অন্য কোনো টিমে নেই (নতুন কর্মীও নিজে সেখানে পড়েন)। Backup Supervisor নেই।
- **অন্য department-এর মানুষও team-এ (১৫ নভেম্বর):** একজন Supervisor-এর অধীনে কয়েক project / department-এর মানুষ থাকতে পারেন। টিমের **"Add people by project"** (১৬ নভেম্বর থেকে এই ক্রমে): ১) আগে এক বা একাধিক **Project / Work station** (Employees → Branch; সব department মিলিয়ে পাশে কতজন, অনেক থাকলে খোঁজার ঘর), ২) তারপর **Department** — শুধু বাছা Project-গুলোতে যাঁরা আছেন তাঁদের department, পাশে কতজন; ১৭ নভেম্বর থেকে শুরুতে **এই department-ই বাছা থাকে আর তার সবাই নিজে থেকে টিক হয়ে যান** (যিনি এখন অন্য টিমে আছেন তিনি বাদে — টিক দিলে সরে আসবেন); অন্য department-এর chip বা "All departments" চাপলে তাঁরা তালিকায় আসেন, টিক হাতে; বাছা Project-এ এই department-এর কেউ না থাকলে তা লেখা থাকে। ৩) তালিকা Project ধরে ভাগ করা, প্রতিটা ভাগে "Everyone at this project", উপরে **Select all** → "Add N to team"। নতুন কর্মীর নিয়ম প্রতিটা বাছা Project-এ **শুধু এই department-এর** ("(<Department> only)"; ১৭ নভেম্বরের আগে বানানো "any department" নিয়ম যেমন ছিল থাকে, × দিয়ে বাদ দেওয়া যায়; department save না হওয়া পর্যন্ত id নেই বলে তখন "any department")। "Add one person (any department)" আগের মতো হাতে বাছাই। অন্য টিমে থাকলে কমলা "now in … team" — যোগ করলে সেখান থেকে চলে আসে (অন্য department-এর টিম থেকেও)। সদস্যরা Work station ধরে সাজানো, প্রতিটার "Remove all"; অন্য department-এর সদস্যের চিপে তাঁর department। একজন করে যোগের ঘরও এখন সব department থেকে খোঁজে।
- **টিম খোলা / বন্ধ (১৭ নভেম্বর):** Edit Department-এ একটার বেশি টিম থাকলে প্রতিটা টিম এক লাইনে (নাম · Supervisor · কতজন · new joiners কটা project-এ · everyone else), চাপলে খোলে; উপরে "Open all / Collapse all"। একটা টিম থাকলে খোলা। "Add team" নতুন টিম **সবার উপরে** খোলা অবস্থায় যোগ করে আর নামের ঘরে cursor দেয় (save-এর পরে টিম আগের মতো নাম ধরে সাজানো)।
- **Branch / Project-এর নাম বদল (১৭ নভেম্বর):** Admin Panel → Branches-এ নাম বদলালে (`PUT /api/branches/:id`) কর্মীরা সেই branch-এই থাকেন (যোগ `branch_id` দিয়ে, বদলায় না), যুক্ত Project-এর নামও বদলায়; এখন সাথে পুরনো নামের লেখা কপিগুলোও নতুন নাম পায়: কর্মীর `all_employees.branch` (রিপোর্ট ও search পড়ে), টিমের new joiners নিয়ম `department_team_auto.branch` (নাম দিয়ে মেলে — আগে পুরনো নামে থেকে নতুন কর্মী আর টিমে ঢুকত না), office machine-এর `zk_devices.branch`, holder ছাড়া SIM-এর `mobile_sims.duty_location` (SIM-এর পুরনো holder-এর ইতিহাস আগের নামেই থাকে)। উত্তরে `renamed` কত সারি বদলাল, পাতায় "The new name is also on …"। অন্য branch-এর নাম (বড়-ছোট হাতের পার্থক্য বাদে) দিলে আটকায়। Branch মুছলে কর্মীদের `branch_id` খালি হয় (foreign key SET NULL), নামের লেখা থাকে — মোছার আগে লাল প্রশ্নে সেটা বলে, নাম বদলাতে চাইলে Edit করতে বলে।
- **Employee Directory-র "Reports to" (১৭ নভেম্বর):** আগে শুধু Direct Supervisor (Employees → Supervisor, `employee_supervisors.is_direct = 1`) দেখাত, তাই Departments → Teams দিয়ে Supervisor দেওয়া কর্মীর পাশে "Not set" আসত। এখন request যে ক্রমে যায় সেই ক্রমে (`GET /api/employee-directory`, `EmployeeDirectoryRoutes.ts`): Direct Supervisor → নিজের টিমের (বা "everyone else" টিমের) Supervisor (`teamSupervisorByEmployee`) → Department-এর Head; নিজে কখনো নিজের নন। Directory আগের মতো এক মিনিট cache রাখে, তাই বদল এক মিনিটের মধ্যে দেখায়।
- **নতুন যোগদানকারী নিজে থেকে:** "Also add new joiners at … to this team" টিক (শুরুতে চালু) দিলে প্রতিটা বাছা Work station + Department (বা "any department")-এর জন্য একটা নিয়ম (`department_team_auto`, টিমে সবুজ চিপ, × দিয়ে বাদ)। নিয়মের পরে তৈরি হওয়া, চালু, কোনো টিমে নেই এমন কর্মী সেই টিমে যোগ হন — Supervisor খোঁজার আগে, Departments-এ টিম খুললে, আর প্রতি ৫ মিনিটে (`applyAutoTeams`)। হাতে বাদ দিলে আর ফিরে আসেন না (`department_team_auto_done`); নিয়ম না বদলালে তার তারিখ বদলায় না, তাই পুরোনো কর্মী ঢোকেন না।

**Approval ধারা** (`createTemplateApprovalRequest`, server.ts) — প্রতিটা অনুরোধে:
1. **Supervisor**: কর্মীর নিজের Direct Supervisor (Employees → Supervisor) থাকলে তিনি; না থাকলে **নিজের টিমের Supervisor** (যে department-এর টিমই হোক) — অন্য টিমের Supervisor কখনো নয়। টিমে নেই (আর "বাকি সবাই" টিমও নেই) → এই ধাপ নেই। Supervisor নিজে অনুরোধ দিলে এই ধাপ বাদ।
2. **Head of Department** — শুরু থেকেই সবসময় (আলাদা সুইচ নেই), Department-এ Head থাকলে। Head নিজে অনুরোধকারী বা একই মানুষ আগের ধাপের Supervisor হলে বাদ (`approval_requests.head_step_user_id`)।
3. তারপর Approval Template-এর layer-গুলো।

টিম / সদস্য / Head বদলালে অপেক্ষমাণ অনুরোধ নিজে নতুন মানুষের কাছে যায় (reconcile); Head সরালে Head ধাপ বাদ দিয়ে পরের layer-এ।

**আগের Department Supervisor (একবার, startup marker `department_teams_from_supervisor`)**: যে Department-এ Supervisor ছিলেন ("approval-এ রাখা" চালু), সেখানে "<Department> team" — Supervisor তিনি, "বাকি সবাই" টিক দেওয়া — আর Head না থাকলে Head-ও তিনি (Head = Supervisor বলে Head ধাপ বাদ): আগের মতোই সব অনুরোধ তাঁর কাছে যায়, Tasks / Targets / Module Access-এও আগের মতো।

অন্য জায়গা: Tasks-এ "department head" = Head of Department; Targets-এ Head পুরো Department দেখেন, টিম Supervisor নিজের টিম; Module Access-এ Head বা টিম Supervisor-এর Department প্রথমবার টিক দেওয়া থাকে; OT Approval-এ টিম Supervisor = Team Supervisor।

পরীক্ষা: `docs/test-logs/2026-11-12` — API ৩৩/৩৩, browser ৭/৭, migration।

## Overtime (OT) আর Security Guard

OT নিজে হিসাব হয়, Roster-এ ঠিক হয়, যিনি অনুমোদন দেবেন তিনি setting-এ ঠিক করা, আর Payroll-এ নিজে বসে (`OvertimeCalc.ts`, `OvertimeRoutes.ts`, `GuardRoutes.ts`)।

1. **Payroll → OT Rules** (layer `ot_rules`): rate-এর ধরন (শ্রম আইন: মূল ÷ ২০৮ × ২ / নির্দিষ্ট ৳ ঘণ্টায় / gross ভিত্তিক), গুণক, "কত মিনিট পর থেকে" (৩০), "গোল করা" (৩০), দিনে / মাসে সর্বোচ্চ, office-এর সময় (roster না থাকলে), **কে অনুমোদন দেবেন** (Team Supervisor / Roster manager / যেকোনো একজন / দুজনই পরপর), পদ বা কর্মী ধরে নিজের rate, আর **কে OT পাবেন** (`all_employees.gets_ot`, শুরুতে সবার বন্ধ)।
2. **Duty Roster → Shifts**: প্রতিটা shift-এ "স্বাভাবিক সময়" আর তার বেশি সময় "OT হিসেবে টাকা" নাকি "বেতনের মধ্যেই" (guard-এর ১২ ঘণ্টা: ৮ স্বাভাবিক + ৪ OT, বা ১২-ই বেতনে)। **Roster**-এ দিনের ঘরে "+১ / +২ ঘণ্টা OT" (আগে থেকে অনুমোদিত)।
3. **হাজিরা সবার মতো**: app Check In / Out, office device বা Site Attendance muster — দিনের প্রথম In থেকে শেষ Out। রাতের shift পরের দিন সকালে শেষ হলেও যেদিন শুরু সেদিনের।
4. **হিসাব** (`ot_entries`, তালিকা / Payroll খুললে নতুন করে, যে দিনের সিদ্ধান্ত হয়ে গেছে সেটা বদলায় না): কাজের দিনে shift শেষের পরের সময় (+ shift-এর ভেতরের OT), Off / ছুটির দিনে পুরো সময় (Off দিনের rate-এ)। Roster-এ আগে থেকে দেওয়া OT নিজে অনুমোদিত, বাকিটা অপেক্ষায়। "OT পান না" এমন কর্মীর বাড়তি সময় শুধু দেখায় (`not_eligible`), টাকা হয় না।
5. **অনুমোদন**: Duty Roster → **OT Approval** (layer `ot_approve`) বা Self Service → **Team OT** (`users.can_approve_team_ot`)। Team Supervisor = Direct Supervisor (login আছে এমন) বা Site Attendance team-এর supervisor / backup — শুধু নিজের team; Roster manager = `ot_approve` আছে আর Duty Roster-এর department-এ পড়ে। যাঁর supervisor নেই তাঁর OT Roster manager-এর কাছে। টিক দিয়ে একসাথে Approve, ঘণ্টা কমানো, Reject। "দুজনই পরপর" হলে supervisor হ্যাঁ বললে Roster manager-এর কাছে যায়।
6. **Payroll → Run Payroll**: অনুমোদিত ঘণ্টা, rate আর টাকা নিজে বসে (মাসের সর্বোচ্চ মেনে); অপেক্ষায় থাকলে সতর্কতা। হাতে বদলালে কারণ লিখতে হয় (`ot_payroll_changes`)। Payslip-এ "Overtime (১৮ h × ১১৫.৩৮)"।
7. **Self Service → My OT** (`users.can_view_my_ot`): নিজের OT — ঘণ্টা ও অবস্থা, টাকা নয়।
8. **Security Guard** — Duty Roster → **Guard Posts** (layer `guard_posts`): post আর কোন shift-এ কতজন লাগবে, সপ্তাহের coverage (খালি লাল), এক ক্লিকে relief (যিনি Off বা অন্য shift-এ; relief-এর সময় OT, অপেক্ষায়), আর ছক দিয়ে মাস ভরা (৬ দিন ১ Off / দিন-রাত প্রতি সপ্তাহ / ৪ দিন ৪ রাত ২ Off)। Guard-এর হাজিরার আলাদা কিছু নেই।
9. **অন্য project-এর relief guard** (১৫ নভেম্বর): প্রতিটা post-এ "Check-in site (Project)" বসানো যায়। Board-এ approve হওয়া ছুটির guard-এর নাম কাটা ("Sick Leave" ইত্যাদি), আর আজকের shift শুরুর ৩০ মিনিট পরও Check In না দিলে "Not in" — দুজনই গোনা হয় না, post খালি দেখায়; উপরে "Today: … needs N more" আর "Find relief"। Relief বাছাই: আগে একই site-এর ফাঁকা guard, তারপর অন্য site — কাছেরটা আগে (দূরত্ব km), টানা shift হলে "Long stretch in a row"; ছুটিতে থাকা বা ওই সময় অন্য shift-এ থাকা কেউ আসে না। Relief বসালে guard alert পান, আর **শুধু সেই duty-র সময়** (শুরুর ৩০ মিনিট আগে থেকে শেষের ৩০ মিনিট পর পর্যন্ত) সেই Project-এ Check In / Out দিতে পারেন (`activeReliefDuties`, `getAllowedProjectIds`); তারপর আবার শুধু নিজের site। রাতের relief-এর সকালের Out যায় duty-র দিনের In-এ। ফোনের My Attendance-এ "RELIEF DUTY" বাক্স (কখন, কোথায়, "Check In here"); site supervisor-এর muster-এ সেদিন relief guard-ও আসেন ("Relief · post · shift") আর তাঁকে mark করা যায়। API: `GET /api/guard/my-relief` (নিজের), `/api/guard/free?post_id=`; নতুন অনুমতি নেই — Guard Posts layer আগের মতো।

পরীক্ষা: `docs/test-logs/2026-11-11/scripts/ot-*.{ts,mjs}` — হিসাব ১৭/১৭, API ৬৪/৬৪, browser ৩২/৩২।

## Admin Dashboard: Pending Attendance — একসাথে Approve

Admin Dashboard-এর **Pending Attendance Approval** (মাঠ থেকে Check In/Out) আর **Pending Attendance Recon.** (হাজিরা সংশোধন) — দুটোতেই চাপলে একই popup খোলে (০ থাকলেও; "Nothing is waiting")। যে সারি এই অ্যাকাউন্ট approve করতে পারে, শুধু তার পাশে tick box; উপরে "Select all you can approve or reject", নিচে **Approve selected (n)** — জিজ্ঞেস করে (`confirmDialog`) তারপর একটা একটা করে approve করে, আর তালিকা নতুন করে আনে। পাশে কারণ লেখার ঘর আর **Reject selected (n)**: কারণ না লিখলে হয় না (employee দেখেন), লাল confirmDialog-এর পর টিক দেওয়াগুলো একটা একটা করে reject হয় — একই route (`/api/my-approvals/:id/act` `rejected` বা `/api/attendance/corrections/:id/decision` `reject`, কারণসহ), approve-এর একই অধিকার। কে পারে তা সার্ভার ঠিক করে (`/api/admin-dashboard/extras`, প্রতিটা সারির `approve`), একক approve-এর একই নিয়মে:
- Approval Workflow-এ থাকা অনুরোধ: Superadmin, বা যাঁর ধাপে এখন অপেক্ষা (`getCurrentStepApprovers`) → `POST /api/my-approvals/:id/act`।
- Workflow-এর বাইরে হাজিরা সংশোধন: Attendance module থাকলে → `POST /api/attendance/corrections/:id/decision`।
এই endpoint-গুলো প্রতিটা approve-এ আবার যাচাই করে, তাই tick box না থাকা সারি API দিয়েও approve হয় না (403)। কয়েক ধাপের workflow-এ এক ধাপ approve হলে বার্তায় আলাদা লেখা থাকে: "passed to the next approver"।

## Admin Dashboard ও PEPM: যা অনুমতি আছে শুধু তাই

- **Admin Dashboard** (`AdminDashboard.tsx`, `AdminDashboardWatch.tsx`): প্রতিটা tile, card আর তার request নিজের module থাকলে তবেই — ছুটির tile / Leave Balance / Leave Calendar `leave_applications`, Quick View / Attendance Summary / Attendance Missed `attendance_reports`, Claim Amount `bill_claim`, Disburse ও Claim chart `bill_claim` বা `disbursement`, Advance `payroll`, Asset `asset_management`, Birthdays `employees`, Attendance Approval / Recon. `attendance`, Status / Document `hr_operations`; New Joiners, Offboarding, Loans & Mobile Bill, Recruitment-ও নিজের module-এ। Superadmin সব দেখেন। Task Status Overview-এর Bill Claim সারি এখন `bill_claim` module-এর (আগে ভুল করে "Check in/out" নামে Check In/Out module-এ ছিল)।
- **PEPM ডাটা পড়া** (Budget, item, MPR No, Job, delivery lead time): Superadmin, Budget switch চালু, Job Edit, বা Imports / MPR Nos / Reports / Projects module থাকা Admin (`requireBudgetRead`, server.ts)। Admin Panel Budget ও MPR তালিকা শুধু Imports, MPR Nos, Reports tab-এ আনে।

## Login পাতা দ্রুত খোলা (PageSpeed)

Website-এ sign-in না করা অবস্থায় প্রথমে শুধু login পাতার কোড আসে (`main.tsx`-এর `WebSignIn` → `AuthScreen`), পুরো অ্যাপ (`App.tsx`: sidebar, chat, call, socket…) নয়। পাতায় প্রথম ছোঁয়া / টাইপ করলে অ্যাপের কোড পেছনে নামতে শুরু করে; sign-in সফল হলে আগের মতোই session রাখা হয় (আগের sign-in-এর কিছু দেখায় না), অ্যাপের কোড আর Dashboard-এর কোড তৈরি হলে `<App freshLogin>` খোলে — আগের মতোই Dashboard-এ নামে (মনে রাখা Self Service পাতায় নয়)। New Joiner-এর অস্থায়ী login আগের মতো শুধু My Onboarding। আগে থেকে sign-in থাকলে, বা Android / iOS app-এ, অ্যাপের কোড সঙ্গে সঙ্গে নামে — আগের মতোই। Login-এর ছবি: animation-এর প্রথম frame একটা ছোট WebP (`office-illustration-still.webp`, ৩৪ KB) হিসেবে সাথে সাথে দেখায়; animation (Lottie player + ৮৬৫ KB data) শুরু হয় পাতায় প্রথম ছোঁয়া / mouse নড়া / টাইপের পর ("reduce motion"-এ কখনো না; app-এ সাথে সাথে)। Inter font `index.html` থেকে non-blocking লোড হয় (আগে `index.css`-এর `@import` প্রথম আঁকা আটকাত), browser tab-এর icon ৬৪ px (`favicon-64.png`, আগে ৫১২ px-এর ১৪০ KB)। `/privacy`, `/verify`, `/chat` নিজের আলাদা ছোট অংশ। নতুন কোনো অনুমতি বা API নেই।

## Login পেজের animation ডিভাইসে রাখা

Login পেজের illustration animation (`office-illustration.json`, ~৮৬৫ KB, gzip-এ অনেক ছোট) একটা আলাদা JSON ফাইল, যার নামে তার content-এর hash থাকে। প্রথমবার নামার পর browser-এর **Cache Storage**-এ (`credence-static-v1`) রাখা হয় (`src/lib/assetCache.ts`, `src/lib/authHeroAsset.ts`)। website, ফোনের browser, "Add to Home screen" আর Android অ্যাপ সব জায়গায় পরের বার network ছাড়াই দেখায়। সাধারণ HTTP cache-এর মতো এটা browser-এর জায়গা দরকার হলে মুছে যায় না। login অবস্থায় অ্যাপ খোলার ৮ সেকেন্ড পর একবার পেছনে নামিয়ে রাখে, তাই sign-out-এর পর login পেজে সাথে সাথে আসে। animation বদলালে নতুন hash হয়, নতুনটা নামে, পুরনোটা মুছে যায়। শুধু অ্যাপের স্থির ফাইল রাখা হয়, `/api`-এর কোনো data কখনো না।

## Admin Panel: কম্পিউটারে Edit জায়গায় দাঁড়িয়েই

Departments-এ নিচের দিকের কোনো সারির Edit চাপলে আগে পাতার উপরের form ভরত — উপরে scroll করে আবার নিচে ফিরতে হতো। এখন একই form popup-এ খোলে, যেখানে আছেন সেখানেই (`PhoneSheet` `editPopupOnDesktop`); পাতা নড়ে না, Save / Cancel / ✕ / Esc / বাইরে ক্লিকে বন্ধ। "Add" form উপরে আগের মতো। ফোনে আগের মতোই নিচ থেকে sheet। অন্য পাতায়ও একই option দিয়ে চালু করা যায়।

## Admin Panel: ফোনে Self Service-এর মতো

ফোনে (৭৬৭ px পর্যন্ত) Admin Panel-এর প্রতিটা পাতা, Payroll আর Leave Manage Self Service-এর মতো দেখায় (পরিকল্পনা ও তালিকা `docs/plans/admin-panel-mobile.md`)। Desktop হুবহু আগের মতো — সব বদল শুধু ফোনে, `<html data-admin-phone>` থাকলে।

- **Header:** module-এর নাম মাঝে, গোল Back (এক ধাপ পেছনে — module থেকে Admin Dashboard, সেখান থেকে Dashboard), ডানে ⋮; কমলা logo bar আর breadcrumb ফোনে নেই (`src/lib/adminPhone.ts` `useAdminPhonePage`, Navbar.tsx)।
- **পাতা:** বাইরের সাদা বাক্স নেই, ভেতরের কার্ড কার্ডই থাকে; sub-tab একসারি গোল chip (পাশে সরে); বোতাম ও ঘর অন্তত ৪০ px, লেখা অন্তত ১২ px (`index.css`)।
- **তালিকা:** প্রতিটা table-এর সারি একটা কার্ড — প্রথম ঘর শিরোনাম, বাকি ঘর "column-এর নাম  মান", বোতাম কার্ডের ভেতরেই। Table-এ কিছু বদলায় না, শুধু ঘরে column-এর নাম (`data-label`) বসে; ফোনের layout বন্ধ হলে সরে যায়।
- **Duty Roster → Roster-এ Designation filter (১৯ নভেম্বর):** Department-এর পাশে Designation (`SearchSelect`, শুধু বাছা Department-এর পদবি, কতজন সহ) — যেমন HR & Administration-এর শুধু Office Support Staff বেছে Weekly pattern দেওয়া যায় (pattern শুধু দেখানো কর্মীদের ওপর)। নামের নিচে Employee ID · পদবি · Department। নতুন data বা অনুমতি নেই — একই `/api/roster` তালিকা।
- **Grid:** Duty Roster আর Monthly Attendance Report (দিনের নম্বরের column) table-ই থাকে — নামের column স্থির ও সরু, দিনগুলো পাশে সরে।
- **Add ফর্ম আর filter:** Department, User, MPR No, Branch, Project-এর "Add" ফর্ম আর Remote Attendance ও PEPM Reports-এর filter ফোনে একটা বোতাম; চাপলে একই ফর্ম নিচ থেকে sheet-এ (`src/components/PhoneSheet.tsx`)। ফর্ম সবসময় mounted থাকে, তাই লেখা হারায় না; pencil-এ edit করলে sheet নিজে খোলে, বন্ধ করলে edit বাতিল; save হলে বা Apply চাপলে বন্ধ হয়। Filter-এর বোতামে কয়টা filter বসানো আছে তার সংখ্যা।
- **লম্বা ব্যাখ্যা:** ১৬০ অক্ষরের বেশি ধূসর অনুচ্ছেদ দুই লাইন + "More"; ছুঁলে পুরোটা।

## App খোলা: splash → প্রথম frame → launch animation

App-এর icon "smile curve" (PR #2): উপরে কমলা অংশে CREDENCE, নিচে cream রঙের বাঁকা অংশে HR। Android: `android/app/src/main/res/mipmap-*` (adaptive foreground / background, round, legacy); website, "Add to Home screen" আর iPhone: `public/icons/app-180/192/512.png` আর `app-512-maskable.png` (manifest-এর maskable, চারপাশে ফাঁকা জায়গা রেখে), `public/favicon.png` (গোল), iOS app: `AppIcon-512@2x.png`। এগুলো design-এর ৩৩৬ px tile (`src/assets/boot/app-icon-336.webp`) থেকে বানানো, কোণগুলো পাশের রঙে ভরা (iPhone / Android নিজে কোণ গোল করে)। অ্যাপের ভেতরের রং আগের মতো বেগুনি।

Android app খুললে তিনটা ধাপ, প্রথম দুটোর ছবি হুবহু এক, তাই মাঝখানে কিছু বদলায় না:

1. **Native splash** (`drawable*/splash.png`, সব density, port / land, night): কমলা gradient, মাঝখানে নতুন icon। Android 12+ নিজের splash আঁকে (icon + রং): `styles.xml`-এর `windowSplashScreenBackground` `#F47920`, তাই সেটাও কমলা, সাদা ঝলক নেই।
2. **WebView-এর প্রথম frame** (`index.html` `#mpr-boot-spinner`): একই gradient, icon (WebP, HTML-এর ভেতরেই — কোনো request লাগে না) animation-এর প্রথম frame-এর মাপে (৩৬০ px চওড়া ফোনে 112 px, চওড়া অনুযায়ী 95–140 px)। JS নামার আগেই দেখায়; website-এও লোড হওয়ার সময় এটাই দেখায়। টেনে reload করার পর্দাও (App.tsx) একই।
3. **Launch animation** (`src/components/BootIntroAnimation.tsx`, শুধু native app — `shouldShowBootIntro()`, প্রায় ৪.২ সেকেন্ড): icon মিলিয়ে যায় → CREDENCE-এর অক্ষর একে একে ওঠে → wedge D-এর ওপর উল্টে বসে → একটা বিন্দু লম্বা রেখা হয়ে smile curve-এ খোলে (cream অংশ পুরো পর্দা জুড়ে) → HR আর "OUR PEOPLE · OUR PRIDE / Credence Family.." → অ্যাপের ওপর থেকে মিলিয়ে যায়। নিচে একটা পাতলা loading line পুরো সময় ভরে। একবারই চলে, প্রতি app চালুতে একবার (পাতা নিজে reload হলে — account বদল, নতুন deploy — আবার না; `main.tsx`, `sessionStorage` `chr_boot_intro_played`)। ছুঁলে সঙ্গে সঙ্গে বন্ধ। ফোনে "Reduce motion / Remove animations" চালু থাকলে animation চলে না। ছবি আর slogan-এর font (Manchester Signature, typeline studio) `src/assets/boot/`-এ। animation চলার সময় নিচে অ্যাপ লোড হতে থাকে। তাই ধীর ফোনেও যেন না আটকায়, চলমান সব অংশ শুধু transform / opacity বদলায়, যা GPU নিজে চালায়: smile-টা একবার আঁকা ছবি, সেটাকেই টেনে খোলা হয়। width, left/top বা clip-path বদলানো হয় না, কারণ ব্যস্ত main thread-কে সেগুলো প্রতি frame-এ নতুন করে আঁকতে হয়। শুরুর আগে ছবি আর font লোড ও decode হওয়া পর্যন্ত (সর্বোচ্চ ১.৫ সেকেন্ড) splash frame ধরে রাখা হয়, যাতে মাঝপথে কিছু হঠাৎ না আসে।

## 360 ERP থেকে CredenceHR-এ সরাসরি ঢোকা (SSO)

CredenceHR → 360 ERP-এর (`Erp360SsoRoutes.ts`) উল্টো দিক, 360 ERP-এর নিজের partner SSO নকশা হুবহু মেনে (`Erp360InboundSsoRoutes.ts`, `src/components/SsoConsume.tsx`):

1. 360 ERP-এর **সার্ভার** (browser নয়) ডাকে `POST /api/v1/service/sso/initiate`, header `X-App-Id` / `X-App-Secret`, body `{ email, employee_id, name?, request_ip?, redirect_path? }`।
2. API পাহারা যাচাই করে: HTTPS, client চালু, secret মেলে, IP অনুমোদিত, প্রতি মিনিটের সীমা বাকি, আর এই route (`sso.initiate`) এই client-কে দেওয়া। প্রতিটা call, ব্যর্থ হলেও, `api_access_logs`-এ লেখা হয়।
3. মানুষটা মেলে **email আর Employee ID দুটো দিয়েই** (login email বা কর্মীর অফিস email), কর্মী সক্রিয় (`is_active`), account block নয় (Superadmin-এর block হয় না)। ৬৪ অক্ষরের এককালীন token তৈরি হয়, database-এ শুধু তার SHA-256 থাকে (`sso_login_requests`), মেয়াদ client-এর setting অনুযায়ী (ডিফল্ট ১২০ সেকেন্ড)। উত্তর `{ forward_url: <PUBLIC_APP_URL>/sso/consume/<token>, expires_in }`; অপ্রত্যাশিত ব্যর্থতায় সাধারণ বার্তা আর HTTP 500।
4. 360 ERP browser-কে `forward_url`-এ পাঠায়। পেজটা token সাথে সাথে ঠিকানা থেকে সরিয়ে `POST /api/auth/sso/consume` ডাকে। token এক ধাপে "ব্যবহৃত" হয়, দ্বিতীয়বার কখনো চলে না। তারপর password sign-in-এর হুবহু একই `finishLogin()` চলে: block, App access, ফোনের সীমা, workspace, onboarding, কিছুই বাদ যায় না। সফল বা ব্যর্থ সব চেষ্টা `sso_login_logs`-এ লেখা হয়। সফল হলে সবসময় **Dashboard**, না মিললে কারণ সহ login পেজের বোতাম।
5. **Android:** ফোনের browser-এ পেজটা জিজ্ঞেস করে "Open in the CredenceHR app" নাকি "Continue in the browser"। app-এ খুললে `credencehr://sso/consume/<token>` (manifest intent-filter, `main.tsx` `appUrlOpen` / `getLaunchUrl`), তারপর app থেকে password sign-in-এর মতোই location ও device তথ্য সহ। app না থাকলে browser-এই চলে।
6. **একাধিক application:** 360 ERP ছাড়াও যেকোনো application যোগ করা যায়, প্রত্যেকের **আলাদা** App ID ও App Secret, IP তালিকা, প্রতি মিনিটের সীমা, link-এর মেয়াদ আর চালু/বন্ধ। একটা বন্ধ করলে বা মুছলে বাকিগুলো চলে। জায়গা: Admin Panel → **Active Users → Partner app sign-in (SSO)** (শুধু Superadmin, API-ও `requireSuperAdmin`)। সেখানে Add application (নাম → Make its keys, secret একবারই দেখায়, শুধু hash থাকে), নাম বদল, New secret, Remove, আর application অনুযায়ী সাম্প্রতিক sign-in ও API call-এর log। partner-এর developer-দের জন্য পুরো guide: `docs/CredenceHR-SSO-API.md`।

## Welcome slides (প্রথম sign-in-এ)

কোনো account প্রথমবার CredenceHR খুললে (website বা app) চারটা পুরো-পর্দার slide একবার দেখায় (`src/components/WelcomeSlides.tsx`): **Welcome to CredenceHR**, **Check in from anywhere**, **Leave in two taps**, **You're all set!**। ছবি অ্যাপের নিজের animation (login-এর illustration, GPS, beach, plan)। → বা বাঁয়ে swipe = পরের, Back বা ডানে swipe = আগের, Skip = শেষ slide-এ, শেষে **Get started** = Dashboard। ফোনে পুরো পর্দা, বড় পর্দায় ঝাপসা পাতার উপর ফোন-মাপের card।

- দেখা হয়ে গেলে (Get started, বা Esc) `users.welcome_seen_at` বসে — ওই account আর কোনো ফোন বা কম্পিউটারে দেখে না (`WelcomeSlidesRoutes.ts`: `GET /api/welcome-slides/status`, `POST /api/welcome-slides/seen`)। নতুন joiner-এর অস্থায়ী login (My Onboarding) কখনো দেখে না।
- এই সুবিধা আসার আগে থেকে থাকা account-গুলোও একবার দেখে (তারা কেউ আগে দেখেনি)।
- Admin Panel → **Active Users → Welcome slides** (শুধু Superadmin, API-ও `requireSuperAdmin`): সবার জন্য চালু/বন্ধ, কতজন দেখেছেন, আর **Show again to everyone** (`welcome_slides_settings.reset_at`) — বড় update-এর পর সবাই আবার একবার দেখেন।

## Tutorials (guided tour)

আসল পর্দার উপরে ছোট ছোট guided tour (`src/lib/tutorials.ts`, আঁকে `src/components/GuidedTour.tsx`): বাকি সব অন্ধকার, একটা অংশ দাগ দিয়ে ঘেরা, পাশে ছোট liquid-glass card-এ ব্যাখ্যা — `1/6 · Back · Next`, Skip, Esc বা ফোনের Back = বন্ধ। চারটা tour: **Dashboard**, **Check In / Check Out**, **Apply for leave**, **Timesheet** — প্রত্যেকটা আগে নিজের পাতা খোলে (App.tsx Dashboard-এ ফেরায়, UserPanel.tsx section খোলে)।

- কোথা থেকে: Welcome slides-এর শেষ slide-এ **Show me around** (= Dashboard tour; **Go to Dashboard** = শুধু বন্ধ), আর **Tutorials** তালিকা (`TutorialsSheet.tsx`) — ফোনে নিচের বারের **More**-এ, website-এর menu-তে **Others → Tutorials**।
- Permission: যে পাতা account খুলতে পারে না তার tour তালিকায় নেই (Check In/Out = `can_view_movement_claims`, Leave = Leave-এর যেকোনো access, Timesheet = `can_view_timesheet`, Superadmin সব)। tour-এর যে ধাপের অংশ পর্দায় নেই (access নেই, শুধু ফোনের বোতাম ইত্যাদি) সেটা বাদ যায়।
- শেষ পর্যন্ত (Got it) দেখলে ✓ Done — account-এ রাখা (`users.tutorials_done`, `GET /api/tutorials`, `POST /api/tutorials/done`; শুধু জানা tour id নেয়)। নতুন joiner-এর অস্থায়ী login পায় না।
- Admin Panel → **Active Users → Welcome slides & Tutorials** (শুধু Superadmin, API-ও `requireSuperAdmin`): Tutorials চালু/বন্ধ (`welcome_slides_settings.tutorials_enabled` — বন্ধ থাকলে menu item, শেষ slide-এর বোতাম আর API তিনটাই বন্ধ), আর **Reset tutorials** (সবার ✓ Done মুছে যায়)।

### অপেক্ষায় থাকা আবেদনের বিস্তারিত — যেখানে দেখা যায় সেখানেই (১২ নভেম্বর)

যেখানে কোনো আবেদন কারও approval-এর অপেক্ষায় দেখা যায়, সেখানে শুধু নাম নয় — আবেদনের পুরো বিস্তারিত (কী চাওয়া, কত টাকা / কত দিন, কারণ, সংযুক্ত ফাইল) সারির নিচেই খোলে (`RequestDetailsInline`, `RequestDetails.tsx`): Dashboard-এর Pending Approvals কার্ড, ঘণ্টা (My Approvals bell), Admin Panel → Approvals, Admin Dashboard-এর "Stuck for 3+ days"। Admin Dashboard-এর "Pending Advance Salary" আর "Pending Asset Requisition" টাইল এখন তালিকার popup খোলে — প্রতিটি আবেদনের বিস্তারিতসহ, আর সেখান থেকে Payroll / Asset Management-এ যাওয়ার পথ। History-তে আগের মতো "Details" বোতাম। বিস্তারিত কে দেখতে পারেন তা 04-security.md-এ।

## Superadmin যোগ করা (Platform → Workspaces)

System owner একটা workspace-এর Superadmins-এ **Add a Superadmin**-এ email দেন। Email নতুন হলে নাম আর পাসওয়ার্ড দিয়ে নতুন account তৈরি হয়। Email যদি ঐ workspace-এর কারও account-এর হয় (User বা Admin), সেই account-ই Superadmin হয়ে যায় — পাসওয়ার্ড, ছবি, হাজিরা, ছুটি সব আগের মতো; তাঁকে একবার আবার লগইন করতে হয়। অন্য workspace-এর account হলে বা আগে থেকেই Superadmin হলে বার্তা দেখায়। Remove দিলে account Admin হিসেবে থেকে যায় (`CompanyRoutes.ts`, `PlatformWorkspaces.tsx`)।

## HR Operations → Monthly Report: On Probation card (১৪ নভেম্বর)

Monthly Report-এর উপরের card-গুলোর শেষে **On Probation**: মাসের শেষ দিনে (চলতি মাস হলে আজ) চাকরিতে থাকা কতজন probation-এ আছেন। চাপলে নিচে তালিকা: নাম, ID, Designation, Department, যোগদানের তারিখ, probation শেষের তারিখ (আগে যাঁর শেষ হচ্ছে তিনি আগে)। Status নেওয়া হয় Service Details থেকে, না থাকলে Job Base / Job Status থেকে (`fallbackServiceStatus`, Employees তালিকার একই নিয়ম)। "Only show"-এর filter মানে, PDF-এর সারাংশে আর Excel-এর Summary ও আলাদা sheet-এ আসে। নতুন permission নেই — Monthly Report যাঁরা দেখেন তাঁরাই (HR Operations module, একই `/api/hr-ops/reports/monthly`); এই তথ্য Employees তালিকা আর "Coming up"-এ আগেই তাঁদের দেখা।

## Admin Dashboard: card চাপলে full screen তালিকা (১৪ নভেম্বর)

উপরের card-গুলো (On Leave Today / Tomorrow, Pending Leave Application, Upcoming Birthdays, Pending Attendance Approval, Monthly Claim Amount, Monthly Disburse Amount, Pending Attendance Recon., Status To Be Effective, Pending Advance Salary, Pending Asset Requisition, Pending Document Request) চাপলে ছোট popup-এর বদলে **full screen** liquid-glass sheet খোলে (`src/components/DashboardListSheet.tsx`): কম্পিউটারে table — Employee, Details, তারিখ / টাকা, আর Request কলামে আবেদনের বিস্তারিত (`RequestDetailsInline`, আগের মতোই অধিকার যাচাই); ফোনে প্রতিটা সারি একটা card। ৫টার বেশি সারি থাকলে খোঁজার ঘর। ছুটির তালিকা আগের মতো Department অনুযায়ী ভাগ করা। আগের সব কাজ একই: টিক দিয়ে "Approve selected" (confirmDialog), "Open" দিয়ে সেই পাতায় যাওয়া, ফোনের Back-এ বন্ধ। Monthly Claim Amount / Monthly Disburse Amount আগে সরাসরি Bill Claim / Disbursement পাতায় নিয়ে যেত — এখন এ মাসের claim / disburse হওয়া bill-এর তালিকা দেখায় (কে, ID, Department, category, তারিখ, টাকা), নিচে "Open" দিয়ে আগের পাতায় যাওয়া যায়; এর জন্য `/api/bill-claims?slim=1` আর `/api/conveyance-bills?slim=1` এখন নাম, Employee ID আর Department-ও পাঠায় (একই module ও Department সীমা)। নতুন permission নেই — প্রতিটা card আগের module-এ বাঁধা।

**Correction-এ আগে কী ছিল:** Attendance correction-এর বিস্তারিততে (Dashboard, Approve Application, Details popup সব জায়গায়) এখন "Before → Asked for" টেবিল: সেদিনের check in / check out আগে কী ছিল ("No check-in" হলে ছিল না) আর কী চাওয়া হয়েছে ("No change" মানে ওটা বদলাতে চাননি), সাথে অফিস মেশিনে সেদিনের punch (প্রথম – শেষ, কয়টা)। Approve হওয়ার মুহূর্তে আগের সময়টা `attendance_corrections.prev_check_in_at / prev_check_out_at`-এ রেখে দেওয়া হয় (`prev_recorded = 1`, `finalizeAttendanceCorrection`), তাই approve-এর পরেও আগের মান দেখায়; এই পরিবর্তনের আগে approve হওয়া পুরনো request-এ "Not kept"। HR action (Status To Be Effective)-এ আগের মতোই What / Now / Becomes।

## Remote Attendance: "Their Branch" — কর্মীর Branch অনুযায়ী check-in project (১৪ নভেম্বর)

Users → Features (Module Access) → Remote Attendance → "Allowed projects for check-in"-এ এখন তিনটা অপশন: **Any project**, **Only these projects** (আগের মতো হাতে বাছা তালিকা, From / To সহ) আর **Their Branch**। Their Branch চালু থাকলে কর্মী শুধু সেই Project-এ check in / out ও Correct Attendance দিতে পারেন, যেটা তাঁর Employee record-এর **Branch**-এর সাথে Admin Panel → Branches-এ যুক্ত (`branches.project_id`; Branch id না থাকলে import করা Branch-এর নাম মিলিয়ে)। Branch বদলালে project নিজে থেকেই বদলায়, হাতে কিছু করতে হয় না। Branch-এ কোনো Project যুক্ত না থাকলে, বা Employee record-এ Branch না থাকলে, কোথাও check in হয় না — Module Access-এ হলুদে কারণ লেখা থাকে। Users-এর bulk bar → Check-in projects-এ "Their Branch" দিয়ে অনেকজনকে একসাথে দেওয়া যায়। হাতে বাছা তালিকা মুছে যায় না: Only these projects-এ ফিরলে আগের তালিকাই চলে; Any project বা কোনো project বাছলে Their Branch বন্ধ হয়। কলাম `users.attendance_projects_by_branch`; নিয়ম `checkInProjectsFor` (`AttendanceProjects.ts`) — check-in, check-out, correction আর `/api/auth/me` সব একই জায়গা থেকে পড়ে। Superadmin-এর কোনো সীমা নেই, আগের মতো। নতুন permission নেই — Users module-এর "edit_add" layer লাগে, আগের তালিকার মতোই।

**Correct Attendance-এ কারণ বাধ্যতামূলক (১৪ নভেম্বর):** Timesheet → Correct Attendance-এর "Reason for editing (optional)" এখন "Reason *" — কারণ না লিখলে form জমা হয় না, আর server-ও (`POST /api/attendance/corrections`) ফাঁকা কারণ "Write the reason." বলে ফিরিয়ে দেয়, তাই অন্য কোনো পথেও কারণ ছাড়া অনুরোধ যায় না (Assistant-এর খসড়া কার্ড আগে থেকেই কারণ চাইত)। আবেদনের বিস্তারিততে (Admin Dashboard, Approve Application, Details popup) সময় এখন AM / PM-এ দেখায় (14 Nov 2026, 08:00 PM)।

## Employee Tracking → Schedule: কাকে কখন track করা হবে (১৪ নভেম্বর)

Employee Tracking পাতার উপরে **Schedule** বোতাম (Employee Tracking module-এর নতুন layer "Tracking Schedule", `tracking_schedule` — explicit-only, Superadmin সবসময়) খোলে full screen পাতা (`src/components/TrackingScheduleSheet.tsx`): যাঁদের track করার অধিকার আছে (TrackingScope) তাঁদের তালিকা — নাম, ID, Department, Branch, নিয়ম, আর **এখন** track হচ্ছেন কিনা ("Tracked until today 06:30 PM" / "Off · starts tomorrow 08:30 AM")। খোঁজা, Department ও নিয়ম দিয়ে filter; টিক দিয়ে অনেকজনকে একসাথে একটা নিয়ম (confirmDialog):

**সময় শেষ হলেই notification চলে যায় (অ্যাপ বন্ধ থাকলেও):** Server প্রতিটা ping / state-এর উত্তরে tracking-এর সময় কখন শেষ (`schedule_until`) জানায়। নতুন APK-র service (`DutyTrackingService.java`) সেটা মনে রেখে ঠিক সেই সময়ে থামে — চলন্ত service-এর নিজের timer, আর ফোন ঘুমিয়ে থাকলে Android alarm (`DutyAlarmReceiver`, ACTION_WINDOW_END; ফোন জাগলেই চলে)। থামতে network লাগে না, notification সাথে সাথে যায়; তারপর `/api/tracking/schedule/me` থেকে পরের শুরুর সময় নিয়ে সেখানে আবার চালু হওয়ার alarm বসায় (নিয়ম ইতিমধ্যে বদলে গিয়ে এখনো সময়ের ভেতরে হলে আবার চালু হয়; offline হলে এক ঘণ্টা পর আবার দেখে, শুরুতে server-এর push-ও আনে)। আগে থামত পরের ping-এ (৩–১০ মিনিট পর)। এর জন্য নতুন APK লাগবে।

**Superadmin-ও Schedule-এর আওতায়:** আগে Schedule তালিকায় Superadmin আসতেন না, তাঁর নিয়মও বসত না। এখন Superadmin-এর employee রেকর্ড থাকলে তিনিও তালিকায় (tracking সবসময় চালু হিসেবে), নিয়ম বসানো যায়, আর সময়ের বাইরে তাঁর ফোনের location-ও জমা হয় না; schedule শুরু হলে ফোন জাগানোর push-ও তাঁর কাছে যায় (`TrackingWake.ts`)। Superadmin-এর নিয়ম শুধু একজন Superadmin দেখেন ও বদলান — Department-সীমার Tracking manager-এর তালিকায় তিনি আসেন না, বদলাতে চাইলে skip হয়।

- **Always** — আগের মতো সারাক্ষণ (কোনো নিয়ম না দিলে এটাই)।
- **Fixed hours** — কোন কোন দিন (শনি–শুক্র বাছাই) আর শুরু–শেষ সময়; শেষ সময় শুরুর আগে হলে পরের দিন পর্যন্ত (রাতের shift)।
- **Duty Roster** — সেদিন Duty Roster-এ যে shift (`duty_roster` + `duty_shifts`) শুধু সেই সময়; off day বা shift না থাকলে সেদিন track হয় না। Roster বদলালে নিজে থেকেই মানে।

শুরুর আগে বাড়তি মিনিট ("Start early", default ৩০, অফিসে আসার পথ) আর শেষের পরে ("Stop late", default **০**: শেষ সময়েই tracking বন্ধ, notification চলে যায়); দুটোই পাতার উপর থেকে ০–১৮০ বদলানো যায় (১৬ নভেম্বরের আগে একটাই ঘর ছিল, দুই দিকে ৩০, তাই ৬টার schedule সাড়ে ৬টায় থামত)। সব সময় বাংলাদেশ সময়ে (UTC+6)। টেবিল `tracking_schedules` (user_id, mode, days, start_time, end_time), `tracking_schedule_settings` (buffer_minutes = আগে, after_minutes = পরে); নিয়মের হিসাব `trackingWindowFor` / `trackingWindowsFor` (`TrackingSchedule.ts`)।

**সময়ের বাইরে কী হয়:** ফোনের tracking বন্ধ, **notification চলে যায়**। `POST /api/tracking/ping` আর `/api/tracking/state` উত্তরে `off_schedule: true` আর `next_start` দেয় এবং কোনো location জমা রাখে না (পুরনো APK পাঠালেও না)। অ্যাপ (`src/lib/backgroundTracking.ts`) শুরুতে `GET /api/tracking/schedule/me` দেখে — সময়ের বাইরে হলে চালুই করে না; চলাকালীন সময় শেষ হলে থামে। নতুন APK-র `DutyTrackingService` server-এর উত্তর পেয়ে নিজে থেমে যায় (`pauseDutyTracking` / `KEY_PAUSED_UNTIL`), পরের শুরুতে নিজের alarm আর server-এর "tracking_wake" push (`TrackingWake.ts` — শুধু সময়ের ভেতরে, সপ্তাহান্তের পরেও) দুই পথে আবার চালু হয়। পুরনো APK-তে location জমা হয় না, কিন্তু অ্যাপ বন্ধ থাকলে notification থেকে যেতে পারে আর পরের সময়ে অ্যাপ খুললে তবে চালু হয় — তাই নতুন APK দরকার। Live Follow / "Live all" সময়ের বাইরের কাউকে follow করে না ("This person isn't tracked at this time")। Employee Tracking-এর "Currently Not Tracked"-এ সময়ের বাইরের লোক গোনা হয় না, পাশে "N off schedule (not counted)" লেখা থাকে।

**কার ফোনে পুরনো অ্যাপ (১৬ নভেম্বর):** ১৪ নভেম্বরের আগে বানানো Android অ্যাপ Tracking Schedule চেনে না — সময় শেষে server আর কিছু জমা রাখে না, কিন্তু ফোনের notification থেকে যায় (অ্যাপ না খোলা পর্যন্ত)। ১৪ নভেম্বরের অ্যাপ পরের চেকে (১০ মিনিটের মধ্যে) থামে, ১৫ নভেম্বর থেকে ঠিক শেষ সময়ে। তাই অ্যাপ খুললেই (Android, tracking চালু থাকলে) সেটা নিজের versionCode / version নাম পাঠায় (`POST /api/tracking/app-info`, sign-in আর tracking অধিকার লাগে; `tracking_device_state.app_build / app_version / app_reported_at`)। `GET /api/tracking/status`-এর প্রতিটা সারিতে `app_status`: **old** (১৪ নভেম্বর ০৬:৩৭ UTC-র আগে বানানো, versionCode < 456877, versionCode 1-ও), **update** (১৫ নভেম্বরের exact stop-এর আগের, বা server-এর APK-এর চেয়ে পুরনো), **ok**, অথবা জানা নেই (এখনো পাঠায়নি); আর `old_app` গোনা। Employee Tracking-এর Phone problems-এ "Old app — tracking notice stays after the schedule" আর "App update available"-এ নামগুলো, আর Under Tracking / Not Tracked তালিকায় নামের নিচে লাল / হলুদ চিহ্ন। দেখার অধিকার আগের মতোই (Employee Tracking module + read layer, TrackingScope); নতুন permission নেই।

## Employees ও HR Operations: Office / Project & Branch, আর Export (১৪ নভেম্বর)

Employees পাতার উপরে আর HR Operations-এর শিরোনামের পাশে **Office / Project** বোতাম: full screen পাতায় (`src/components/EmployeeHeadcountSheet.tsx`) বাঁ দিকে Head Office / Project / Not set — প্রতিটায় মোট আর তার ভেতরের প্রতিটা Duty Location / Branch-এ কতজন; কোনোটা চাপলে ডানে সেই কর্মীদের তালিকা (খোঁজা যায়)। Head Office না Project, সেটা আসে Branch-এর ধরন থেকে (Admin Panel → Branches → `branch_type`); Branches-এ নেই এমন import করা Branch-এর বেলায় Division-এর লেখা ("Project" / "Head Office" / "Corporate") দেখে, তাতেও না মিললে "Not set"। Active / Inactive / All আর এক বা একাধিক Department (টিক দিয়ে বাছা, পাশে কতজন) দিয়ে ছাঁকা যায়; বাঁ দিকের তালিকার উপরে project / branch-এর নাম দিয়ে খোঁজা; ডানের কর্মী-তালিকায় কলাম ধরে filter — Employee (নাম / ID), Branch, Designation, Department (প্রতিটায় একাধিক টিক, "Not set" সহ) আর Phone, সাথে "Clear column filters"; **Headcount Excel**-এ দুটো sheet (জায়গা অনুযায়ী সংখ্যা, আর সবার তালিকা)।

**Export employees** (Employees পাতায় "Export", HR Operations-এ "Export employees", Headcount পাতাতেও): সব কর্মীর বিবরণ Excel-এ, ঠিক HR Data Import → Employee Details-এর কলামে (Employee ID … Active, শেষে পড়ার জন্য "Office / Project") — তাই ফাইল ঠিক করে আবার import করা যায়, ফাঁকা ঘর আগের মান রাখে। Login ID, Password আর বেতনের ব্যাংক / MFS হিসাব থাকে না। Employees পাতায় খোঁজা আর Filters যা দেখাচ্ছে (সব পাতা মিলিয়ে) সেটাই যায়।

Permission: Employees module-এ "Office / Project & Branch headcount" (`emp_headcount`) আর "Export employees (Excel)" (`emp_export`, explicit-only); HR Operations-এ একইভাবে `hr_headcount` আর `hr_emp_export` (explicit-only)। Layer না-সেভ-করা পুরনো account headcount পায়, export পায় না। কে কাকে দেখবে আগের মতোই Department / কোম্পানি সীমায় (strict query scope)। API: `GET /api/employees/headcount`, `/api/employees/export`, `/api/hr-ops/headcount`, `/api/hr-ops/employee-export` (`EmployeeHeadcount.ts`)।

## Employees → Directory-র Filters (১৪ নভেম্বর)

Employees পাতার তালিকার উপরে Bill Disbursement-এর মতো filter-এর সারি (`src/components/EmployeeFilterBar.tsx`; ফোনে একটা "Filters" বোতামের পিছনে): খোঁজা, Status (Active / Inactive / All, সংখ্যাসহ), আর Department, **Office / Project** (Head Office / Project / Not set — headcount-এর একই নিয়মে), Duty Location / Branch, Designation, Job Status, Employment Category, Job Base, Division, Gender, Blood Group (প্রতিটার পাশে কতজন, আর "Not set"), Login আছে / নেই, Joining date (থেকে–পর্যন্ত), আর **Missing** (Phone, Email, NID, Date of Birth, Joining Date, Department, Designation, Branch, Device PIN, Blood Group — যাদের সেটা ফাঁকা)। যা চালু তা chip হয়ে দেখায়, প্রতিটার নিজের ×, আর "Clear all"; পাশে কতজন পাওয়া গেছে। ছাঁকা হয় server-এ (`EmployeeFilters.ts`, `GET /api/employees` আর Export দুটোতেই একই নিয়ম), তাই পাতা ভাগ করা তালিকাতেও ঠিক থাকে। নতুন permission নেই: Employees module যাঁর আছে, তিনি যাঁদের আগে থেকেই দেখতে পান শুধু তাঁদের মধ্যেই ছাঁকেন (একই Department / কোম্পানি সীমা); Export আগের মতো `emp_export` layer চায়।

## SIM & Mobile Bill → SIM Inventory: কোন SIM কোথায়, আগে কার কাছে ছিল (১৪ নভেম্বর)

SIM & Mobile Bill-এ নতুন tab **SIM Inventory** (Mobile Bill module-এর layer "SIM Inventory (history)", `sim_inventory`; Mobile Bill-এর layer না-সেভ-করা account নিজে থেকেই পায়): উপরে মোট SIM / কারো কাছে / In stock / Inactive; তালিকায় প্রতিটা SIM — নম্বর, operator, **এখন কার কাছে** (নাম, ID, Department; কেউ না থাকলে "In stock"), duty location, কবে থেকে আর কতদিন, এ পর্যন্ত কতজনের কাছে ছিল, limit, শেষ bill, গড় bill, কত মাস limit-এর বেশি। খোঁজা, operator / কারো কাছে-In stock / Active-Inactive filter, Excel। SIM চাপলে full screen পাতায় তার পুরো ইতিহাস: **কার কাছে, কোথায়, কবে থেকে কবে পর্যন্ত, কতদিন**; **limit-এর প্রতিটা বদল** (কবে, আগে → পরে, কেন — HR বদলেছেন / employee type-এর limit / approve হওয়া request — কে করেছেন); **প্রতি মাসের bill** (bill, limit, কত বেশি, সেই মাসে কার কাছে ছিল, paid কিনা) আর মোট; সব একসাথে Excel-এ (তিনটা sheet)।

ইতিহাস রাখে নতুন টেবিল `mobile_sim_holders` (sim_id, employee_id — না থাকলে In stock, holder_name, duty_location, from_date, to_date — খোলা থাকলে এখনকার): SIM add, edit (কর্মী বা duty location বদলালে) আর import-এ নিজে থেকে লেখা হয় (`recordSimHolder`, `SimInventory.ts`); একই দিনে আবার বদলালে আগেরটা বাদ। আগে থেকে থাকা SIM-গুলোর ইতিহাস একবার (marker `mobile_sim_holders_v1`) SIM-এর activity log ("added" / "assigned") থেকে বানানো হয় — নাম মিলিয়ে কর্মী খোঁজে; সেই পুরনো সারিতে duty location থাকে না (তখন রাখা হতো না), পাতায় সেটা লেখা থাকে। API: `GET /api/mobile-bill/inventory`, `GET /api/mobile-bill/inventory/:id`।

**Spare SIM (কাউকে না দিয়ে stock-এ রাখা):** SIMs → **Give a SIM**-এ "Given to" = "— Nobody (spare SIM) —" রেখে SIM entry করা যায় — SIM Inventory-তে "In stock" হয়। ফর্মে নিচে লেখা থাকে যে পরে এখান থেকে নতুন employee বাছলেই দেওয়া হবে। আগে "Employee type's limit" বাছা থাকলে আর Limits-এ default limit না থাকলে server আটকে দিত ("No limit is set…"); এখন কাউকে না দেওয়া SIM-এর limit আপাতত ০, আর দেওয়ার সময় সেই employee-র type-এর limit বসে (`cleanSim`, MobileBillRoutes.ts)। পরে SIM খুলে employee বাছলে holder-এর ইতিহাস SIM Inventory-তে আগের মতোই লেখা হয়। নতুন অনুমতি নেই — Mobile Bill module।

**SIMs → From Employees (অফিসের SIM Employees থেকে):** SIMs tab-এ "From Employees" বোতাম প্রতিটা Active কর্মীর Employees → **Contact No.** (`all_employees.phone`, অফিসের নম্বর) পড়ে full screen preview দেখায় (`SimsFromEmployeesSheet`, `src/components/SimInventory.tsx`): **Will be added** (তালিকায় নেই — সেই কর্মীর নামে SIM হবে, operator নম্বর দেখে, limit তাঁর employee type-এর / default limit থেকে (Limits), duty location = তাঁর Branch), **Already listed** (সেই কর্মীর নামেই আছে), **Listed for someone else** (অন্য কারো নামে বা কারো নামে না — বদলায় না), **Same number on two people**, **Not a mobile number**, **No limit set** (type বা default limit নেই — Limits-এ বসাতে বলে)। "Add N SIMs" (confirmDialog) চাপলে শুধু নতুনগুলো তৈরি হয়, প্রতিটার activity log আর SIM Inventory-র ইতিহাসে লেখা থাকে; আগে থেকে থাকা কোনো SIM বদলায় না, তাই যতবার ইচ্ছা চালানো যায়। Mobile Bill module লাগে (SIM add / Import-এর মতোই)। API: `POST /api/mobile-bill/sims/from-employees` (`dry_run` default true)।

**Stock-এর SIM ও Department filter:** SIMs tab-এ "Not given to anyone" কার্ডে চাপলে শুধু stock-এর (কাউকে না দেওয়া, চালু) SIM দেখায় — status-এর "Not given to anyone (stock)"-এর সমান; "Active SIMs" কার্ডে চাপলে আবার সব চালু SIM। SIMs আর Monthly Bills দুই tab-এই **Department** filter (লিখে খোঁজা, `SearchSelect`): SIM-এর department = যাঁর কাছে আছে তাঁর department, কাউকে না দেওয়া হলে duty location; "(No department)" দিয়ে department ছাড়া SIM। অন্য filter, খোঁজা আর নিচের summary সারির সাথে একসাথে কাজ করে। শুধু ব্রাউজারে filter — নতুন API বা অনুমতি নেই (Mobile Bill module-এর পাতাই)।

**Stock-এর SIM কাউকে দেওয়া:** SIMs tab-এর প্রতিটা সারির ডানদিকে **Action** কলাম — কাউকে না দেওয়া চালু SIM-এ সবুজ **"Give to employee"**, বাকিগুলোতে **"Edit"**। Stock view-এ (status "Not given to anyone") table-এর উপরে ৩ ধাপের নির্দেশনা: Give to employee → Give to-তে নাম / Employee ID লিখে বাছাই → limit দেখে **Give SIM**। "Give to employee" popup-এর শিরোনাম "Give SIM <নম্বর> to an employee", কাকে দেবেন ঘরটা আলাদা করে দাগানো; কাউকে বাছলে limit তাঁর type-এর limit-এ যায় (type-এর limit থাকলে; বদলানো যায়)। সার্ভারের নিয়ম আগের মতো (`PUT /api/mobile-bill/sims/:id`, Mobile Bill module) — type-এর বা default limit না থাকলে custom limit দিতে বলে।

**AI Assistant-এ SIM-এর হিসাব:** "MIS department-এ কয়টা SIM", "Robi SIM koto gula", "kon SIM kauke deya hoy nai" — Assistant-এর `sim_list` (Mobile Bill module লাগে, প্রশ্নকারীর token দিয়ে `GET /api/mobile-bill/sims`) চালু SIM গুনে বলে: কতজনের কাছে, কয়টা কাউকে দেওয়া হয়নি, operator অনুযায়ী, মোট limit, শেষ বিল, আর প্রতিটা নম্বর কার কাছে (Excel-এ পুরো তালিকা)। Department মেলে নাম, বন্ধনীর ছোট নাম (MIS), আদ্যক্ষর বা একটা শব্দ দিয়ে (HR → "HR & Admin"); কাউকে না দেওয়া SIM তার duty location দিয়ে। Department না বললে department অনুযায়ী গোনা। "amar sim" আগের মতো নিজের SIM।

## Monthly Attendance Report: HR নিজে হাজিরা দেওয়া / ঠিক করা (১৪ নভেম্বর)

Attendance Reports module-এর নতুন layer **"Edit attendance (give In / Out, with remarks)"** (`attendance_edit`, explicit-only — Superadmin বা যাঁকে টিক দেওয়া হয়) থাকলে Monthly grid-এর যেকোনো দিনের ঘর (ভবিষ্যৎ বা যোগদানের আগের দিন বাদে) চাপলে liquid-glass popup (`src/components/AttendanceEditPopup.tsx`): সেদিন এখন কী আছে, In / Out (শেষ সময় In-এর আগে হলে পরের দিন — রাতের shift), সেদিন কোনো হাজিরা না থাকলে Project (type করে খোঁজা), **Reason বাধ্যতামূলক**, আর সেদিনের আগের edit-গুলো (আগে → পরে, কারণ, কে)। Save করলে সময় যায় সেদিনের Remote Attendance সারিতে (`attendance` — approve হওয়া Timesheet correction যেখানে লেখে), তাই Monthly / Daily report, Department Summary, Timesheet, Payroll সবাই একই হাজিরা দেখে; সারিতে "HR edit: <কারণ>" লেখা থাকে, আর প্রতিটা edit আগের ও নতুন সময়সহ `attendance_admin_edits`-এ থাকে। অফিস মেশিনের punch ছোঁয়া হয় না — সব জায়গার মতো দিনের In = দুটোর মধ্যে আগেরটা, Out = পরেরটা। বেতন Processed / Paid হয়ে যাওয়া মাসের দিন বদলানো যায় না (`closedPayMonthFor`)। যাঁর Department সীমা আছে তিনি শুধু সেই কর্মীদের; Employee record ছাড়া login-ও (report-এ যারা আসে) edit করা যায়। API: `GET` / `POST /api/attendance/admin-edit` (`AttendanceAdminEdit.ts`)।

**ZKTeco machine মুছলে punch হারানো বন্ধ:** অফিস মেশিনের punch আমাদের নিজের ডাটাবেসে (`zk_attendance_logs`) জমা থাকে — মেশিন থেকে মুছে গেলে বা মেশিন বদলালেও আমাদের কাছে থাকে, আর অ্যাপ মেশিনের log কখনো মোছে না। একমাত্র ঝুঁকি ছিল Office Attendance থেকে **মেশিনটাই মুছে ফেলা** — তাতে সেই মেশিনের সব punch-ও মুছে যেত (`ON DELETE CASCADE`)। এখন punch থাকা মেশিন মোছা যায় না ("turn it off (Inactive) instead"); বন্ধ করলে punch থেকে যায়।

## রিপোর্টে inactive (চলে যাওয়া) কর্মী default-এ দেখায় না (১৪ নভেম্বর)

যাঁর Employee record inactive (`all_employees.is_active = 0`), তিনি আর রিপোর্ট / summary-তে নিজে থেকে আসেন না:

- **Monthly ও Daily Attendance Report** (`computeMonthlyReport`, `/api/attendance/report/daily`): `status` না দিলে এখন **active** (আগে "all")। পাতার Status filter-এর default "Active"; "Inactive" বা "All Employees" বাছলে তবেই অন্যরা। একই report থেকে নেওয়া Admin Dashboard (Quick View, Attendance summary) আর Assistant-এর হাজিরার উত্তরও তাই। PDF-এ Status সবসময় লেখা থাকে।
- **Leave Balance** (`GET /api/leave-balances` — Leave Manage-এর paged তালিকা আর Admin Dashboard-এর পুরো তালিকা): default active; `?status=inactive` / `all` দিলে অন্যরা।
- **HR Analytics** headcount ও Department অনুযায়ী headcount: inactive কর্মীর login গোনা হয় না।
- **Employee Directory** (Self Service): শুধু চাকরিতে আছেন এমন কর্মী।

আগে থেকেই active-only ছিল: Department Summary, Late list, Custom Report (Attendance Report Builder), HR Operations-এর Quick reports ও Employee Reports (include_inactive না দিলে), Employee Tracking, Management Dashboard, Admin Dashboard-এর জন্মদিন। ইচ্ছা করে বদলানো হয়নি: **Payroll** (চলে যাওয়া কর্মীরও শেষ মাসের বেতন হয়), আর লেনদেনের ইতিহাস (ছুটির আবেদন, Bill Claim, SIM bill) — সেগুলো যা ঘটেছে তার হিসাব। মাসের মাঝে চলে যাওয়া কারো সেই মাসের হাজিরা দেখতে Status-এ "All" বা "Inactive" বাছুন।

### ফিডব্যাক: স্ক্রিনশট paste, আর Done / Pending

**"Give feedback" popup:** স্ক্রিনশট দেওয়া যায় ফাইল বেছে, ছবি টেনে ফেলে, অথবা কপি করা ছবি **Ctrl+V** দিয়ে — popup-এর ভেতরে কোথায় ফোকাস আছে তা লাগে না (লেখা paste করলে আগের মতো লেখাই বসে)। ৩ MB-র বেশি ছবি (retina স্ক্রিনের কপি প্রায়ই বড় হয়) refuse না করে আপনাআপনি ছোট করে JPEG বানানো হয়; তবু না হলে "too big" বার্তা (`FeedbackPopup.tsx`)।

**Admin Panel -> MIS -> User Feedback:** যে ফিডব্যাকে কিছু করার আছে (প্রতিটা ফিডব্যাক, শুধু "How do you like the app?"-র তারা-রেটিং ছাড়া) তার অবস্থা **Pending** → **Done**। Pending-এ দেখায় কতদিন ধরে পড়ে আছে ("Pending · 5 days"; ৭ দিনে হলুদ, ১৪ দিনে লাল), Done-এ দেখায় কতদিনে হলো, কে করল, কখন, আর নোট। উপরে All / Pending (সংখ্যা) / Done (সংখ্যা), "Longest waiting: …" আর Newest / Oldest first। **Mark done** (নোটসহ popup) আর **Reopen** শুধু ওই module-এর `feedback_resolve` layer যাঁর আছে (ডিফল্টে কারও নেই, Superadmin সবসময়) — না থাকলে বোতাম লুকানো আর `PUT /api/feedback/:id/status` 403। সময় ধরা হয় database ঘড়িতে; একই সময়ে দুজন চাপলে একটাই লাগে (এক UPDATE, দ্বিতীয়টা 409)। রেটিং-শুধু উত্তরের অবস্থা `na`, তাকে Done করা যায় না (400) (`FeedbackRoutes.ts`)।

## Approval Chain: খোঁজা, Group by, Sort (১৮ নভেম্বর)

**Queue (Global Chain):** উপরে খোঁজা (নাম, Employee ID, পদবি, Department, request-এর লেখা, কার অপেক্ষায়), request-এর ধরন অনুযায়ী chip (সংখ্যাসহ, এক বা কয়েকটা), **Group by** — Request type / Requested by / Department / Waiting on / How long waiting (আজ, ১–২ দিন, ৩+ দিন) / কোনোটা না — আর **Sort** — সবচেয়ে বেশি অপেক্ষায় থাকা আগে / নতুন আগে / টাকা বেশি আগে / নাম। প্রতিটা group-এর মাথায় কয়টা, কয়টা ৩+ দিন, Bill Claim / Loan-এর মোট টাকা, চাপলে খোলা-বন্ধ। When-এর নিচে কত দিন অপেক্ষায় (সবুজ / হলুদ / লাল)। Requested By-এর নিচে Employee ID · পদবি · Department (`GET /api/approvals` এখন `requested_by_code / _designation / _department` পাঠায়)। প্রতিটা request-এর বিস্তারিত card "Show details" দিলে খোলে (শুরুতে বন্ধ)। **Approve all** (group-এর মাথায়): confirmDialog-এর পর একে একে সাধারণ Approve-এর মতোই পাঠায় (`POST /api/approvals/:id/act`) — শুধু যেগুলো এই অ্যাকাউন্ট সিদ্ধান্ত নিতে পারে আর আর কিছু লাগে না; Bill Claim-এর শেষ Layer (Bill / Approved Amount / voucher), Conveyance Disburser, Vehicle ও Asset-এর শেষ ধাপ বাদ। Group by, Sort আর details খোলা কিনা ওই ব্রাউজারে মনে থাকে।

**Templates:** সব Request type একসাথে (আগে dropdown থেকে একটা) — chip দিয়ে বাছা, খোঁজা (template বা approver-এর নাম), **Group by** — Request type / Approver (কে কোন chain-এ) / Default-Active-Inactive / কোনোটা না, **Sort** — Default আগে / নাম / বেশি employee / বেশি Layer / সম্প্রতি বদলানো, "Hide inactive"। প্রতিটা template-এ পুরো chain (Supervisor → প্রতিটা Layer-এর নাম আর approver), কতজন employee (নিজের pick + default হলে pick ছাড়া সবাই), "Not used by anyone", কবে বদলানো; কোনো type-এর active default না থাকলে সতর্কতা (`GET /api/approval-templates?with=chain`)। **Assign to Employees:** Group by Template / Department / Designation, Sort নাম / Employee ID / Department। নতুন অনুমতি নেই — আগের `approvals` module; template বদলানো শুধু Superadmin।

**Mail Administration → Mailboxes (১৮ নভেম্বর):** একজনের একাধিক mailbox থাকলে নামের নিচে "N mailboxes", আর "Only people with more than one mailbox" টিক দিলে শুধু তাঁরা; একজনের mailbox-গুলো পাশাপাশি থাকে। Computer-এ scroll করলে শিরোনাম, tab আর search আটকে থাকে, table-এর কলামের নাম তার ঠিক নিচে (Mailboxes ও Log)। Employee Tracking → Employees by place-এর report এখন document body-তে খোলে (`createPortal`), তাই পাতার কোনো অংশে কেটে যায় না।

## HR Operations → Service Book: আরও ইতিহাস, More activity, Login & Access (২০ নভেম্বর)

শুধু HR-এর দেখা Service Book-এ (কর্মীর নিজের My Service Book আর Service Book PDF আগের মতোই — PDF হলো দাপ্তরিক service history):

- **Service history-তে আরও ঘটনা** (বেগুনি চিহ্ন, উপরে All / Service / Onboarding / PEPM & Check-in / Login বেছে দেখা): Onboarding শুরু, joiner form জমা, Appointment Letter দেওয়া ও সই করে জমা, Onboarding approve; Login তৈরি, Block / আবার খোলা, Mobile App চালু/বন্ধ, Password reset, Role বদল; PEPM project দেওয়া/সরানো; Check-in-এর জায়গা বদল; Final settlement তৈরি ও পরিশোধ (টাকা শুধু Payroll থাকলে) (`GET /api/hr-ops/p360/:employeeId/activity`, `EmployeeActivityRoutes.ts`)।
- **More activity** ট্যাব: SIM & Mobile Bill, Rides, Asset requisition, Grievance, Tasks & Targets, Exit & Final Settlement — প্রতিটার সারাংশ ও মূল পাতার link; যে module যাঁর নেই তাঁর কাছে সেই box আসে না। Anonymous grievance কখনো নামের সাথে দেখায় না (`GET /api/hr-ops/p360/:employeeId/more`)।
- **Login & Access** ট্যাব: login-এ কে কবে কী বদলাল — আগে → পরে, project/module-এর নাম ধরে যোগ (+) ও বাদ (−)। নতুন layer **HR Operations → Service Book — Login & Access log** (`p360_access`, শুরুতে কারও নেই, Superadmin সবসময়) (`GET /api/hr-ops/p360/:employeeId/access-log`)।

কীভাবে লেখা হয় (`UserAccessLog.ts`): Users-এর কোনো route বদলানো হয়নি। একটা middleware `/api/users/:id/...`-এর প্রতিটা বদলের অনুরোধের আগে login-এর ছবি নেয় (users-এর ঘর, PEPM project, Check-in জায়গা, Module access, permission layer, Mobile App item), উত্তর 2xx হলে আবার নেয়, আর শুধু যা আলাদা তা `user_access_log`-এ লেখে। ব্যর্থ অনুরোধ বা কিছু না বদলালে কিছু লেখা হয় না; password-এর বদলে শুধু "Reset"। নতুন login (`POST /api/users`) = "Login created"। App নিজে যা বদলায় তাও লেখে: Transfer-এর effective date-এ PEPM, Check-in ও team (`applyTransferAccess`), আর HR Action-এ login block (`blockEmployeeLogin`)। এর আগের ইতিহাস আসে পুরনো Users → Activity (`user_access_audit`) থেকে — কী পাঠানো হয়েছিল (আগের মান নয়), "older record" লেখা।

## Vehicle: Start Ride-এর সময়সীমা, আর Reject-এ কারণ বাধ্যতামূলক (২০ নভেম্বর)

- **Start Ride কখন থেকে:** ride-এর শুরুর সময়ের **৩০ মিনিট আগে** থেকে (Vehicle Management → Ride Requests → Ride deadline → "Start Ride from (min before)", শুধু Superadmin বদলান; `vehicle_ride_settings.start_early_minutes`, ০ = ঠিক সময়ে)। তার আগে driver চাপলে বলে "This ride starts at 22-Nov-2026 10:00 — it can be started from 22-Nov-2026 09:30", ride শুরু হয় না। Vehicle Management / Vehicle Maintainer (বা Superadmin) আগেই শুরু করতে পারেন, কিন্তু "Start this ride early?" popup-এ কারণ লিখে; কারণ আর কে শুরু করলেন ride-এ থাকে (`vehicle_requisitions.early_start_reason`)। Pick-up leg-এ সময় ধরা হয় `pickup_at` থেকে (`POST /api/vehicles/requisitions/:id/start`, `VehicleManagementRoutes.ts`)।
- **Reject-এ কারণ:** Vehicle Requisition কোনো Layer-এ (Vehicle Maintainer সহ) কারণ ছাড়া reject হয় না — server-ই ফেরায় ("Write why this ride is rejected — the rider sees it.", `performApprovalAction`, server.ts)। Approve Application, Admin Panel → Approvals আর Dashboard-এর Pending Approvals card-এ Remarks-এ লেখা "a reason is needed to Reject", খালি থাকলে আগেই বার্তা দেখায়। Approve-এ আগের মতোই কিছু লাগে না।

## Vehicle: গাড়ি সময় ধরে বুক (২০ নভেম্বর)

আগে কোনো ride-এ গাড়ি দিলেই (assign) গাড়িটা `on_ride` হয়ে যেত — কালকের ride হলেও আজ থেকেই আর কোথাও দেওয়া যেত না। এখন:

- **গাড়ি ও driver শুধু ride-এর সময়টুকু বুক:** শুরু থেকে শুরু + Est. Duration পর্যন্ত, আর দুই পাশে **Gap between rides** (Ride settings → `ride_gap_minutes`, ডিফল্ট ৩০ মিনিট, Superadmin বদলান)। Pick-up leg-এর সময় `pickup_at` থেকে ১ ঘণ্টা ("when called" হলে এখন থেকে)। রাস্তায় থাকা ride অন্তত এখন পর্যন্ত গাড়ি ধরে রাখে (দেরি হলে পরের বুকিং আটকায়)। সময়ে না মিললে যেকোনো ride-এ দেওয়া যায় — যেমন সকাল ১০–১টা বুক থাকলেও বিকেল ৩টায়।
- **Server যাচাই** (`claimVehicle`, `VehicleManagementRoutes.ts`): assign, approve-and-assign, direct-book, direct-assign, pick-up assign — সব পথে গাড়ি আর driver দুটোরই সময় মেলায়; সংঘাতে বলে কোন ride, কখন ("That vehicle is booked 22-Nov-2026 10:00 – 22-Nov-2026 13:00 (Rahim's ride #46), with a 30 min gap — pick another vehicle.")। একই মুহূর্তে দুজন একই গাড়ি দিলে একজনই পান (১৫ সেকেন্ডের in-process hold + ডাটাবেসের বুকিং)। Maintenance / Retired গাড়ি কোনো সময়েই নয়।
- **`vehicles.status`:** `on_ride` শুধু Start Ride থেকে Complete / Cancel / Release পর্যন্ত (`releaseVehicle` এখন অবস্থা মিলিয়ে নেয়)। গাড়ি আগের ride-এ রাস্তায় থাকলে পরের ride Start হয় না ("This car is still on ride #…")। চালু হওয়ার সময় একবার: শুধু না-শুরু-হওয়া ride-এর জন্য `on_ride` হয়ে থাকা গাড়িগুলো `available` হয়।
- **Pickers:** `GET /api/vehicles/available` এখন সব ব্যবহারযোগ্য গাড়ি দেয়, প্রতিটার বুকিং আর gap সহ; `GET /api/vehicles/driver-picker`-এও প্রত্যেক driver-এর বুকিং। Approve Application, Dashboard-এর Pending Approvals, Book a Ride → Transport (assign, Direct Book, existing request), Vehicle Management → Ride Requests আর Pick-up popup-এ গাড়ি ও driver-এর পাশে "Free at this time" বা "Busy 10:00–13:00 · Rahim"; Busy-টা বাছা যায় না, Free আগে (`src/lib/vehicleSlots.ts`, `driverPicker.ts`)।
- **Day board:** Vehicle Management → Ride Requests-এ দিনের ছক — প্রতিটা গাড়ি এক সারি, সেদিনের বুকিং (Booked / On the road / Done) আর gap, Maintenance গাড়ি দাগানো; আগের/পরের দিন বা তারিখ বেছে দেখা (`GET /api/vehicles/day-board?date=`, Vehicle Management module; `VehicleDayBoard.tsx`)।

## CredenceHR → 360 ERP: কোন email যায় (২১ নভেম্বর)

Sidebar → **360 ERP** চাপলে server 360 ERP-কে যে email পাঠায় (`Erp360SsoRoutes.ts`): login-এর নিজের email, ডাটাবেস থেকে তখনই পড়া (sign-in-এর token-এ থাকা পুরনো email নয়); না থাকলে কর্মীর Employee record-এর অফিসিয়াল email (`all_employees.email`)। বেশিরভাগ কর্মী Employee ID দিয়ে login করেন, তাঁদের login-এ email থাকে না — আগে তাই ফাঁকা email যেত আর 360 ERP বলত "The email field is required."। কোথাও email না থাকলে 360 ERP-কে ডাকা হয় না, বার্তা আসে: HR যেন Employees → Contact-এ অফিসিয়াল email দেন।


## System → Data cleanup: ভুল রেকর্ড মোছা ও ফেরত আনা (২২ নভেম্বর)

শুধু system owner (`/system` দিয়ে login, `users.is_platform_admin = 1`) Admin Panel → Companies → **Data cleanup** ট্যাব দেখেন। পাঁচ ধরন: Leave applications, Bill Claims, Check In/Out (movement `claims`), Remote Attendance, Employee change history। শুধু active company-র রেকর্ড আসে।

1. Filter (Employee, Department, Head Office / Project, তারিখ, Status, ধরন অনুযায়ী আরও) → এক এক করে বাছাই বা **Select all that match** (৫,০০০ পর্যন্ত)। Excel-এ তালিকা নামানো যায়।
2. **Remove** → liquid-glass কার্ডে কারণ লিখে `DELETE n` টাইপ → ৫০টা করে মোছে, বার দেখায়, Stop করা যায়।
3. প্রতিটা রেকর্ড এক transaction-এ, সাথে যা ঝুলে ছিল: approval request ও স্বাক্ষর; Leave-এ Pending/Approved হলে দিন balance-এ ফেরত; Bill Claim-এ লাইন, receipt, history, reference ও Pending Bill-এর লাইন (খালি Bill-ও); Check In/Out-এ Pending Bill-এর লাইন; Remote Attendance-এ (পুরো দিন) সেই দিনের Correct Attendance ও admin edit, বা (Out only) শুধু Out-এর ঘর খালি ও check-out approval।
4. **Lock (মোছা যায় না):** বেতন Processed / Paid মাসের Approved leave ও attendance; Disbursed Bill-এর Bill Claim / Check In/Out; কোনো Bill Claim-এ ব্যবহৃত Check In/Out (আগে সেই Bill Claim মুছতে হবে)। Server আবার যাচাই করে।
5. **Removal log & put back:** প্রতিটা মোছা একটা batch (কে, কখন, কারণ, filter)। ৩০ দিন পর্যন্ত মুছে যাওয়া সারিগুলো (`data_cleanup_trash`) থেকে **Put back** — একই id-তে ফেরত, leave balance আবার কাটে। এর মধ্যে মাসের বেতন হয়ে গেলে, বা একই দিনে নতুন রেকর্ড / নতুন Out থাকলে সেটা ফেরত আসে না (কারণ দেখায়)। Disbursed হয়ে যাওয়া Bill-এ লাইন আর যোগ হয় না।

(`DataCleanupRoutes.ts`, `src/components/DataCleanup.tsx`)

## প্রজেক্ট ও Branch: কোনটা Head Office, কোনটা Project Side (২৩ নভেম্বর)

একটা প্রজেক্ট একটা Branch-এর সাথে যুক্ত (`branches.project_id`); Branch-এর ধরন (`head_office` / `project_site`) ঠিক করে ওই Branch-এর কর্মীরা কোন Weekend / Holiday ক্যালেন্ডার মানবেন। আগে ধরন শুধু Branch ফর্মে বাছা যেত। এখন Admin Panel → Projects → প্রজেক্ট এডিটে (`AdminPanel.tsx`) **Branch** (বাছাই: না যুক্ত / প্রজেক্টের নামে নতুন বা একই নামের Branch / কোনো ফাঁকা Branch) আর **Branch Type** (Head Office / Project Side) বাছা যায়; তালিকার ওপরে All / Head Office / Project Side / No Branch ফিল্টার। সব তালিকায় ধরনের নাম একই ("Project Side")।
- সেভে `PUT /api/projects/:id`-এ ঐচ্ছিক `branch_type` ও `branch_link` (`keep` / `auto` / `none` / Branch id) যায়, শুধু যখন বদলেছে। না পাঠালে সেভ আগের মতোই (`ProjectRoutes.ts`, `planBranchChange`)। আগে সবটা যাচাই, তারপর লেখা; ত্রুটিতে কিছুই বদলায় না।
- নতুন Branch বানাতে ধরন স্পষ্ট বলতে হয় (API-র ডিফল্ট `head_office`, কলামের ডিফল্ট `project_site`, দুটো মেলে না)। অন্য প্রজেক্টে যুক্ত Branch বাছলে ত্রুটি। নতুন যুক্ত Branch-এর নিজের পিন থাকলে আর প্রজেক্টের না থাকলে পিন Branch-এরটা থাকে।
- ধরন বদলালে `GET /api/projects/:id/branch-impact` থেকে কত জন কর্মী ওই Branch-এ আছে এনে `confirmDialog` জিজ্ঞেস করে; তৈরি payroll নিজে নতুন করে হিসাব হয় না।
- নাম ও লোকেশন মেলানো, Branch নাম বদলালে কপি ছড়ানো, Branch ফর্মের লিঙ্ক নিয়ম আগের মতোই। সব নিয়মের তালিকা: `docs/branch-project-rules.md`।

## Branch ও প্রজেক্টের গোছানো: নাম মিলিয়ে যুক্ত, Archive, Merge (২৩ নভেম্বর)

লাইভ ডেটায় ১৫৬ Branch (প্রায় সব HR ডেটা থেকে আসা, ৮১৭ চালু কর্মীর সবাই কোনো না কোনো Branch-এ), ১০৭ প্রজেক্ট, আর যুক্ত মাত্র ৫টা। তাই Branch ও প্রজেক্ট আলাদা তালিকাই থাকে; `BranchTools.ts` তিনটা গোছানোর কাজ দেয় (Admin Panel → Branches / Projects):
- **Link by name:** একই নামের Branch-ছাড়া প্রজেক্ট ও প্রজেক্ট-ছাড়া Branch আগে তালিকায় দেখিয়ে টিক দিয়ে যুক্ত করা। নাম ও পিন বদলায় না। যুক্ত হলে "Their Branch" Check In ও Transfer (PEPM, Remote Attendance) প্রজেক্টটা খুঁজে পায়।
- **Archive:** অচল Branch/প্রজেক্ট মুছে না ফেলে লুকানো (`is_archived`), ফেরানো যায়; Branch archive-এ চালু কর্মী 0 হতে হয়।
- **Merge Branch:** বানান-ভুল বা ডুপ্লিকেট Branch-এর কর্মী (ইতিহাস লিখে) আসল Branch-এ সরানো; পুরনোটা archive হয়।
- **Merge Project** (Projects → প্রতি সারির merge আইকন, `ProjectMergeRoutes.ts`): একই জায়গার দুটো Project (ডুপ্লিকেট / বানান-ভুল) এক করা। পুরোনোটার attendance (check-in ও check-out স্থান), correction, admin edit, PEPM entry (`project_id` ও `for_project_id`), check-in তালিকা, access তালিকা, "pinned" check-in project, Duty Roster guard post, Site Attendance team, Budget lock আসল Project-এ সরে; budget-এর লেখা নাম (`budget_items.project_name`) আসলটার নাম হয়; পুরোনোটা **archive** হয়, মোছা হয় না। কোন সারি কয়টা সরবে আগে preview-তে দেখায়। যেখানে "একজনের এক দিনে এক record" নিয়ম ভাঙত (দুই project-এই সেই দিনের attendance), সেটা পুরোনো project-এই থেকে যায় ও জানানো হয়; যে তালিকায় আসলটা আগেই আছে সেই ডুপ্লিকেট সারি বাদ যায়। দুটোরই Branch link থাকলে আটকায় (আগে Branch merge)। সব এক transaction-এ, প্রতিটা `project_merge_log`-এ।
- **মোছার সুরক্ষা:** প্রজেক্টে PEPM Entry/হাজিরা থাকলে এবং Branch-এ কর্মী থাকলে Delete আটকায়।
নিয়মের পূর্ণ তালিকা ও পরীক্ষার ফর্দ: `docs/branch-project-rules.md`।

**Dashboard ক্যালেন্ডারে নিজের দিনের রঙ, নতুন চেহারা (২৩ নভেম্বর):** আগের মতো ঘর ভরা রঙ আর বিন্দুর বদলে এখন শুধু **তারিখের সংখ্যাটাই** রঙিন ও মোটা (Present সবুজ, Absent লাল, Delay হলুদ-বাদামি, Extreme গাঢ় মেরুন, Leave গোলাপি; Pending Leave-এ সংখ্যার নিচে ড্যাশ দাগ)। আজকের তারিখ আগের মতো গোল ব্যাজে থাকে আর তার নিচে ছোট রঙিন বিন্দু। Weekend / Holiday নিজের রঙে। রঙের অর্থ ক্যালেন্ডারের নিচের তালিকায়; স্ক্রিন রিডারের জন্য প্রতিটা দিনে অদৃশ্য নাম (Present / Delay…) আছে। অন্যদের Leave-এর মুখ আগের মতোই (`HolidayCalendarWidget.tsx`)।

**অচল কর্মী ও সাইন-ইন (২৩ নভেম্বর):** কর্মীর রেকর্ড Inactive (বা Job Status Resigned / Terminated / Inactive / Hold / Regain) হলে তার login সাইন-ইনে "This employee is no longer active…" বার্তা পায়, খোলা সেশনও বন্ধ হয়; আবার চালু করলে সাথে সাথে ফেরে। Users → Block আগের মতো আলাদা (হাতে আটকানো), এটা রেকর্ড থেকে নিজে হিসাব হয়। Superadmin ও Employee রেকর্ডহীন একাউন্ট ছাড়। বিস্তারিত `04-security.md`।


## Employee Division = Branch-এর ধরন (২৩ নভেম্বর)
Division আর হাতে লেখা হয় না; Branch-এর ধরন অনুযায়ী "Head Office" বা "Project Side" বসে (`BranchDivision.ts`)। Branch বাছলে (Edit Employee, Transfer, Merge, Branch-এর ধরন বদল, Employee import, joiner → employee) এটি নিজে ঠিক হয়। আগের সবার জন্য Branches পাতার "Set Division from Branch" (আগে preview, তারপর প্রয়োগ, প্রতি পরিবর্তন ইতিহাসে)। Branch না থাকলে পুরনো Division থাকে।

## Leave: নতুন joiner, Probation ও Confirmation (২৩ নভেম্বর)
Leave Manage-এর নতুন অংশ "Joiner & Probation" (Casual / Sick / Without Pay, ডিফল্টে বন্ধ — `LeaveJoiner.ts`)। প্রতিটি Leave Type-এ দুটি সুইচ: (১) Probation চলাকালে (`probation_mode`): সীমা নেই / pro-rata / দেওয়া হবে না, (২) বছরের মাঝে যোগ দিলে pro-rata (`joiner_prorata`)।
- Pro-rata = Balance Workflow-এর পূর্ণ বছরের দিন × (যোগদানের মাস থেকে ডিসেম্বর, যোগদানের মাস পুরো) ÷ 12, নিকটতম আধা দিনে গোল। বছর = ক্যালেন্ডার বছর।
- Probation = Employee-এর Job Base "Probation"। কর্মী Probation-এ থাকলে "না-দেওয়া" Leave Type-এর আবেদন ফেরত যায় ("isn't available during Probation")।
- নিয়ম খাটে শুধু যখন কারও balance **দেওয়া** হয়: নতুন account-এর প্রথম balance (`ensureDefaultLeaveBalances`) ও বছর-শেষের rollover। আগে থেকে সংরক্ষিত balance, "Apply Now" বা "Set Balance in Bulk" নিয়ম দিয়ে বদলায় না।
- Confirmation: Edit Employee-তে Job Base Probation থেকে অন্য কিছু করে Save করলে (যার Leave Manage-এর `joiner_rules` layer আছে) HR-এর সামনে popup আসে: `GET /api/leave-joiner/confirmation-preview` প্রস্তাব দেয় (Casual = পূর্ণ দিন × confirmation-মাস থেকে বাকি মাস ÷ 12, এ বছর যা নেওয়া হয়েছে তা বাদ; Probation-এ pro-rata পাওয়া Sick-এ 0)। HR সংখ্যা বদলে `POST /api/leave-joiner/confirmation-apply` চাপলে balance-এ যোগ হয় ও কর্মীর history-তে (`leave_casual_balance`) লেখা থাকে।
- Dashboard-এর Leave Summary কার্ড: Casual ও Sick-এর জন্য একটি করে ring (ভেতরে বাকি দিন, পাশে "N taken out of Given"; Given = বাকি + এ বছর নেওয়া), নিচে "N available in all · N taken"। শুধু এ বছরের leave গোনা হয় (Period কার্ডের উপরের লেখায়), Leave Without Pay মোটে ধরা হয় না (tooltip-এ দেখায়)।

## Self Service → My Team: Head / Supervisor নিজের লোকদের দেখেন (২৩ নভেম্বর)
যার অধীনে লোক আছে, তাঁর Dashboard-এ "My Team" কার্ড দেখায় (`MyTeam.tsx`, `MyTeamRoutes.ts`), অন্য কারও দেখায় না। কোনো মডিউল বা আলাদা সুইচ নেই (মালিকের সিদ্ধান্ত, ২৩ নভেম্বর): Head / Supervisor হওয়াই অনুমতি।
- **অধীনে কে** (approval ও Targets-এর একই তিন সূত্র): Department-এর Head (`departments.head_user_id`) হলে ঐ Department-এর সবাই; team Supervisor হলে নিজের team-এর সদস্যরা (যেকোনো Department থেকে), আর "everyone else" team হলে ঐ Department-এর যারা কোনো team-এ নেই; Employees → Supervisor tab-এ যাঁর নাম (`employee_supervisors`) তাঁর কাছে সেই কর্মী। একজন একাধিক সূত্রে এলে একবারই দেখায়। শুধু সক্রিয় কর্মী, চাকরি ছেড়ে যাওয়া (Job Status resigned / terminated / inactive / hold / regain) বাদ; login নেই এমন কর্মীও থাকেন।
- **আজকের অবস্থা**: Employee 360-এর দিন-ভিত্তিক হিসাব (office machine, Check In / Out, Site Attendance, অনুমোদিত Leave, ছুটি, Duty Roster, late policy) থেকে Present / Late (Very late) / On leave / Off today / Not in yet, সাথে In / Out সময় ও জায়গা।
- **কার্ড**: আজ কতজন Present / Late / On leave / Not in yet, কারা late। যেকোনো সংখ্যায় tap করলে সেই filter-সহ পুরো তালিকা।
- **See all**: সূত্র অনুযায়ী ভাগ (Head of …, … — you supervise, Direct report), নাম / ID / designation / department দিয়ে খোঁজা, আজকের অবস্থা দিয়ে filter।
- **একজনকে tap**: আজকের In / Out, এ মাসের এ পর্যন্ত Present / Late / Leave / Absent (এ মাসে কোনো attendance-ই রেকর্ড না থাকলে Absent "—", Dashboard calendar ও Payroll-এর মতো), "Under you as", ফোন ও email, Call / Mail। কিছু বদলানো যায় না।
- **Check In/Out ট্যাব (২৯ নভেম্বর)**: যাঁর অ্যাকাউন্টে Module Access → Attendance-এ "My Team — Check In/Out" সুইচ চালু (শুরুতে বন্ধ; Superadmin সবসময়), My Team পপআপে "Today | Check In/Out" দুটো ট্যাব পান (`MyTeamCheckInOut.tsx`)। Check In/Out ট্যাবে টিমের লোকদের Check In/Out (`claims`) — তারিখের সীমা (ডিফল্ট এ মাস, সর্বোচ্চ ৩ মাস), নাম / ID / purpose / remarks দিয়ে খোঁজা, All / Out now / Completed, মোট সংখ্যা, এখন বাইরে, মোট দূরত্ব, কতজন। তালিকা See all-এর মতো "কীভাবে অধীনে" অনুযায়ী ভাগ; প্রতিটি কার্ডে নাম, ID · designation · department, purpose, In (সময় ও remarks), Out, দূরত্ব, অবস্থা ও **Map** (Check In/Out পাতার একই `ClaimLocationMap`: In ও Out-এর পিন, মাঝে দাগ)। Excel-এ নামানো যায় (তারিখ / খোঁজা / chip অনুযায়ী সব সারি)। শুধু দেখা; API `GET /api/my-team/checkinout`। তালিকা একবারে ৩০টা করে আসে, নিচে গেলে বা "load more" চাপলে আরও; খোঁজা, chip আর উপরের সংখ্যাগুলো সার্ভার থেকে (সব সারির হিসাব), group-এর মাথায় পুরো সংখ্যা। **Map** এখন approval-এর map (`ApprovalLocationMap`): In ও Out-এর পিন, প্রতিটা Project-এর পিন ও circle, কাছের Project থেকে দূরত্ব আর circle-এর ভেতরে না বাইরে (২৯ নভেম্বর)।

## Phone-এর Leave পাতা: "Given for <বছর>" ও নিচে Apply Leave (২৩ নভেম্বর)
Gauge card-এর উপরে পাতলা সারি: এ বছর প্রতিটি ছুটির ধরনে কত দিন দেওয়া = এখন বাকি + এ বছর approve হয়ে নেওয়া + অনুমোদনের অপেক্ষায় থাকা (আবেদন পাঠানোর সময়ই balance থেকে কাটা হয়, reject হলে ফেরত আসে)। তাই HR হাতে balance বদলালেও (Set Balance, joiner pro-rata, Confirmation) সংখ্যা ঐ ব্যক্তির নিজের balance-এর সাথে মেলে। No pay-তে "No limit"। কোনো ধরনে tap করলে Given / Taken / Waiting / Left। Apply Leave বোতাম card থেকে সরে Check In/Out-এর "Add Check In/Out"-এর মতো নিচের bar-এর উপরে ভাসে, শুধু Leave পাতা খোলা থাকলে। Server-এ কিছু বদলায়নি (`LeavePhone.tsx`, `LeaveReviewPage.tsx`)।

## In Time / Out Time popup-এর নতুন চেহারা (২৩ নভেম্বর)
`AttendanceMapConfirm.tsx` (In ও Out দুটোতেই): উপরে "In Time" / "Out Time", প্রজেক্ট ও এখনকার সময়; বড় map-এ পুরো attendance area (অন্য প্রজেক্টের area হালকা দাগে) আর নীল বিন্দুতে নিজের অবস্থান; map-এর উপরে এক লাইনে অবস্থা (area-র ভেতরে / কত দূরে — approval-এ যাবে / area নেই) আর কোণায় location বোতাম (আগের "Use current location" ও coordinate সরানো); Remarks (ঐচ্ছিক) বা area-র বাইরে Reason (বাধ্যতামূলক, না লেখা পর্যন্ত Submit বন্ধ); নিচে Cancel ও Submit পাশাপাশি। Map (OpenStreetMap) ও সব নিয়ম আগের মতোই — দূরত্ব, off-site approval, mock location আটকানো।

## Payroll Late Policy: Extreme Delay = 0 (২৩ নভেম্বর)
Payroll → Salary Setup → Late Policy-তে "Extreme Lates per Deducted Day" এখন 0 নেয়। 0 মানে Extreme Delay-এর আলাদা কোনো কাটা নেই — Extreme দিনগুলো চিহ্নিত থাকে, কিন্তু সাধারণ Delay-এর সাথে একসাথে গোনা হয় (যেকোনো ধরনের N টা late = ১ দিন, N = "Lates per Deducted Day")। 1 বা বেশি হলে আগের মতো আলাদা গোনা। Waive করা দিন গোনায় আসে না। একই নিয়ম server-এ (`PayrollRoutes.ts` `lateDeductionsFor`) ও পাতায় (`src/lib/lateDeduction.ts`): কর্মীর This Month card ও My Attendance-এর সতর্কতা, Run Payroll-এর Step 2 ও late-days তালিকা। নিয়ম Effective Date-এর মাস থেকে চলে; আগের মাস বদলায় না।


## মোবাইল অ্যাপ খোলা: লোগো দিয়ে শুরু (২৩ নভেম্বর)
আগে ক্রম ছিল: সম্পূর্ণ কমলা → অল্প সাদা → লোগো → অ্যানিমেশন। এখন: লোগো (কমলার ওপর) → একই লোগো থেকে অ্যানিমেশন → অ্যাপ। Android-এর খোলার পর্দা (`styles.xml`, `drawable/splash_logo.xml`) ওয়েব পাতার প্রথম ফ্রেমের (`index.html #mpr-boot-spinner`) একই লোগো, একই মাপ (পর্দার প্রস্থের ৩১%, ৯৫–১৪০dp) ও একই জায়গায় আঁকে; `MainActivity` পাতার প্রথম ফ্রেম (`onPageCommitVisible`) আঁকা না হওয়া পর্যন্ত (সর্বোচ্চ ৪ সেকেন্ড) পর্দাটি ধরে রাখে, তাই সাদা WebView আর দেখা যায় না। নেটিভ অংশ বদলেছে, তাই নতুন APK তৈরি করতে হয়।

**লোগোর মাপ ঠিক করা (২৪ নভেম্বর):** Android 12+ splash-এর icon-কে adaptive icon-এর foreground ধরে ১.৫ গুণ বড় করে আঁকে (ফোনে 124dp দেওয়া লোগো ~186dp দেখাচ্ছিল, তাই ওয়েব ফ্রেমের চেয়ে বড় ছিল)। এখন `values*-v31/splash_dimens.xml`-এ মাপ ১/১.৫, ফলে পর্দায় ঠিক ওয়েব ফ্রেমের মাপে আসে; Android 11 ও তার আগে আগের মাপ। ওয়েবের মাপ প্রস্থের সাথে টানা বদলায়, তাই নেটিভে প্রতি 20dp প্রস্থে একটি ধাপ (`values-swNNNdp`)।

## Off-site In: pending অনুরোধ আর In-কে আটকায় না (২৪ নভেম্বর)
বৃত্তের বাইরের In আসল attendance-এ লেখা হয় না, approval-এর অপেক্ষার একটি অনুরোধ (`attendance_corrections`, `offsite_in = 1`) হয়। আগে এটি pending থাকলে বৃত্তের ভেতরের In-ও আটকে যেত। এখন (`OffsiteReconcile.ts`):
- বৃত্তের ভেতরের In (বা অফিসের ZKT পাঞ্চ) pending off-site In থাকলেও আটকায় না; আগের মতো সঙ্গে সঙ্গে গণ্য হয়।
- দিনের In = সবচেয়ে আগেরটি (project-এর `attendance` In বা ZKT-এর প্রথম পাঞ্চ)। Off-site In **approve** হলে দিনের In আর পরে সরে না: আগে থেকে একই বা আগের সময়ের In থাকলে সেটাই থাকে (remark: "In kept at the earlier time already counted"), না থাকলে আগের মতো off-site সময় বসে।
- শুধু In-এর off-site অনুরোধ, যার দিনে আগে থেকেই একই বা আগের সময়ের বৈধ In আছে, নিজে বন্ধ হয় ("[Closed by the system] …", status `rejected`, approval request-ও বন্ধ, কর্মী alert পান): My Attendance কার্ড খুললে, আর প্রতি ১০ মিনিটে ব্যাকগ্রাউন্ড clean-up-এ (ZKT পাঞ্চ ফোন-পাঞ্চের পরে এলেও ধরা পড়ে)। Off-site সময় আগের হলে অনুরোধ খোলা থাকে এবং approver পর্দায় "Note" দেখেন (আগেই In আছে/পরের In আছে, approve করলে কী হবে)।
- কর্মী নিজে "Withdraw" দিয়ে আজকের নিজের pending off-site অনুরোধ ফিরিয়ে নিতে পারেন (`POST /api/attendance/offsite/withdraw`, remark "[Withdrawn by the employee]")।

## Notice: "Send again" সবাইকে (২৫ নভেম্বর)
Notices → Who has read it → "Send again ▾"-এ দুটো পছন্দ: যারা এখনো পড়েনি (আগের মতো — "I have read this" চাওয়া থাকলে Not yet + Opened) অথবা notice যাদের জন্য তাদের সবাইকে, যারা পড়েছে তারাসহ। শুধু push যায়; কারও Read ✓ / opened রেকর্ড বদলায় না, তাই যারা পড়েছে তাদের সামনে notice আবার popup হয় না। পাঠানোর আগে সংখ্যা দেখিয়ে জিজ্ঞেস করে। অনুমতি আগের মতোই (Notices + `notice_read_report`); `POST /api/notices/:id/remind` এখন `{ to: "everyone" }` নেয়, না দিলে আগের মতো। পরের দিনের স্বয়ংক্রিয় reminder বদলায়নি।

## Holiday Calendar: একসাথে কয়েক দিন (২৫ নভেম্বর)
Add Date-এ এখন From আর To (ঐচ্ছিক)। To দিলে From থেকে To পর্যন্ত প্রতিটি দিন বাছা calendar-এ (Head Office / Project Side) একই ধরন ও নামে যোগ হয়; আগে থেকে থাকা দিন যেমন আছে থাকে এবং বার্তায় নাম দেখায়; সর্বোচ্চ ৬২ দিন। To খালি রাখলে এক দিন, আগের মতো; Edit আগের মতো এক দিনের। `POST /api/holidays` ঐচ্ছিক `end_date` নেয়।

## Check In/Out (Admin Panel): Department অনুযায়ী সীমা (২৬ নভেম্বর)

Bill Claim-এর মতো Check In/Out মডিউলেও এখন Users → Module Access-এ "Departments on Check In/Out" আছে (`claim_department_access`, `GET/PUT /api/users/:id/claim-departments`)। কোনো Department না বাছলে আগের মতোই সব Department; বাছলে সেই অ্যাকাউন্ট `GET /api/claims` (পাতা-ভাগ করা ও না-করা দুই রকমেই) আর `DELETE /api/claims/:id`-এ শুধু ওই Department-গুলোর কর্মীদের Check In/Out দেখে ও মোছে — সার্ভারে SQL-এ ছাঁকা। Supervisor যে Department-এ টিম চালান সেটা প্রথমবার আগে থেকে tick করা থাকে। Superadmin কখনো সীমিত নয়। Department-এর নাম বদলালে, অ্যাকাউন্ট মুছলে বা merge করলে এই সারিও সঙ্গে চলে।

## HR Data Import: Check In/Out-এ Location (২৬ নভেম্বর)

Check In/Out ইম্পোর্ট ফাইলে এখন ঐচ্ছিক "Location (Latitude, Longitude)" কলাম আছে (`23.7196951, 90.4238284` ধরনের, ম্যাপ থেকে কপি করা)। এটা Check In-এর `check_in_lat/lng`-এ যায়, আর সারিতে Check Out থাকলে Check Out-এও (আলাদা "Check Out Location" দিলে সেটা)। ভুল ফরম্যাট হলে ওই সারি পরিষ্কার বার্তায় ব্যর্থ হয়, বাকিগুলো চলে। কলাম না থাকলে আগের মতোই, ম্যাপে পিন থাকে না। আগের মতো `import_movement_claims` layer লাগে (`DataImportRoutes.ts`)।

## In / Out Time ম্যাপ: প্রথম মোটা অবস্থান নিজে থেকে ঠিক হয় (২৬ নভেম্বর)

ফোনের প্রথম GPS fix প্রায়ই মোবাইল টাওয়ার / Wi-Fi থেকে আসে, কয়েকশো মিটার ভুল। আগে In / Out Time-এর ম্যাপ সেটাই ধরে রাখত, ফলে এলাকার ভেতরে দাঁড়িয়েও "491 m away — outside the area" দেখাত, যতক্ষণ না কর্মী নিজে লোকেশন বোতাম চাপতেন। এখন ফোনের নিজের নির্ভুলতা (± মিটার) দেখা হয়: ±৩০ মিটারের চেয়ে মোটা হলে ম্যাপ "Finding your exact location… (GPS ±X m)" দেখায়, ১.৫ সেকেন্ড পরপর নতুন GPS পড়ে (অ্যাপে আগের-রাখা fix নয়), সবচেয়ে নির্ভুলটা রাখে, আর ±৩০ মিটারে পৌঁছালে, ৩ বার উন্নতি না হলে বা ১৫ সেকেন্ডে থামে — ততক্ষণ Submit "Locating…"। নীল বিন্দুর চারপাশে নির্ভুলতার বৃত্ত আঁকা থাকে। প্রতিটা ভালো fix-এ Project আর off-site (অনুমোদনে যাবে কি না) আবার হিসাব হয় (`AttendanceCard.tsx` `placeOf`) — আগে প্রথম মোটা fix-ই এটা ঠিক করে দিত, তাই ভেতরে দাঁড়িয়েও কেউ "অনুমোদনে যাবে" পেতেন। শেষেও GPS দুর্বল থাকলে বার্তায় ±X m আর জানালা / বাইরে / Wi-Fi-এর পরামর্শ আসে। পাঠানো হয় শেষ দেখানো অবস্থান; সার্ভারের নিয়ম বদলায়নি (`AttendanceMapConfirm.tsx`, `attendanceFix.ts` `GOOD_ACCURACY_M`)।

## Department team: "Skip the Head of Department" (২৮ নভেম্বর)

Departments → Edit → Teams-এ প্রতিটা team-এ নতুন টিক "Skip the Head of Department" (`department_teams.skip_head`, শুরুতে বন্ধ)। চালু থাকলে ওই team-এর লোকের (team-এর সদস্য, বা "everyone else" team হলে কোনো team-এ নেই এমন লোক) নতুন আবেদনে Head of Department-এর ধাপ থাকে না: Supervisor → Approval Template (`teamSkipsHead`, `resolveHeadApprover` — `server.ts`)। Direct Supervisor থাকলেও team-এর নিয়মই চলে। **১ ডিসেম্বর থেকে:** সুইচ (বা "Its Supervisor skips the Head too") পরে চালু করলে, ওই team-এর যে আবেদন এখন Head-এর ধাপে অপেক্ষায় আছে সেটাও নিজে থেকে পরের ধাপে (Approval Template-এর Layer) চলে যায় — প্রতি ২ মিনিটের মিলিয়ে দেখায় (`reconcileOneApproval`, `server.ts`)। পরের ধাপের approver আর আবেদনকারী Alert পান ("…team is now set to skip the Head of Department")। Template-এর কোনো Layer না থাকলে আবেদন "no approver" হয়ে Superadmin-এর কাছে যায়, অন্য সব ক্ষেত্রের মতো। আগে (৩০ নভেম্বর পর্যন্ত) এমন আবেদন Head-এর কাছেই থেকে যেত। Departments তালিকায় ওই team-এর পাশে "skips Head" দেখায়। বদলাতে আগের মতোই Departments মডিউল + `edit_add` layer লাগে (UI ও API)।

## Dashboard My Attendance: সংশোধিত In দেখায় (২৮ নভেম্বর)

Dashboard-এর My Attendance কার্ড আর "Checked in at …" চিপ (`dayPicture` — `/api/attendance/day-status`, `/api/attendance/today-summary`) আগে GPS অবস্থান ছাড়া কোনো In গুনত না, যাতে অফিস মেশিনের পাঞ্চ থেকে কপি হওয়া সারি দুবার না আসে। ফলে Timesheet থেকে অনুমোদিত Correction বা Admin-এর দেওয়া In (এগুলোতে GPS থাকে না) Timesheet-এ দেখাত, কিন্তু Dashboard "Not checked in" বলত। এখন GPS ছাড়া সারি শুধু তখনই বাদ যায় যখন ঠিক সেই মিনিটে মেশিনের পাঞ্চ আছে (তখন পাঞ্চটাই In); বাকিগুলো In হিসেবে গোনা হয়।

## "Supervisor / Reports to" সব জায়গায় অনুমোদনের পথ মেনে (২৮ নভেম্বর)

Service Book, Employee 360, HR Operations-এর চিঠি/রিপোর্ট (`HROperationsRoutes.ts` `snapshotOf`) আগে Direct Supervisor না থাকলে Departments-এর পুরোনো একক Supervisor ঘর (`departments.supervisor_user_id`) দেখাত — team চালুর পর সেটা আর কিছু পড়ে না, আর সেখানে Head-ই ছিলেন, তাই প্রায় সবার Supervisor হিসেবে Head দেখাত। এখন সব জায়গায় একই নিয়ম, যে পথে আবেদন যায় (`DepartmentTeams.ts` `reportingLineByEmployee`): Direct Supervisor (Employees → Supervisor) → নিজের team-এর Supervisor (নিজে হলে নয়) → Head of Department (team-এ "Skip the Head" চালু থাকলে নয়) → না হলে "Not set"। Employee Directory-র "Reports to" আর Employees তালিকার Department-এর টুলটিপ (`GET /api/employees` `reports_to_name`, সাথে Head-এর নাম) একই নিয়ম মানে।

## Check In/Out ম্যাপে Project-এর এলাকা (২৮ নভেম্বর)

Check In/Out-এর পূর্ণ-পর্দা ম্যাপে (`CheckInOutMap.tsx`) এখন সব Project-এর অবস্থান ধূসর পিনে আর তার attendance এলাকা ড্যাশ-দেওয়া বৃত্তে দেখায় (পিনে মাউস রাখলে / চাপলে নাম; archived Project বাদ)। শুধু দেখার জন্য — Check In/Out আগের মতোই যেকোনো জায়গা থেকে দেওয়া যায়, কোনো নিয়ম বদলায়নি। তালিকা আসে `GET /api/projects/all` থেকে, যেটা In / Out Time-এর ম্যাপও ব্যবহার করে (যেকোনো signed-in account), তাই নতুন কোনো তথ্য উন্মুক্ত হয়নি।

## Notices: প্রতিটা কাজের আলাদা অনুমতি (২৮ নভেম্বর)

Module Access → Notices-এ এখন আলাদা টিক: View notices (`read`), New notice & Duplicate (`notice_create`), Edit (`notice_edit`), Publish / Pause / Take down / Pin (`notice_publish`), Delete (`notice_delete`) — আর আগের Who has read it, Email, Animation। নতুন চারটা explicit-only; টিক না থাকলে বোতাম দেখায় না (`NoticeManager.tsx`, `NoticeComposer.tsx`) আর API আটকায় (`NoticeRoutes.ts`: POST → create, PUT → edit, PUT `/active` → publish, DELETE → delete, ফাইল আপলোড → create বা edit)। Publish ছাড়া নতুন notice Draft হিসেবে সেভ হয় (schedule / take-down / pin ছাড়া), আর Edit-এ সেগুলো আগের মতো থাকে। একবারের মাইগ্রেশনে (`notice_layers_split`, `schemaMigrations.ts`) যাঁদের আগে থেকে Notices ছিল তাঁরা View, New, Edit, Publish পেয়েছেন — শুধু Delete আলাদা টিক (মালিকের সিদ্ধান্ত)। Superadmin সব পারেন।

## GPS: ভুল জায়গা দেখানো ঠেকানো — Remote Attendance আর Check In/Out (২৮ নভেম্বর)

**সমস্যা:** কিছুক্ষণ এক জায়গায় বসে থাকলে ফোনের GPS ঘুমিয়ে যায় (সারাদিনের tracking ১৫ মিনিট পর low-power মোডে নামে, `DutyTrackingService`)। তখন Check In/Out চাপলে প্রথম reading হয় Wi-Fi / টাওয়ারের অনুমান, যা কয়েকশ মিটার থেকে কয়েক কিমি ভুল। app আগে সেটাই নিয়ে "You're inside … area" দেখাত আর Submit চালু রাখত; logout/login করলে tracking আবার চালু হয়ে GPS গরম হত বলে ঠিক জায়গা আসত। Check In/Out-এর map-এ accuracy দেখা বা আবার চেষ্টা করার ব্যবস্থাই ছিল না।

**এখন (Remote Attendance-এর In/Out Time popup আর Check In/Out map দুটোতেই):**
- **GPS জাগানো (Android app):** Set Now / Check In/Out চাপা মাত্র আর পর্দা খোলা থাকা পর্যন্ত app ফোনকে বলে GPS জাগিয়ে রাখতে (`LocationAccess.warmUp`, সর্বোচ্চ ৬০ সেকেন্ডে নিজে থেমে যায়; popup/map বন্ধ হলে `stopWarm`)। পুরনো APK-তে এই ডাক "not implemented" বলে চুপচাপ বাদ যায়, বাকি সব আগের মতো চলে।
- **ভালো fix না পাওয়া পর্যন্ত বারবার পড়া:** প্রতি ১.৫ সেকেন্ডে নতুন reading, সবচেয়ে নিখুঁতটা রাখা। ৩০ মিটারের মধ্যে এলে থামে। Android app-এ ৪০ সেকেন্ড পর্যন্ত চেষ্টা (ঠান্ডা GPS-এর ধরতে সময় লাগে); ব্রাউজারে ১৫ সেকেন্ড, আর ভালো না হলে আগেই থামে (কম্পিউটারে GPS থাকে না)।
- **কত নিখুঁত দেখানো:** map-এ "GPS ±N m" (Check In/Out-এ নীল বৃত্তও); ≤৩০ m ভালো (সবুজ), ৩১–১০০ m মাঝারি (হলুদ), ১০০ m-এর বেশি দুর্বল (লাল) — এটা Wi-Fi/টাওয়ারের অনুমান, tracking-এর "Rough fix" সীমার (১০০ m) সাথে একই। দুর্বল হলে সব লাইনে লেখা আসে "GPS is only ±1500 m — this position may be wrong. জানালার কাছে বা বাইরে যান, Wi-Fi চালু করুন, ⊙ চাপুন", "inside" দেখালেও।
- **Android app-এ দুর্বল fix নেওয়া হয় না:** Submit / "Check In here" বন্ধ থাকে (Remote Attendance-এ বোতামে "Locating…" বা "Weak GPS"), GPS ভালো হওয়া মাত্র নিজে খুলে যায়, আলাদা করে চাপতে হয় না। ব্রাউজার/কম্পিউটারে দুর্বল fix-ও যায় (সেখানে GPS-ই নেই), তবে সতর্কবার্তাসহ।
- **কত নিখুঁত ছিল তা সংরক্ষণ:** প্রতিটা punch-এর সাথে `attendance.check_in_accuracy_m` / `check_out_accuracy_m`, off-site অনুরোধে `attendance_corrections.in_accuracy_m` / `out_accuracy_m`, Check In/Out-এ `claims.check_in_accuracy_m` / `check_out_accuracy_m` (মিটারে, ফোনের নিজের হিসাব)। Approve Application / Pending Approvals-এর বিস্তারিতে "Check in GPS accuracy ±N m" দেখায়, যাতে ভুল-দেখানো জায়গা আর ভালো GPS আলাদা করা যায়। সংরক্ষণ আলাদা ছোট UPDATE-এ হয়, ব্যর্থ হলেও punch আটকায় না।
- **অন্যান্য:** Check In/Out-এর "শেষ জানা জায়গা" (map খোলার সময়ের কেন্দ্র) এখন শুধু ১০০ m-এর মধ্যের fix মনে রাখে; "আগের ৩০ সেকেন্ডের মধ্যের fix চলবে" কমে ৫ সেকেন্ড; Check In/Out-এ fake GPS ধরা পড়লে Remote Attendance-এর মতোই আটকায় (app-এর দিকে)।

## Monthly Attendance Report: Department অনুযায়ী ভাগ (২৯ নভেম্বর)

তিনটা ট্যাবেই টেবিল আর PDF / Excel Department-এর শিরোনাম-সারি দিয়ে ভাগ ("No department" সবার শেষে):

- **Date Wise** (`AttendanceDateWise.tsx`, `GET /api/attendance/report/date-wise` — `PayrollRoutes.ts`): Present / Absent / Leave এক টেবিলে — ID, নাম, Designation, In, Out, কাজের ঘণ্টা, Delay (মিনিট), Status, Source / Project, Remarks; উপরে মোট-সংখ্যার ঘর। একটা তারিখ বা ৩১ দিন পর্যন্ত সময়সীমা; সাজানো "Date › Department" বা "Department › Date"। সারিগুলো Report Builder-এর একই দৈনিক সারি (`attendanceCustomRows`, এখন উপরের ফিল্টারও মানে) — তাই সংখ্যা মেলে। অনুমতি আগের মতোই: `attendance_reports` মডিউল আর অ্যাকাউন্টের Department সীমা। PDF (landscape), Excel ও Email।
- **Month Wise**: সার্ভার এখন পাতা কাটার আগেই Department ধরে সাজায় (আগে নাম ধরে, ফলে একটা Department কয়েক পাতায় ছড়াত), প্রতিজনের `employee_code` / `designation` আর মোট `dept_counts` দেয়। টেবিলে Department শিরোনাম + "total" সারি (Department পাতা ছাড়িয়ে গেলে "this page (x of N)"), PDF-এ একই, নতুন Excel।
- **Custom Report** (`AttendanceReportBuilder.tsx`): বিস্তারিত ফলাফলে "Department অনুযায়ী ভাগ করে" (শুরুতে চালু) — টেবিল, PDF ও Excel-এ।

## Bill Claim: অনুমোদনের সময় প্রতিটা bill-এর Note (২৯ নভেম্বর)

অনুমোদনের ছোট bill-টেবিলে (`ClaimBillLines.tsx` compact — Approve Applications, Dashboard-এর Pending Approvals, Admin-এর Bill Claim review) আগে প্রতিটা bill-এর Note-এর কলাম ছিল না, শুধু Category-র ওপর মাউস রাখলে দেখা যেত (ফোনে একেবারেই না)। এখন সব জায়গায় "Note" কলাম; ফোনের মতো সরু পর্দায় কলামের বদলে Category-র নিচে ছোট লাইনে। পুরো claim-এর "Description" আগের মতোই তথ্যের ঘরে দেখায়। অনুমতি বদলায়নি।

## Approval-এর Details-এ জায়গা: অ্যাপের ভেতরে map, project circle ও দূরত্ব (২৯ নভেম্বর)
যেকোনো approval-এর Details-এ (Attendance corrections waiting for review, Approve Applications, Pending Approvals, approvals bell, Admin Panel → Approvals) "Check in" / "Check out" / অন্য জায়গার বোতাম এখন Google Maps খোলে না, অ্যাপের ভেতরেই map খোলে (`ApprovalLocationMap.tsx`, `RequestDetails.tsx`)। Map-এ অনুরোধের পিন, প্রতিটা Project-এর পিন ও dashed circle (`GET /api/projects/all`, archived বাদ)। অনুরোধে যে Project-এর নাম আছে সেটা কমলা রঙে আলাদা। নিচে "Nearest projects": অনুরোধে থাকা Project আর কাছের কয়েকটা, প্রতিটার কেন্দ্র থেকে দূরত্ব, circle কত মিটার, আর পিন circle-এর ভেতরে ("Inside circle") নাকি কত মিটার বাইরে। একাধিক জায়গা থাকলে উপরের বোতামে বদলানো যায়। চাইলে নিচের "Google Maps" link দিয়ে বাইরেও খোলা যায়। শুধু দেখা, নতুন কোনো API নেই।

## Notice পড়া: ছবি / টেবিলওয়ালা notice PC-তে চওড়া, ছবিতে ক্লিক করলে zoom (২৯ নভেম্বর)
PC-তে সব notice-এর পড়ার পাতা আগের চেয়ে চওড়া (`NoticeDetail.tsx`: 2xl); লেখায় ছবি বা টেবিল থাকলে বড় পর্দায় আরও চওড়া (4xl)। লেখার যেকোনো ছবিতে ক্লিক / tap করলে পুরো পর্দায় খোলে (`NoticeImageZoom`, `NoticeParts.tsx`): প্রথমে পর্দায় পুরোটা, তারপর + / − (১০০%–৪০০%) বা ছবিতে ক্লিক করে বড়, সরিয়ে দেখা যায়; ফোনে pinch-zoom। Back বা ✕ দিয়ে বন্ধ। নতুন অনুমতি বা API নেই।
- **Attachment অ্যাপেই দেখা (২৯ নভেম্বর)**: Notice-এর PDF ও ছবির attachment tap করলে আর download হয় না, অ্যাপের ভেতরেই খোলে (`AttachmentCards` → `AttachmentViewer`, pdf.js — phone app-এও চলে); সেখান থেকে চাইলে Download / Share। Word, Excel-এর মতো যা অ্যাপে দেখানো যায় না, সেগুলো আগের মতো download হয়।

## ফাইল খোলা: সব জায়গায় অ্যাপের নিজের viewer (২৯ নভেম্বর)
কয়েকটা জায়গায় ফাইল খোলা হতো নতুন tab-এ (`window.open` একটা blob) — phone app-এ তাতে কিছু খুলত না, শুধু download-এর পথ থাকত। এখন সেগুলো `openAttachment()` (`src/lib/openAttachment.tsx`) দিয়ে অ্যাপের নিজের `AttachmentViewer`-এ খোলে: ছবি ও PDF সেখানেই দেখা যায় (pdf.js), সেখান থেকে Download / Share; Word, Excel-এর মতো ফাইলে Download। বদলানো জায়গা: Chat-এর ফাইল, Document Vault, HR 360-এর record ও document, HR tools, Onboarding ফর্ম ও checklist-এর attachment, Site Attendance-এর sheet photo। প্রতিটা ফাইল আগের মতোই সেই API থেকে আসে, অনুমতি একই — নতুন API নেই।

## Leave → Under Review: কার কাছে আছে সবসময় দেখায় (২৯ নভেম্বর)
নিজের Leave তালিকায় (`GET /api/leave-applications/mine`, `LeaveReviewPage.tsx`, `LeavePhone.tsx`) "Under Review"-এ কোনো কোনো ধাপে approver ফাঁকা দেখাত। তিনটা কারণ, তিনটাই ঠিক করা:
- **Reliever-এর ধাপ** (approval request তখনো তৈরি হয়নি): এখন "<নাম> (Reliever)" দেখায়, Leave admin তালিকার মতো।
- **HR-এর হয়ে দেওয়া বা import করা leave**: approval request খোঁজা হতো `requested_by` = নিজে দিয়ে, তাই অন্য কেউ দিলে পাওয়া যেত না। এখন leave-এর id দিয়ে খোঁজে — approver, Layer ও "No approver set" ঠিক আসে।
- **Layer-এ কেউ সক্রিয় নেই**: ফাঁকার বদলে "No active approver on this layer — tell HR" (`stuck`)।

## Bill Claim নম্বর BC-… (৬ ডিসেম্বর)

কর্মীর প্রতিটা Bill Claim-এর এখন সব জায়গায় একই নম্বর — **BC-<id>** (যেমন BC-1042; `src/lib/claimNo.ts`)। CB-… আগের মতো Disbursement-এর Bill-এর নম্বর, আলাদা জিনিস। আগে Admin Panel → Bill Claim-এর Reference-এ User Claim-এর সারিতে নম্বর নয়, শুধু খরচের ধরন দেখাত।

- **Bill Claim (Admin):** Reference-এ উপরে BC-…, নিচে খরচের ধরন; claim-এর popup-এর শিরোনামেও। Search-এ "BC-1042", "bc1042", "#1042" বা "1042" (`GET /api/conveyance-bills/combined/list?q=`)।
- **Bill Disbursement:** প্রতিটা Bill-এর CB-…-এর নিচে ভেতরের claim-গুলোর BC-… chip (`GET /api/conveyance-bills?limit=` এর সারিতে নতুন `claim_ids`, `conveyance_bill_items.bill_claim_id` থেকে); Search-এ "BC-1042" দিলে যে Bill-এ সেই claim আছে সেটা আসে। Disburse-এর অপেক্ষায় থাকা claim-এর তালিকায় "#1042"-এর বদলে BC-1042।
- **কর্মীর My Claims:** তালিকায় ও claim খুললে BC-… — Admin-এর সাথে একই নম্বরে কথা বলা যায়।
- **Claim Report:** Claim No. এখন BC-… (আগে 001042), Excel / PDF-এও।

নতুন অনুমতি লাগেনি — যাঁরা আগে থেকে এই পাতা / route দেখতেন শুধু তাঁরাই দেখেন; শুধু নম্বর দেখানো আর খোঁজা।
