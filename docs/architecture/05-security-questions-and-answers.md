# নিরাপত্তা নিয়ে প্রশ্ন করলে কী উত্তর দেবেন (প্রশ্ন-উত্তর)

> ক্লায়েন্ট, অডিটর বা ম্যানেজমেন্ট যেসব প্রশ্ন সাধারণত করে, তার উত্তর। প্রতিটি উত্তরের পাশে অবস্থা:
> ✅ **আছে** (কোড/টেস্টে প্রমাণসহ) · ⚠️ **আংশিক** · ❌ **নেই** · 🏢 **প্রতিষ্ঠান/হোস্টিংয়ের ব্যাপার** (সফটওয়্যারের কোডে নয়, আপনাদের সার্ভার/নীতিতে ঠিক করতে হবে)।
> প্রমাণের জায়গা: `04-security.md` এবং `docs/test-logs/`। **যা নেই তা "আছে" বলবেন না।** অডিটে সেটাই সবচেয়ে বড় ঝুঁকি।

---

## ক. পরিচয় যাচাই ও লগইন

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| কর্মীরা কী দিয়ে লগইন করে? দুজনের একই ID হতে পারে? | নিজের Employee ID (যেমন `CPL-0201`), বা ইমেইল। একই Login ID দুজনের হতে পারে না: ডাটাবেসে UNIQUE, আর নতুন বা বদলানো Employee ID অন্য কারও ID/username/email-এর সাথে মিললে সার্ভার রাজি হয় না। | ✅ |
| পাসওয়ার্ড কীভাবে রাখা হয়? | bcrypt hash (cost 10)। সরল পাসওয়ার্ড কোথাও রাখা হয় না, লগেও না। | ✅ |
| কেউ পাসওয়ার্ড অনুমান করলে? | ৫ বার ভুলে অ্যাকাউন্ট ১৫ মিনিট লক, এক IP থেকে ৩০ বার ভুলে অপেক্ষা। আগে সফল login হওয়া (চেনা) ডিভাইস এই লকে আটকায় না, তার নিজের সীমা ১৫ মিনিটে ১০ বার। সব চেষ্টা `login_attempts`-এ। আমাদের টেস্টে ২৫ বার ভুলের পর আটকেছে। | ✅ |
| পাসওয়ার্ডের নীতি কী? | কোম্পানির সিদ্ধান্তে যেকোনো পাসওয়ার্ড চলে (ব্যবহারকারীর সুবিধার জন্য)। এর বদলে: ২৫ বার ভুল হলে লগইন আটকে যায়, এক অ্যাকাউন্ট এক ফোনে, পাসওয়ার্ড বদলালে অন্য সব সেশন বন্ধ, পাসওয়ার্ড bcrypt hash-এ রাখা, চাইলে fingerprint/passkey। | ⚠️ (জেনেশুনে নেওয়া ঝুঁকি) |
| Two-factor (2FA/MFA) আছে? | সাধারণ লগইনে TOTP/SMS 2FA **নেই**। বিকল্প: Passkey/Fingerprint লগইন (ফোনে hardware-সুরক্ষিত), মোবাইলে "একটি ফোন" নিয়ম, ই-স্বাক্ষরে ইমেইল OTP। | ⚠️ |
| পাসওয়ার্ড ভুলে গেলে? | ইমেইলে ৬ অঙ্কের কোড (১৫ মিনিট, ৫ চেষ্টা) অথবা HR অস্থায়ী পাসওয়ার্ড দেয়। দুটোতেই পুরোনো সব সেশন বন্ধ। কে অ্যাকাউন্ট আছে তা বোঝা যায় না। | ✅ |
| লগইন কতক্ষণ থাকে? | ওয়েবে ১২ ঘণ্টা বা ৬০ মিনিট নিষ্ক্রিয় হলে শেষ; অ্যাপে ৭ দিন বা ৩ দিন না খুললে। Superadmin বদলাতে পারে। | ✅ |
| চাকরি ছাড়লে বা সন্দেহ হলে লগইন বন্ধ হয়? | হ্যাঁ। ব্লক, পদত্যাগ/বরখাস্ত কার্যকর, বা Superadmin-এর "sign out" হলে সব সেশন সঙ্গে সঙ্গে বন্ধ (প্রতি রিকোয়েস্টে যাচাই)। | ✅ |
| পাসওয়ার্ড বদলালে চুরি যাওয়া সেশনের কী হয়? | বাকি সব সেশন বন্ধ হয় (যে সেশন থেকে বদলানো সেটা থাকে)। | ✅ |
| Single Sign-On আছে? | 360 ERP-এর সাথে SSO হস্তান্তর আছে (সার্ভার-টু-সার্ভার, গোপন চাবি ব্রাউজারে যায় না)। অন্য Identity Provider (Azure AD, Google) **নেই**। | ⚠️ |

## খ. অনুমতি ও গোপনীয়তা

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| কর্মী কি অন্যের SIM/ID card request দেখতে বা নিজে issue করতে পারে? | না। কর্মী শুধু নিজের request দেখেন ও বাতিল করেন (সুইচ ডিফল্টে বন্ধ); issue বা turn down শুধু HR Operations-এর আলাদা `requisitions` layer দিয়ে, যা ডিফল্টে কারও নেই। নতুন joiner-এর request-এর route শুধু onboarding login খুলতে পারে, আর approve না হওয়া পর্যন্ত কিছু issue হয় না। | ✅ |
| Exit পাতা থেকে কে কর্মীর SIM ফেরত নিতে পারেন? | যাঁর Exit / Offboarding-এ `exit_dues` আর `exit_sim_return` দুটো টিকই আছে (Superadmin সবসময়)। শুধু ওই Exit-এর কর্মীর নিজের SIM; অন্যের SIM server ফিরিয়ে দেয়। | ✅ |
| Exit পাতা থেকে কে কর্মীর Asset ফেরত নিতে পারেন? | যাঁর Exit / Offboarding-এ `exit_dues` আর `exit_asset_return` দুটো টিকই আছে (Superadmin সবসময়)। শুধু ওই Exit-এর কর্মীর নামে থাকা জিনিস। | ✅ |
| Exit পাতায় কর্মীর Job Base কে দেখেন? | যাঁর Exit / Offboarding-এ `exit_job_base` টিক আছে (Superadmin সবসময়)। টিক না থাকলে server Job Base পাঠায়ই না। | ✅ |
| কার profile photo নেই, কে দেখেন ও মনে করান? | Employees-এ `emp_photos` টিক থাকলে তালিকা, `emp_photo_remind` থাকলে Remind (Superadmin সবসময়)। শুধু যাঁদের তিনি এমনিতেই দেখতে পান, আর একজনকে দিনে একবার। | ✅ |
| কার কাছে খালি toner / cartridge বাকি, কে দেখেন? | কর্মী শুধু নিজেরটা। সবারটা শুধু যাঁর Module Access-এ "My Asset: Empties due" চালু (শুরুতে বন্ধ) আর Superadmin; তালিকা বদলানোর switch আলাদা। |
| Chat-এর Calendar কে দেখেন, কে বদলান? | Module Access-এ আলাদা দুটো switch, শুরুতে বন্ধ। Share না করা মাস শুধু যারা meeting বসান তারা দেখেন; বাতিল meeting কারণসহ থেকে যায় | `MeetingCalendar.ts` |
| Site থেকে পাঠানো ছবি কে দেখেন? | শুধু photo team (Module Access-এর switch, শুরুতে বন্ধ) আর Superadmin; যিনি পাঠান তিনি শুধু নিজেরগুলো। ছবির link sign-in আর অনুমতি ছাড়া খোলে না | `SitePhotoRoutes.ts` |
| Schedule-এ অন্যের সই বসানো যায়? | না। Approve শুধু যাঁর কাছে পাঠানো, Acknowledge শুধু department-এর প্রধান; কাগজের সই আলাদা করে "Signed on paper" লেখা থাকে, নাম বসে না | `MeetingCalendar.ts` |
| HR Operations-এর Quick reports (probation, joiner, transfer, resignation, ধর্ম) আর Admin Dashboard-এর "HR reports" কার্ড কে দেখতে পারেন? | শুধু যাঁর HR Operations module আর তার `quick_reports` layer আছে (Superadmin সবসময়)। Layer-টা শুধু দেখার, তাই HR Operations-এ কোনো layer টিক না থাকলে default-এ পান; layer টিক করা থাকলে এটাও টিক থাকতে হয়। না থাকলে কার্ড, tab, menu লুকানো আর `/api/hr-ops/quick/*` 403 দেয়। এই রিপোর্টে কোনো টাকার অঙ্ক নেই। টেস্ট: `docs/test-logs/2026-11-12/scripts/quick-api.mjs`, `quick-ui.mjs`। | ✅ |
| Quick reports-এর Overtime (OT) রিপোর্ট কে দেখেন? | যাঁর HR Operations-এর `quick_reports` আর `quick_ot` দুটোই আছে (Superadmin সবসময়)। যাঁদের আগে Quick reports ছিল তাঁরা একবার `quick_ot` পেয়েছেন; Module Access থেকে খুলে নেওয়া যায়। না থাকলে কার্ড/chip লুকানো, `/api/hr-ops/quick/overtime` 403, summary-তে OT নেই। শুধু ঘণ্টা, টাকা নয়। | ✅ |
| অপেক্ষায় থাকা আবেদনের বিস্তারিত (Admin Dashboard-এর টাইল, Pending Approvals, bell, Stuck) কে দেখেন? | যিনি চেয়েছেন, chain-এর approver, Approvals module-এর Admin, আর ঐ আবেদনের নিজের module যাঁর আছে (যেমন Advance → Payroll, Asset → Asset Management); বাকিরা 403 — UI-তে নাম দেখলেও বিস্তারিত আসে না। HR Action / Exit-এ আগের কড়া নিয়ম। | ✅ |
| কেউ AI Assistant-কে বারবার প্রশ্ন করে Gemini-র বিল বাড়াতে বা সার্ভার ব্যস্ত রাখতে পারে? | না। প্রতি account মিনিটে ২০ ও ঘণ্টায় ২০০ প্রশ্ন, কণ্ঠে মিনিটে ১০, পড়ে শোনানো মিনিটে ৩০ টুকরো, আর সবাই মিলে মিনিটে ১২০ — তারপর 429 "একটু ধীরে… পর আবার চেষ্টা করুন" (`Retry-After`)। Superadmin-ও এই সীমায়। সংখ্যা `.env`-এ বদলানো যায়। টেস্ট (১২ নভেম্বর): একজনের ২৫টা দ্রুত প্রশ্নে ২০টা 200, তারপর 429; ঘণ্টা-সীমা ও দুজন মিলে global সীমাও পরীক্ষিত। | ✅ |
| কাউকে Superadmin কে বানাতে পারেন? যিনি আগে থেকেই User/Admin, তাঁকে? | শুধু system owner, Platform → Workspaces → Superadmins থেকে। ঐ workspace-এর কারও email দিলে তাঁর পুরনো account-ই Superadmin হয় (পাসওয়ার্ড একই, সব sign-in শেষ — আবার লগইন করতে হয়); অন্য workspace-এর account দেওয়া যায় না; সাধারণ Superadmin বা Admin কাউকে Superadmin করতে পারেন না (403)। টেস্ট (১৪ নভেম্বর): পুরনো account → Superadmin, পুরনো token 401; আবার → "already"; অন্য workspace → আটকায়; system owner নন → 403। | ✅ |
| কে কী দেখবে তা কীভাবে নিয়ন্ত্রণ হয়? | তিন ভূমিকা (Superadmin/Admin/কর্মী) + ৪০ মডিউল + মডিউলের ভেতরে layer + বিভাগ-সীমা + কোম্পানি-সীমা। সব সার্ভারে প্রয়োগ হয় (UI লুকানো ছাড়াও API বন্ধ)। | ✅ |
| বেতনের তথ্য কে দেখে? | শুধু Payroll মডিউলের Admin। কর্মী শুধু নিজের payslip। টেস্টে কর্মী অন্যের payroll খুলতে পারেনি। | ✅ |
| লোনের টাকা কে দেয়, কীভাবে প্রমাণ থাকে? | অনুমোদনের পর লোন "Waiting for payment" থাকে, বেতন থেকে কাটা হয় না। শুধু Accounts Pay layer-ধারী (বা Superadmin) টাকা দিয়ে "Mark as paid" দেন — তারিখ, মাধ্যম, reference সহ; বেতনের বাইরে ফেরতও তাঁরাই গোনেন। প্রতিটা ধাপ (কে, কবে, কত, কীভাবে) `loan_events`-এ, কর্মী নিজের History দেখেন। `LoanPlan.ts`, টেস্ট `docs/test-logs/2026-11-09/scripts/loan-payout-plan.mjs` (৪০/৪০)। | ✅ |
| একজন একাই বেতন বানিয়ে পরিশোধ করতে পারে? | না। HR বানায় → Audit অনুমোদন → Accounts পরিশোধ। যে বেতন চালিয়েছে/বদলেছে বা submit করেছে সে অনুমোদন দিতে পারে না; যে চালিয়েছে, submit বা অনুমোদন করেছে সে পরিশোধ করতে পারে না। Audit/Accounts "View only" layer পায় (দেখে, বদলাতে পারে না)। Audit Manager টেস্ট ৪৯/৪৯ পাস (`test-logs/2026-10-25/06-audit-manager-retest.log`)। ব্যতিক্রম: Superadmin। | ⚠️ |
| পদাধিকার বাড়িয়ে নেওয়া যায়? | কর্মী নিজের role বাড়াতে পারে না; Admin নিজেকে বেশি মডিউল দিতে পারে না; API দিয়ে নতুন Superadmin বানানো যায় না (সবই টেস্টে যাচাই)। | ✅ |
| App খোলার সময়ের এক-request batch (`POST /api/boot-batch`) দিয়ে কি অন্যের তথ্য বা অনুমতির বাইরের কিছু পাওয়া যায়? | না। শুধু নির্দিষ্ট তালিকার read-only GET (সর্বোচ্চ ২৫টা) নেয়, আর প্রতিটা server নিজের কাছে caller-এর নিজের token দিয়ে চায় — প্রতিটা নিজের route-এর অনুমতি-যাচাই আগের মতোই পার হয়। বদলানোর (POST/PUT/DELETE) কোনো request চাওয়া যায় না। | ✅ |
| একাধিক কোম্পানির ডাটা আলাদা থাকে? | হ্যাঁ, কোডে প্রতিটি SQL-এ কোম্পানির ফিল্টার বসে। (ডাটাবেস-স্তরে আলাদা স্কিমা নেই, একই ডাটাবেসে।) | ⚠️ |
| ব্যক্তিগত তথ্য (NID, ঠিকানা) কে দেখে? | Employees মডিউলের Admin সব কর্মীর NID দেখেন — নীতি ঠিক করা দরকার। ফোন নম্বর: Employee Directory, Chat-এর contact info আর AI Assistant-এর "সহকর্মী খোঁজা" শুধু অফিসের Contact No. (`all_employees.phone`) দেখায়; ব্যক্তিগত মোবাইল (`all_employees.mobile`, Personal Contact) API থেকেই পাঠানো হয় না, থাকে শুধু Admin Panel -> Employees-এ (`EmployeeDirectoryRoutes.ts`, `ChatRoutes.ts`, `AiAssistantRoutes.ts`)। | ⚠️ |
| Employee Tracking-এ কে কার লোকেশন দেখে? | Module Access-এ প্রতিটা অ্যাকাউন্টের জন্য বিভাগ আর একক কর্মী বাছা যায়; বাছা থাকলে সার্ভার শুধু তাঁদের লোকেশন, ইতিহাস, Stay Report ও Live Follow দেয়, অন্য কারও id দিলে 403। কিছু বাছা না থাকলে মডিউলের সবাইকে দেখে (আগের মতো); Superadmin সবসময় সবাই। | ✅ |
| একই ফোনে অন্য account-এ ঢুকলে আগের জনের ছবি বা তথ্য দেখায়? | না। নিজের profile ছবির URL আর browser-এ cache হয় না, আর account বদলালেই আগের ছবি মুছে যায়। | ✅ |
| কেউ কি নিজের profile ছবি যা খুশি বদলে দিতে পারে? | না। নতুন ছবি Superadmin-এর অনুমোদনের অপেক্ষায় থাকে, ততক্ষণ পুরনো ছবি দেখায়; Superadmin পুরনো-নতুন পাশাপাশি দেখে Approve বা কারণসহ Reject করেন। অনুমোদনের API শুধু Superadmin-এর (টেস্টে অন্য admin 403)। | ✅ |
| Payroll-এ MD অ্যাপ ব্যবহার না করলে তাঁর অনুমোদনের প্রমাণ কী? | HR তাঁর সই/দাগ দেওয়া কাগজের scan/photo attach না করলে মাস এগোয় না; প্রতিটি print-এর version নম্বর পাতায় ছাপা; MD-র প্রতিটি বদল আলাদা correction হিসেবে (কে লিখল, কে apply করল, আগে-পরে net) থাকে আর history-তে সব ধাপ। ফাইল public ফোল্ডারে নয়, শুধু অনুমোদনের পথের layer দিয়ে খোলা যায়। | ✅ |
| Payroll-এ HR Director, Accounts, Audit কি নিজের বানানো বেতন পাস করতে পারেন? | না। যে বেতন চালিয়েছে/বদলেছে বা মাস পাঠিয়েছে সে HR Director review দিতে পারে না; যে পাঠিয়েছে বা Accounts-এ পাঠিয়েছে সে pay করতে পারে না; যে বানিয়েছে, পাঠিয়েছে বা pay করেছে সে audit করতে পারে না (Superadmin ছাড়া)। Audit এখন টাকা দেওয়ার পরে, ঐচ্ছিক। | ✅ |
| Payroll-এর Top Sheet (সাইট-ভিত্তিক বেতন) কে দেখে? | যাঁর Payroll module-এ "Approval — Top Sheet (view)" layer আছে (layer সেভ না থাকা Payroll ব্যবহারকারী ডিফল্টে পান; Audit / Accounts-এর "View only" থাকলে আলাদা টিক লাগে), আর Superadmin। API আর পাতার অংশ দুটোই এই layer দেখে; টেস্টে layer ছাড়া 403। এটা শুধু দেখা — approve / pay আগের নিয়মেই। | ✅ |
| HR-এর Custom attendance report বা AI Assistant দিয়ে কি সীমার বাইরের department-এর হাজিরা দেখা যায়? | না। Attendance Report Builder আলাদা layer `custom_report`-এর পেছনে (API ও ট্যাব দুটোই), ডাটা আসে Monthly report-এর একই হিসাব থেকে, তাই Department সীমা ও কোম্পানি ফিল্টার একই থাকে। Assistant একই API প্রশ্নকারীর token দিয়ে ডাকে। টেস্টে layer ছাড়া Admin 403 পেয়েছেন, HR-সীমিত Admin Finance চাইলে খালি পেয়েছেন। | ✅ |
| লোকেশন ট্র্যাকিং কি সম্মতি ছাড়া? | না। আলাদা সুইচ (ডিফল্ট বন্ধ) ও ব্যবহারকারীকে নোটিশ ও সম্মতির পেজ। | ✅ |
| কর্মী কি নিজের Out Time পরে বদলে বাড়িয়ে নিতে পারে? | শুধু একই দিনে, শুধু Module Access-এ "Remote Attendance — update Out Time" টিক দেওয়া থাকলে (শুরুতে বন্ধ; কর্মী নিজে চালু করতে পারেন না, API 403), আর সেই সময়টাতেই project-এর এলাকায় থেকে — পরে বসে আগের সময় লেখা যায় না, সময় server-এর। প্রথম Out Time রাখা থাকে, নতুনটা আবার অনুমোদনে যায় (`AttendanceRoutes.ts`)। | ✅ |
| Remote check-in-এ কেউ কি অন্য project-এ বা মেয়াদ শেষের পর check-in করতে পারে? | না। Module Access-এ দেওয়া project-এর তালিকা আর প্রতিটার From / To তারিখ server যাচাই করে — check-in, Correct Attendance ও Data Import-এ; অন্য project বা তারিখের বাইরে হলে 403। তালিকা বদলাতে Users module-এর `edit_add` layer লাগে, বদল `user_access_audit`-এ (`AttendanceProjects.ts`)। | ✅ |
| দূরের সাইটের ZKTeco মেশিন internet-এ punch পাঠায় — কেউ ভুয়া punch পাঠাতে পারে? | ADMS protocol-এ password নেই, তাই শুধু register করা চালু মেশিনের Serial number মানা হয়, আর সাইটের IP দিলে শুধু সেখান থেকে; অচেনা SN-এর কিছু লেখা হয় না, শুধু punch নেওয়া হয়, মেশিনে কোনো command যায় না। SN জেনে IP-সীমা ছাড়া মেশিন নকল করা সম্ভব — তাই fixed IP থাকলে দেওয়ার পরামর্শ (`zkMachines.ts`, 04 §১০ নং ১৩)। | ⚠️ |
| এক মেশিনের PIN অন্য মেশিনের কারও হাজিরায় চলে যায় না? | "Its own numbers" ধরনের মেশিনে প্রতিটা PIN আলাদা করে link হয় (`zk_device_pins`); link না হলে punch কারও হাজিরায় যায় না। link / unlink শুধু Office Attendance-এর "Link Device PINs" layer-এর (API 403, UI লুকানো)। | ✅ |
| Site supervisor কি team-এর লোকদের নিজের check-in দেখতে পান? কতটুকু? | শুধু নিজের team-এর member-দের, শুধু যে তারিখের শিট খোলা সেদিনের In / Out সময় (কোথা থেকে, অর্থাৎ location নয়)। HR Site Attendance → Settings-এ "Use members' own check-in" বন্ধ করলে supervisor কিছুই পান না; setting শুধু Office Attendance মডিউলের HR বদলাতে পারেন। | ✅ |
| Access Template দিয়ে কেউ কি নিজের চেয়ে বেশি access অন্যকে দিয়ে দিতে পারে? | না। Template শুধু Module Access-এর form পূরণ করে; Save হয় প্রতিটা account-এর access endpoint দিয়ে, যা দেওয়ার মানুষটির নিজের অনুমতি যাচাই করে ও audit log-এ রাখে। Template বানাতে Users module-এর Edit / Add অনুমতি লাগে। Template-এ module-এর ভেতরের অনুমতি (layer) রাখা যায়, তবে server শুধু সেই module-এর আসল layer রাখে; Data Import-এ default template-এর layer বসে কেবল module-দেওয়ার অধিকারওয়ালা কেউ import করলে, আর শুধু নতুন যোগ হওয়া module-এ। | ✅ |
| iPhone-এ কলের notification-এ কী তথ্য যায়? | শুধু কে ফোন করছে (নাম), audio না video, group-এর নাম আর chat-এর id — Apple-এর push সার্ভার দিয়ে, Web Push-এর নিয়মে encrypted। কোনো message বা অন্য তথ্য না; কল শেষ হলেই পাঠানো থামে। | ✅ |
| অ্যাপ বন্ধ থাকলে কল বাজাতে অ্যাপ কোন বাড়তি Android অনুমতি নেয়? | `FOREGROUND_SERVICE_PHONE_CALL` আর `MANAGE_OWN_CALLS` (install-এ পাওয়া যায়, শুধু কল বাজার সময়ের service-এর জন্য), আর ঐচ্ছিক `SYSTEM_ALERT_WINDOW` ("Display over other apps", ব্যবহারকারী নিজে চালু করেন, শুধু কল-পর্দা দেখাতে)। ফোনের আসল কল, contacts বা call log ছোঁয় না। | ✅ |
| Check In/Out বা Remote Attendance-এ GPS ভুল জায়গা দিলে কীভাবে বোঝা যায়, আর ঠেকানো যায় কি? | প্রতিটা punch-এর সাথে ফোনের জানানো নিখুঁততা (±মিটার) সংরক্ষণ হয় ও approval-এর বিস্তারিতে দেখায় (`attendance`/`claims`/`attendance_corrections`-এর `…_accuracy_m`)। Android app-এ ১০০ m-এর বেশি ভুল fix (Wi-Fi/টাওয়ারের অনুমান) থাকলে Submit চালু হয় না, GPS ভালো হলে নিজে খোলে। এটা ব্যবহারকারীকে ভুল punch থেকে বাঁচানোর ব্যবস্থা, ঠগবাজি আটকানোর নয় — সেটার জন্য server project-বৃত্তের দূরত্ব, Fake GPS প্রত্যাখ্যান আর approval chain দেখে (`AttendanceRoutes.ts`, `MovementClaimRoutes.ts`)। | ✅ |
| কেউ Fake GPS app দিয়ে Employee Tracking-এ ভুয়া জায়গা দেখাতে পারে? | নতুন APK-এ এমন প্রতিটা point ধরা পড়ে (Android-এর mock-location চিহ্ন) — map-এ লাল "!", live board-এ লাল ring, route ও Stay Report-এ গোনা হয় না। Root করা ফোনে চিহ্নটাও লুকানো সম্ভব, তাই এটা সতর্কসংকেত, প্রমাণ নয়। Remote Attendance-এর Check In / Out-এও নতুন APK fake GPS ধরলে punch হয় না (সার্ভারও ফেরায়, চেষ্টা `attendance_mock_attempts`-এ থাকে); web browser ও পুরনো APK থেকে এই যাচাই হয় না। | ⚠️ আংশিক |
| Overtime কে অনুমোদন দেন, কেউ কি অন্যের বা নিজের OT বাড়িয়ে নিতে পারে? | কে দেবেন সেটা Payroll → OT Rules-এর setting (Team Supervisor / Roster manager / যেকোনো একজন / দুজনই পরপর); সার্ভার প্রতিটা entry-তে দেখে — supervisor শুধু নিজের team-এর, Roster manager শুধু নিজের Duty Roster department-এর। হিসাবের চেয়ে বেশি ঘণ্টা অনুমোদন হয় না; সিদ্ধান্ত হওয়া দিন আর বদলায় না; Run Payroll-এ হাতে বদলালে কারণ লিখতে হয় ও থেকে যায়। নিয়ম বদলাতে `ot_rules`, অনুমোদনে `ot_approve` / Team OT সুইচ — সব শুরুতে বন্ধ (`OvertimeRoutes.ts`)। | ✅ |
| এক টিমের কর্মীর অনুরোধ কি অন্য টিমের Supervisor দেখতে বা approve করতে পারেন? | না। অনুরোধ শুধু কর্মীর নিজের টিমের Supervisor-এর কাছে যায় (Direct Supervisor থাকলে তাঁর), তারপর Head of Department, তারপর Template; অন্য টিমের Supervisor তালিকায় পান না আর API দিয়ে approve করলে 403। টিমে নেই এমন কর্মীর অনুরোধ Head-এর কাছে, তারপর workflow। টিম / Head ঠিক করতে Departments module-এর Edit অনুমতি লাগে (`DepartmentTeams.ts`)। | ✅ |
| নতুন কর্মী কি নিজে থেকেই Mobile App পেয়ে যান? কে সবার জন্য চালু করতে পারেন? | Workspace-এর "New accounts get the Mobile App" চালু থাকলে (শুরুতে চালু, শুধু Superadmin বদলাতে পারেন) নতুন login app-এ ঢুকতে পারে — website-এ যা অনুমতি ঠিক তাই, বেশি নয়। একসাথে অনেকের চালু / বন্ধ করতে Module Access দেওয়ার অনুমতি লাগে; delegated Admin শুধু সাধারণ User-দের; প্রতিটা বদল access log-এ (`AppAccess.ts`)। | ✅ |
| App-এর ভেতর থেকে update-এর অনুমতি (`REQUEST_INSTALL_PACKAGES`) দিয়ে কি app অন্য কিছু বা ভুয়া APK বসাতে পারে? | না। app শুধু নিজের server-এর https ঠিকানা থেকে APK নামায়, install-এর আগে দেখে সেটা CredenceHR-এরই আর ফোনের app-এর চেয়ে নতুন কিনা; Android আবার আগের app-এর সইয়ের সাথে মেলায়। প্রতিটা install-এ Android নিজে ব্যবহারকারীকে জিজ্ঞেস করে, আর "Install unknown apps" ব্যবহারকারী নিজে চালু করেন। টেস্ট: `docs/test-logs/2026-11-18/scripts/in-app-update-ui.cjs`। | ✅ |

## গ. ডাটা সুরক্ষা

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| ট্রানজিটে (ইন্টারনেটে) এনক্রিপশন? | সার্ভার Nginx-এর পেছনে HTTPS-এ চালানোর কনফিগ আছে (`deploy/nginx.conf.example`), HTTPS হলে HSTS যায়। **সার্টিফিকেট বসানো আপনাদের কাজ।** | 🏢 |
| Chat-এর voice / ছবি / video / document কোথায় থাকে, অন্য কেউ খুলতে পারে? | server-এর একটা folder-এ (`.env`-এর `CHAT_ATTACHMENT_DIR`), ডাটাবেসে শুধু path। folder ওয়েবে খোলা নয় — ফাইল যায় শুধু সেই chat-এর সদস্যের কাছে, অন্যরা 403। ফাইলের নাম এলোমেলো, আর path folder-এর বাইরে গেলে server খোলে না। Delete for everyone করলে ফাইলও মুছে যায়। folder-এর অনুমতি, disk এনক্রিপশন আর ব্যাকআপ হোস্টিংয়ের দায়িত্ব (`chatFiles.ts`)। | ✅ 🏢 |
| Notice-এর Animation library-তে কেউ ক্ষতিকর animation রাখতে পারে? | যোগ / মোছা শুধু 🔒 `notice_animations` layer যাঁর (শুরুতে কারও নেই; API-তেও 403)। শুধু Lottie JSON নেওয়া হয় (৩ MB পর্যন্ত), আর ভেতরের expression — যেখানে JavaScript থাকতে পারে — server-এ বাদ দেওয়া হয়; app-এর light player expression চালায়ও না (`NoticeSafety.ts`)। | ✅ |
| কর্মীর ব্যক্তিগত মোবাইল নম্বর কে দেখতে পারে? | শুধু Admin Panel → Employees (`employees` module) যাঁর আছে। My Team, HR 360, HR Reports, Employee Directory, Vehicle, Asset, SIM — সব জায়গায় শুধু office Contact No.; office নম্বর না থাকলে কিছুই দেখায় না। Server-এ বাদ দেওয়া, তাই API থেকেও পাওয়া যায় না; আগে ride / asset handover-এ সেভ হওয়া কপিও office নম্বরে বদলানো হয়েছে (`MyTeamRoutes.ts`, `HrOps360Routes.ts`, `HrOpsReportsRoutes.ts`, `VehicleManagementRoutes.ts`, `AssetManagementRoutes.ts`)। | ✅ |
| Bill Claim-এর রসিদ (প্রতিটা bill-এর ছবি / PDF) কে খুলতে পারে? | claim যাঁর, Bill Claim module যাঁর আছে, আর সেই claim-এর approval chain-এর লোক — বাকিরা 403। রসিদ থাকে ডাটাবেসে (`bill_claim_item_files`), claim মুছলে সাথে মুছে যায়; শুধু ছবি বা PDF, ৫ MB পর্যন্ত, এক bill-এ ৩টা — server-এ যাচাই। যে category-তে রসিদ লাগে, রসিদ ছাড়া server claim নেয় না। ফোনে খসড়া থাকলেও রসিদের ফাইল ফোনে রাখা হয় না (`BillClaimRoutes.ts`, `ApprovalDetailsRoutes.ts`)। | ✅ |
| Notice-এ দেওয়া ছবি বা PDF কি যে কেউ খুলতে পারে? কে পড়েছে কে দেখে? | না। ফাইল server-এর folder-এ, ওয়েবে খোলা নয়; খোলে শুধু Notices module-এর লোক আর যাঁদের জন্য notice এখন live। শুধু ছবি ও অফিস-ডকুমেন্ট upload হয় (ছবির ভেতরের byte মিলিয়ে)। কে খুলেছেন / পড়েছেন সেই নাম-ধরা report শুধু `notice_read_report` layer যাঁর, আর notice email করা শুধু `notice_email` layer — দুটোই শুরুতে কাউকে দেওয়া থাকে না, API-তেও 403 (`NoticeRoutes.ts`)। | ✅ |
| রেস্টে (ডাটাবেস/ডিস্কে) এনক্রিপশন? | অ্যাপ নিজে পুরো ডাটাবেস এনক্রিপ্ট করে না। নির্দিষ্ট সিক্রেট এনক্রিপ্ট/hash: মেইল পাসওয়ার্ড (AES-256-GCM), সব পাসওয়ার্ড (bcrypt), token/কোড (hash)। ডিস্ক এনক্রিপশন হোস্টিংয়ে। | ⚠️ 🏢 |
| ফোনে কি অ্যাপের data জমা থাকে? অন্য কেউ ওই ফোনে login করলে দেখবে? | Dashboard তাড়াতাড়ি খোলার জন্য নিজের কার্ডগুলোর শেষ data ফোনে / ব্রাউজারে থাকে (অন্য কর্মীদের location বা Tracking-এর তালিকা নয়)। অ্যাকাউন্ট ও কোম্পানি আলাদা করে রাখা হয়, logout বা নতুন login-এ মুছে যায়, ৭ দিনের বেশি পুরোনো হলে ব্যবহার হয় না। নতুন data সবসময় server থেকে অনুমতি যাচাই করে আসে। | ✅ |
| Chat group-এ কে নাম / photo / setting বদলাতে পারে? Starred বা Clear chat কি অন্যরা দেখে? | Group admin (setting অনুযায়ী member-ও নাম / photo / description); "Only admins can send" চালু থাকলে member-এর message server-ই আটকায়। Star, Mute ও Clear chat শুধু নিজের জন্য, অন্য কারো chat-এ কিছু বদলায় না। | ✅ |
| Chat group-এর invite link বাইরের কেউ পেলে কী হবে? Disappearing message কি সত্যিই মুছে যায়? | Link দিয়ে যোগ দিতে CredenceHR-এ login আর Chat-এর অনুমতি লাগে, তাই কোম্পানির বাইরের কেউ পারে না; admin link reset বা বন্ধ করলে পুরোনোটা আর কাজ করে না, আর কে link দিয়ে এসেছে তা group-এ লেখা থাকে। Disappearing message সময় পেরোলেই কারো কাছে দেখায় না, আর কয়েক মিনিটের মধ্যে ডাটাবেস ও ফাইল থেকে মুছে যায় (আগে নেওয়া ব্যাকআপে থাকতে পারে)। | ✅ |
| Group call-এ বাইরের কেউ ঢুকতে বা শুনতে পারে? Call কি রেকর্ড হয়? | না। শুধু group-এর member যাঁদের Calls অনুমতি আছে তাঁরাই ঢুকতে পারেন, আর কে আছেন তা call-এ সবার পর্দায় দেখায়। Audio / video ফোন থেকে ফোনে এনক্রিপ্ট হয়ে যায়; server কিছু রেকর্ড বা জমা করে না, শুধু শুরু ও শেষের সময় chat-এ লেখা থাকে। | ✅ |
| অফিস / project-এর বাইরে থেকে কেউ হাজিরা দিলে কী হয়? | দেওয়া যায়, কিন্তু কারণ লিখতে হয় আর সেটা হাজিরা হিসেবে গোনা হয় শুধু supervisor-দের approval chain approve করলে; কোথা থেকে দেওয়া (GPS, দূরত্ব) approver দেখেন। Reject হলে কিছুই গোনা হয় না। | ✅ |
| বেতন দেওয়া হয়ে গেলে কেউ সেই মাসের হাজিরা বদলাতে পারে? | না। বেতন Processed বা Paid হলে সেই মাসের সংশোধনের আবেদন নেওয়া হয় না, আর আগের অপেক্ষায় থাকা আবেদনও approve করা যায় না (শুধু reject)। | ✅ |
| SQL Injection থেকে সুরক্ষা? | সব query prepared statement। লগইনে injection চেষ্টা টেস্টে আটকেছে। | ✅ |
| XSS থেকে সুরক্ষা? | React নিজে escape করে; Notice-এর HTML সার্ভার ও ব্রাউজারে পরিষ্কার। টেস্ট: `<script>`/`onerror` ফেরে না। | ✅ |
| ফাইল আপলোড নিরাপদ? | আকার সীমিত (২৫–৩০MB), ছবির ধরন যাচাই। ডকুমেন্টের ধরন-যাচাই ও ভাইরাস স্ক্যান **নেই**। | ⚠️ |
| ভুল বা ডাটাবেসের ত্রুটি ব্যবহারকারী দেখে? | না। ডাটাবেসের বার্তা লুকানো, সংক্ষিপ্ত সাধারণ বার্তা যায়। | ✅ |
| এক কোম্পানির HR অন্য কোম্পানির কর্মীর তথ্য দেখতে পারে? | না। Admin Panel-এর কাজে id দিয়ে খুললেও শুধু চলতি কোম্পানির (বা সেখানে assign করা) কর্মী পাওয়া যায়; অন্য কোম্পানির ব্যাংক অ্যাকাউন্ট, বেতন, নাম পড়া/বদলানো আটকায় (টেস্ট `qa-companies` ১৮/১৮)। | ✅ |
| মাদার কোম্পানির HR কি sister company-গুলোর কাজও করতে পারেন? | হ্যাঁ, Superadmin প্রবেশাধিকার দিলে: company switcher-এ কোম্পানি বেছে, অথবা আলাদা অনুমতি "All companies mode" দিলে সব কোম্পানির কর্মীর রেকর্ড এক জায়গা থেকে। দুটোই Superadmin-এর হাতে, ডিফল্টে বন্ধ, আর বদল নিরীক্ষা লগে থাকে (টেস্ট `qa-group-hr` ২১/২১)। | ✅ |
| একসাথে দুবার ক্লিক করলে বেতন/বিল দুবার যায়? | না। অনুমোদন, বেতন পরিশোধ, বিল disburse, ঋণ অনুমোদন ডাটাবেসে শর্ত দিয়ে একবারই হয়; দ্বিতীয়টা 409 পায় (টেস্ট `qa-concurrency` ৯/৯)। | ✅ |
| গুরুত্বপূর্ণ রেকর্ড ভুলে মুছে যেতে পারে? | কর্মী মুছতে গেলে বেতন/সেবা-রেকর্ড থাকলে আটকায় (ডাটাবেসও আটকায়)। পরিশোধিত বেতন বদলানো যায় না। | ✅ |
| ব্যাকআপ? | সফটওয়্যারে ডাটাবেস ব্যাকআপের স্বয়ংক্রিয় ব্যবস্থা **নেই**। ফাইলও ডাটাবেসে, তাই ডাটাবেস ব্যাকআপই সব। MySQL dump/স্ন্যাপশট সময়সূচি আপনাদের ঠিক করতে হবে। | 🏢 ❌ |
| ডিজাস্টার রিকভারি (RTO/RPO)? | লিখিত পরিকল্পনা **নেই**। | 🏢 ❌ |
| App দ্রুত খোলার জন্য phone-এ কী রাখা হয়? কারো তথ্য কি phone-এ থেকে যায়? | শুধু app-এর design (পাতা, JS, CSS, ছবি) phone-এর browser cache-এ (`public/sw.js`)। বেতন, ছুটি, chat-এর মতো কোনো data (`/api`) বা upload করা file সেখানে রাখা হয় না; প্রতিটা অনুমতি আগের মতো server-এ যাচাই হয়। | ✅ |
| Profile photo কি phone-এ থেকে যায়? তাতে কি GPS অবস্থান থাকে? | সহকর্মীদের avatar-এর ছোট copy (২৫৬ px) দ্রুত দেখাতে phone-এ রাখা হয়, sign-out করলে মুছে যায়। নতুন photo upload-এর আগে phone-এ নতুন করে বানানো হয়, তাই camera-র লুকোনো তথ্য (GPS অবস্থান সহ) আর যায় না। | ✅ |
| Chat-এর ফাইল Download করলে কোথায় যায়? App কি phone-এর অন্য ছবি / ফাইল পড়তে পারে? | Android app-এ Download করলে ফাইলটা phone-এর Gallery (CredenceHR album) বা Download/CredenceHR folder-এ যায়, শুধু যিনি নিজে Download চাপলেন তাঁর phone-এ; কে কোন ফাইল দেখতে পারেন তা আগের মতো server যাচাই করে। App শুধু নিজের রাখা ফাইল লেখে — phone-এর অন্য ছবি বা ফাইল পড়ার permission নেয় না (Android 7–9-এ শুধু লেখার permission)। | ✅ |
| Tracking report-এর ঠিকানা খুঁজতে কর্মীর তথ্য কি বাইরের service-এ যায়? | না। Server শুধু জায়গার coordinate OpenStreetMap-কে পাঠায় (নাম, সময় বা কার জায়গা নয়), আর ঠিকানাটা মানুষের সাথে যুক্ত না করে রেখে দেয় (`place_name_cache`)। Project / Branch-এর ভেতরের জায়গার নাম আমাদের database থেকেই আসে। | ✅ |

## ঘ. নিরীক্ষা ও লগ

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| কে কী করেছে তার প্রমাণ থাকে? | লগইন চেষ্টা, পাসওয়ার্ড রিসেট, অ্যাক্সেস বদল, payroll-এ প্রতিটি লেখা, কর্মীর তথ্য বদল (আগে/পরে), বেতনের ব্যাংক অ্যাকাউন্ট বদল (কর্মীকে alert সহ), ই-স্বাক্ষর ঘটনা, MPR সম্পাদনা, Mail অ্যাডমিন কাজ। `04-security.md` §৮। | ✅ |
| অনুমোদনের মাঝখানে কেউ নিজের ইচ্ছামতো অন্য কাউকে approver বানাতে পারে? | শুধু সেই মুহূর্তে যে Layer-এর approver, এবং যাঁর Module Access-এ **Approvals — add an ad-hoc approver** (`users.can_add_adhoc_approver`, শুরুতে বন্ধ) চালু; Superadmin সবসময়। আবেদনকারী নিজে বা নিজেকে বাছা যায় না, একসাথে একজনই, কারণ লেখা বাধ্যতামূলক; server-এ যাচাই হয় (`POST /api/my-approvals/:id/adhoc`) এবং পুরো ঘটনা approval trail-এ থাকে। | ✅ |
| আবেদনকারী কি approver-দের remark দেখতে পান? অন্য কারও আবেদনের remark? | শুধু নিজের Bill Claim / Leave-এর, আর শুধু যদি Module Access-এ **Approval history of own requests** (`users.can_view_approval_history`, শুরুতে বন্ধ) চালু থাকে; Superadmin সবসময়। সিদ্ধান্ত দেওয়া Layer-এর remark-ই দেখা যায়, আগে নয়। Server যাচাই করে (`GET /api/my-requests/approval-history`): switch বন্ধ হলে 403, আবেদন অন্যের হলে 404। | ✅ |
| কোনো মডিউলের অনুমতি থাকলেই কি Excel দিয়ে একসাথে অনেক ডাটা ঢোকানো যায়? | না। HR Data Import আলাদা মডিউল (`data_import`), আর প্রতিটি ধরন (Employee, Leave, Check In/Out, Conveyance, Remote/Office Attendance) আলাদা টিক — সব শুরুতে বন্ধ। মডিউল + সেই টিক দুটোই না থাকলে সার্ভার 403 দেয় (`DataImportRoutes.ts`)। Superadmin সবসময় পারেন। | ✅ |
| কারো login-এ কে কবে কী অনুমতি দিল বা সরাল, দেখা যায়? | হ্যাঁ। HR Operations → Service Book → **Login & Access**: প্রতিটি বদল আগে → পরে, কে করল, কখন (`user_access_log`); তার আগের বদল Users → Activity-র পুরনো রেকর্ড থেকে। দেখতে আলাদা layer `p360_access` লাগে (শুরুতে কারও নেই); password-এর মান বা hash কখনো লেখা হয় না। ব্যর্থ অনুরোধ লেখা হয় না। | ✅ |
| Head বা Supervisor কি নিজের অধীনের কর্মীদের তথ্য দেখতে পান, আর অন্যদের? | Dashboard-এর **My Team**-এ শুধু নিজের অধীনের সক্রিয় কর্মী: আজকের In / Out, Leave, এ মাসের উপস্থিতির সংখ্যা, ফোন ও email (বেতন বা ব্যক্তিগত তথ্য নয়), শুধু পড়া। কোনো সুইচ নেই (মালিকের সিদ্ধান্ত), কিন্তু প্রতিটি অনুরোধে সার্ভার database থেকে যাচাই করে কে কার অধীনে; অন্য কাউকে খুললে 403। পদ সরালে সাথে সাথে বন্ধ। `04-security.md`। | ✅ |
| Supervisor কি নিজের টিমের Check In/Out (কোথায় গেছে) দেখতে পান? | শুধু যাঁর অ্যাকাউন্টে Module Access-এ "My Team — Check In/Out" সুইচ চালু (শুরুতে বন্ধ), আর শুধু যাঁরা এই মুহূর্তে তাঁর অধীনে (Head / team Supervisor / Direct Supervisor)। সুইচ ছাড়া API 403, ট্যাবও দেখায় না; অন্য কারও সারি আসে না; শুধু দেখা। `MyTeamRoutes.ts`, `04-security.md`। | ✅ |
| সব ডাটা-পড়ার লগ আছে? | না। সব পেজ খোলার লগ নেই (শুধু Payroll-এ কে কোন পেজ খুলল আছে)। | ⚠️ |
| লগ কেন্দ্রীয়/অপরিবর্তনীয়? | আলাদা SIEM/অপরিবর্তনীয় লগ **নেই**। অ্যাপ লগ PM2-তে। | ❌ |
| লগ কতদিন রাখা? | `login_attempts` ৩০ দিন; বাকিগুলো মোছার স্বয়ংক্রিয় ব্যবস্থা দেখিনি (জমে থাকে)। নীতি ঠিক করা দরকার। | ⚠️ |

## ঙ. ই-স্বাক্ষর ও ডকুমেন্ট

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| স্বাক্ষর কি আইনত বৈধ? | প্রযুক্তিগতভাবে: স্বাক্ষরকারী চেনা (OTP চালু করলে), ফাইলের SHA-256, সময়, ক্রম, QR দিয়ে যাচাই, ঐচ্ছিক PKCS#7 সার্টিফিকেট স্বাক্ষর। **আইনি বৈধতার জন্য** বাংলাদেশের CCA-অনুমোদিত সার্টিফিকেট কিনে (`ESIGN_CERT_FILE`) বসানো এবং আইনজীবীর মত লাগবে। বর্তমান সার্টিফিকেট self-signed হলে Adobe-এ "validity unknown" দেখাবে। | ⚠️ |
| স্বাক্ষরের পর ফাইল বদলালে ধরা যায়? | হ্যাঁ। সার্টিফিকেট স্বাক্ষরে এক বাইট বদলালেও PDF reader ধরে; `/verify` পেজেও ফাইল মেলানো যায়। | ✅ |

## চ. বাইরের সেবা ও তৃতীয় পক্ষ

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| ডাটা কি বাইরের কোনো সেবায় যায়? | শুধু যা `.env`-এ চালু করা হয়েছে: **Google Gemini** (AI Assistant, চালু থাকলে প্রশ্ন ও ফল Google-এ যায়, বন্ধ রাখা যায়; "AI Assistant — voice" যাঁর চালু তাঁর বলা প্রশ্নের রেকর্ডও লিখে নেওয়ার জন্য যায়, আমাদের কাছে জমা থাকে না), **Firebase** (পুশ নোটিফিকেশন, শিরোনাম/বার্তা), **SMTP/IMAP** (মেইল সার্ভার), **CARTO** (মানচিত্র টাইল), **360 ERP** (SSO)। কোনোটাই বাধ্যতামূলক নয়। | ✅ |
| Credence Mail-এর মেইল সার্ভার কিছুক্ষণ বন্ধ থাকলে পাঠানো mail কি হারায় বা দু'বার যায়? | হারায় না: mail Outbox-এ (database-এ) থাকে আর ৬ বার পর্যন্ত আবার চেষ্টা হয়; না গেলে কারণসহ Drafts-এ ফেরে ও user Alert পান। দু'বার যায় না: পাঠানোর আগে প্রতিটা mail database-এ দখল হয়, মেইল সার্ভার নিলে চিহ্ন রাখা হয়; শুধু SMTP-তে দেওয়ার ঠিক মুহূর্তে server বন্ধ হলে বিরলভাবে আবার যেতে পারে। Send now / Cancel শুধু নিজের mail-এ (৮ ডিসেম্বর)। | ✅ |
| Credence Mail-এর Undo send কি অন্যের mail থামাতে পারে, বা দেরিতে চাপলে mail অর্ধেক যায়? | না: Undo হলো Outbox-এর Cancel sending, যা শুধু নিজের mail-এ কাজ করে (অন্যের id-তে 404)। mail পাঠানোর জন্য দখল হয়ে গেলে বা মেইল সার্ভার নিয়ে ফেললে Undo 409 দেয় — card-এ বলে এখন থামানো যাবে না; পাঠানো আর থামানো একসাথে হয় না। ১০ সেকেন্ড পরের পাঠানোতেও group-এর অনুমতি ইত্যাদি আগের মতোই যাচাই হয় (৯ ডিসেম্বর)। | ✅ |
| Credence Mail-এ আসা attachment কোথায় থাকে, অন্য কেউ খুলতে পারে? | কপি থাকে ডাটাবেসে (`mail_blobs`), ওয়েবে খোলা কোনো link নেই। খুলতে হলে সেই mailbox-এর মালিক হতে হয়, বা Mail Administration-এ mailbox খোলার অনুমতি — আগের মতোই। একই ফাইল কয়েকজন পেলে কপি একটা, কিন্তু প্রত্যেকে শুধু নিজের mail দিয়েই পৌঁছান। Mail মুছলে কারও mail-এ না থাকা কপিও মোছে। কপিগুলো ডাটাবেস backup-এও থাকে। |
| Analytics/ট্র্যাকার? | তৃতীয় পক্ষের analytics নেই (নিজস্ব `platform_visits` টেবিল আছে)। | ✅ |
| Notice-এ link দিলে server কি যেকোনো ঠিকানায় যেতে পারে (SSRF)? | না। Link-এর preview আনতে server শুধু public website-এ যায় — অফিসের ভেতরের network, localhost, cloud metadata (169.254.x) ইত্যাদি সব আটকানো, যাচাই DNS lookup-এর ভেতরেই (rebinding নেই), redirect ৩টা, ৬ সেকেন্ড, ৫১২ KB; শুধু notice লেখার অনুমতি যাঁর আছে তিনিই preview চাইতে পারেন (`NoticeLinkPreview.ts`, 04-security.md)। Card-এর ছবি কর্মীর ফোন সরাসরি সেই সাইট থেকে আনে, তাই সেই সাইট কর্মীর IP দেখতে পায়। | ✅ |
| থার্ড-পার্টি লাইব্রেরির তালিকা ও লাইসেন্স? | `dependency-sbom.csv` (৭২৬ প্যাকেজ, লাইসেন্সসহ) ও `03-technology-and-libraries.md`। অব্যবহৃত GPL-3.0 লাইব্রেরিটি (`@mlightcad/libredwg-web`) ২৫ অক্টোবর ২০২৬-এ বাদ দেওয়া হয়েছে। | ✅ |
| Recruitment থেকে candidate-কে email কে পাঠাতে পারে, ভুল জায়গায় যেতে পারে কি? | শুধু Recruitment-এর **Email candidates** অনুমতি যাঁর আছে (আলাদা টিক, কাউকে আপনাআপনি দেওয়া হয় না; Superadmin সবসময়) — বোতাম লুকানো আর API-তে 403। ঠিকানা নেওয়া হয় candidate-এর রেকর্ড থেকে, ব্যবহারকারী অন্য ঠিকানা দিতে পারেন না; বিষয়ের লাইনে নতুন লাইন বাদ দেওয়া হয় (header injection নয়), লেখা HTML-escape হয়ে যায়। প্রতিটি email `candidate_emails`-এ থাকে (`RecruitmentRoutes.ts`)। | ✅ |
| মানুষ বাছাইয়ের তালিকায় (approver, reliever, driver ইত্যাদি) কী দেখায়, বাড়তি কিছু ফাঁস হয় কি? | প্রতিটা employee / user picker-এ "নাম · Employee ID · পদবি · বিভাগ" দেখায় আর এগুলো দিয়ে খোঁজা যায় (`src/lib/personLabel.ts`; server-এ `personInfo.ts` `attachPersonInfo`)। এগুলো Employee Directory-র মতোই সাধারণ পরিচয়ের তথ্য — বেতন, ফোন, NID, ঠিকানা কিছুই যোগ হয় না, আর তালিকায় শুধু সেই মানুষেরাই থাকেন যাঁরা আগেও ওই route-এ ছিলেন (প্রতিটা route-এর আগের অনুমতি একই থাকে)। | ✅ |
| iPhone Home Screen অ্যাপে sign-in কতদিন থাকে? | ৩০ দিন, আর ৭ দিন না খুললে sign out (Active Users → Session security, Superadmin বদলাতে পারেন)। শুধু iPhone / iPad-এর browser থেকে এই লম্বা sign-in দেওয়া হয়, computer চাইলেও পায় না। Logout, Superadmin-এর sign-out আর password বদলালে আগের মতোই সাথে সাথে শেষ হয়। | ✅ |
| অফিস মেশিনের ডাবল punch নিয়ম কে বদলাতে পারে, আর তাতে পুরোনো হিসাব বদলায় কি? | শুধু Office Attendance-এর `punch_rules` layer যাঁর আছে (ডিফল্টে কারও নেই; Superadmin সবসময়) — বাকিরা দেখতে পারেন, বদলাতে গেলে 403 (টেস্ট করা)। বদল সবসময় আজ থেকে; আগের দিন আগের নিয়মে থাকে — পুরোনো আর নতুন code-এ একই ডাটা দিয়ে সব রিপোর্ট মিলিয়ে দেখা হয়েছে: আজকের আগের কোনো দিন বদলায়নি। Salary, Present / Absent, দেরি Out ব্যবহার করে না। টেস্ট: `docs/test-logs/2026-11-14/scripts/double-punch-*.mjs`। | ✅ |
| ফিডব্যাক Done / Pending কে করতে পারে? | শুধু User Feedback module-এর `feedback_resolve` layer যাঁর আছে (ডিফল্টে কারও নেই; Superadmin সবসময়)। শুধু module দেখার অনুমতি থাকলে তালিকা দেখা যায়, কিন্তু Mark done / Reopen বোতাম লুকানো আর API 403 (টেস্ট করা)। সাধারণ কর্মী 403। কে Done করল, কখন, নোট — রেকর্ডে থাকে। টেস্ট: `docs/test-logs/2026-11-14/scripts/feedback-status-api.mjs`, `feedback-ui.cjs`। | ✅ |
| নতুন joiner-এর login (Login ID + অস্থায়ী password) কি mail করা যায়, আর কে পারে? | হ্যাঁ — "Joiner's login" popup-এ Send email। শুধু যাঁর HR Operations-এর `onboarding_create` layer আছে (Superadmin সবসময়); অন্যরা 403 (টেস্ট করা)। Password জমা থাকে না, তাই popup ফেরত পাঠানো password server বর্তমান hash-এর সাথে মিলিয়ে দেখে — ভুল বা "New password"-এর আগের password পাঠানো যায় না (409)। লগে প্রাপক, সময়, প্রেরক থাকে; password নয়। Joiner-এর login তবু শুধু "My Onboarding" পেজে চলে, মেয়াদ আছে, আর প্রথম login-এ নতুন password দিতে হয়। টেস্ট: `docs/test-logs/2026-11-14/scripts/onboarding-email-api.mjs`, `onboarding-email-ui.cjs`। | ✅ |
| Recruitment-এ candidate-এর নাম / email / ফোন কে বদলাতে পারে? | শুধু Recruitment-এর **Edit candidate details** অনুমতি যাঁর আছে (`edit_candidates`, আলাদা টিক, কাউকে আপনাআপনি দেওয়া হয় না; Superadmin সবসময়) — Edit বোতাম লুকানো আর API-তে 403 (টেস্ট করা)। খোলা onboarding-এর কপিও বদলায়, কিন্তু যোগ দেওয়া কর্মীর Employee রেকর্ড নয়। | ✅ |
| Asset ফেরত কে গ্রহণ করতে পারে, হাতবদলের ইতিহাস কে দেখে? | গ্রহণ করতে পারেন শুধু যে store keeper item-টা দিয়েছিলেন, অথবা Asset Management / Superadmin — server-এ যাচাই হয় (অন্যদের 403)। ইতিহাস দেখে Asset Management, item-এর কর্মী (নিজের অংশ) আর যিনি দিয়েছিলেন। প্রতিটা ধাপে কে, কখন, কার হাতে / কার মাধ্যমে — `asset_assignments`-এ থাকে (`AssetManagementRoutes.ts`)। | ✅ |
| Superadmin নিজের password বদলালে server restart-এ কি পুরনোটা ফিরে আসে? | না। `.env`-এর `ADMIN_PASSWORD` বসে শুধু প্রথমবার আর যখন `.env`-এ সেটা বদলানো হয় (শেষ বসানোটার bcrypt hash রাখা থাকে, `startupOnce.ts`)। app থেকে বদলানো password থাকে; ভুলে গেলে `.env` বদলে restart করুন। | ✅ |
| Approver চলে গেলে বা Supervisor বদলালে অপেক্ষায় থাকা আবেদনের কী হয়? | এখনকার active Supervisor / Layer-এর active লোকের কাছে নিজে থেকে চলে যায়, তিনি ও কর্মী alert পান। কেউ না থাকলে Superadmin alert পান ও সিদ্ধান্ত দেন। block / inactive account কোনো আবেদন approve করতে পারে না, নতুন আবেদনও তাঁর কাছে যায় না (`server.ts` reconcilePendingApprovals)। | ✅ |
| Team-এ "Skip the Head" পরে চালু করলে Head-এর কাছে অপেক্ষায় থাকা আবেদনের কী হয়? | Head-এর ধাপ বাদ দিয়ে নিজে থেকে Approval Template-এর পরের Layer-এ যায়; সেই approver আর আবেদনকারী Alert পান। সুইচ বদলাতে Departments মডিউল + `edit_add` লাগে, Template-এর Layer কখনো বাদ যায় না (`server.ts` reconcileOneApproval)। | ✅ |
| গাড়ির booking কে বাতিল করতে পারে? | start-এর আগে শুধু সংশ্লিষ্টরা — rider, (approved হলে) শেষ approver, (গাড়ি দেওয়া হলে) driver ও যিনি দিয়েছেন, আর Vehicle Management; অন্য কেউ চাইলে server 403 দেয়। বাতিল হলে গাড়ি সঙ্গে সঙ্গে ছাড়া পায়; কেউ start না করলে পরিকল্পিত শেষ সময়ের পর ride নিজে বন্ধ হয়। | ✅ |
| Book a Ride-এ save করা জায়গা (বাড়ির ঠিকানা) কে দেখতে পায়? | শুধু সেই account নিজে — প্রতিটা অনুরোধ নিজের `user_id`-এ সীমিত, অন্যের জায়গা মুছতে গেলে 404। আর save করা যায় শুধু Self Service switch **Book a Ride — saved places** চালু থাকলে (শুরুতে বন্ধ, API-তেও 403)। Account মুছলে তার জায়গাও মুছে যায় (`ride_saved_places`, `VehicleManagementRoutes.ts`)। | ✅ |
| লগইন পাতার APK download দিয়ে কি সার্ভারের অন্য ফাইল নামানো যায়? | না। শুধু `downloads/` ফোল্ডারের `.apk` নামের ফাইল যায়, নামে `/` বা `..` থাকলে 404। ফাইলটা আসল Android APK না হলে পাঠানোই হয় না (`AndroidApkRoute.ts`, `npm run test:apk`)। | ✅ |
| Android app কি server-এর IP ঠিকানা দিয়ে চলতে পারে? | না। APK শুধু `https://` domain খোলে। IP বা সাধারণ `http://` দিয়ে build করতে গেলে build থেমে যায়, আর চালু app-এ WebView অন্য ঠিকানায় (IP সহ) নিজে যেতে পারে না (`capacitor.config.ts`)। চ্যাট call-এর microphone-ও এই নিরাপদ ঠিকানা ছাড়া পাওয়া যায় না। | ✅ |
| লাইব্রেরির দুর্বলতা পরীক্ষা (`npm audit`)? | নিয়মিত প্রক্রিয়া **লিখিত নেই**। (১৮ অক্টোবর "নিরাপত্তা আপডেট" commit আছে, প্রক্রিয়া হিসেবে নয়।) | ⚠️ |

## ছ. উন্নয়ন ও পরীক্ষা

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| কোডে সিক্রেট লেখা আছে? | না। `.env` ও `.jwt-secret` git-এর বাইরে। (সতর্কতা: `.env.example`-এ নমুনা অ্যাডমিন পাসওয়ার্ড, লাইভে বদলাতে হবে।) | ✅ |
| কী কী টেস্ট হয়? | স্বয়ংক্রিয়: ২ বছরের HR সিমুলেশন (২৮৪ ধাপ), ৫ বছরের কর্মী-জীবন (৩৫৩ ধাপ), নিরাপত্তা "ভাঙার চেষ্টা" (৫৫), onboarding ও HR-linkage ইউনিট/ইন্টিগ্রেশন (১৩১), ১০৪ পেজের UI স্মোক, TypeScript টাইপ চেক। লগ `docs/test-logs/`। | ✅ |
| বাইরের penetration test? | **হয়নি।** | ❌ |
| কোড রিভিউ ও পরিবর্তনের রেকর্ড? | git ইতিহাস ও `CHANGES_*.md`। PR-ভিত্তিক বাধ্যতামূলক রিভিউ প্রক্রিয়া লিখিত নেই। | ⚠️ |
| নতুন ফিচারে নিরাপত্তা নিশ্চিত? | `CLAUDE.md`-র নিয়ম: প্রতিটি নতুন ফিচার অনুমতির পেছনে, UI ও API দুদিকে। | ✅ |

## জ. ঘটনা, আইন ও গোপনীয়তা নীতি

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| নিরাপত্তা-ঘটনার প্রতিক্রিয়া পরিকল্পনা? | **লিখিত নেই।** প্রযুক্তিগত হাতিয়ার আছে (ব্লক, sign-out, ফোন সরানো, `JWT_SECRET` বদলে সবাইকে বের করা, লগ)। `04-security.md` §১২। | ❌ |
| Privacy Policy? | অ্যাপের ভেতরে Privacy Policy পেজ আছে (`PrivacyPolicy.tsx`)। বিষয়বস্তু আইনজীবীকে দিয়ে মিলিয়ে নিন। | ⚠️ |
| ডাটা সংরক্ষণ ও মোছার নীতি? | লিখিত নেই। সিস্টেম বেতন/সেবা-রেকর্ড মুছতে দেয় না; কাউকে "ভুলে যাওয়ার" অনুরোধ (GDPR-ধাঁচ) পূরণের স্বয়ংক্রিয় ব্যবস্থা নেই। | ❌ |
| ভুল রেকর্ড মুছতে কি server-এ ঢুকতে হয়? কে মুছতে পারে? | না। System → Data cleanup — শুধু system owner (`is_platform_admin`)। কারণ ও `DELETE n` টাইপ বাধ্যতামূলক, প্রতিটা মোছা log-এ থাকে, ৩০ দিন Put back করা যায়; বেতন হয়ে যাওয়া মাস ও Disbursed Bill-এর রেকর্ড মোছা যায় না। `04-security.md` §১২। | ✅ |
| ফোন lock থাকলে কি unlock ছাড়া app-এ ঢোকা যায়? | না। শুধু আসা call ধরা যায় (WhatsApp-এর মতো)। তখন শুধু call screen দেখায়: Minimize নেই, Back চাপলে lock screen-এ ফেরে, আর call শেষ হলে app আবার lock-এর পেছনে চলে যায়। | ✅ |
| Chat-এর কিছু কি ফোন / কম্পিউটারে জমা থাকে? | হ্যাঁ, অল্প: chat তালিকা (নাম, শেষ message-এর preview) দ্রুত খোলার জন্য ওই device-এর localStorage-এ থাকে, আর না-পাঠানো draft। খোলা chat-এর message শুধু memory-তে থাকে। Logout-এ তালিকা মুছে যায়। শেয়ার করা device-এ logout করা দরকার। | ⚠️ |
| সম্মতি (compliance) সার্টিফিকেট (ISO 27001, SOC 2)? | নেই। | ❌ |
| কর্মীদের নিরাপত্তা প্রশিক্ষণ, ভেন্ডর নীতি, ভৌত নিরাপত্তা? | সংগঠনের বিষয়। | 🏢 |

---

## কীভাবে উত্তর দেবেন (পরামর্শ)

1. **সবসময় প্রমাণ দেখান:** "আমরা নিরাপদ" বলার বদলে ফাইলের নাম বা টেস্ট লগ দেখান।
2. **যা নেই তা স্বীকার করুন এবং তারিখসহ পরিকল্পনা দিন।** ❌ ও ⚠️ সারি ধরে একটি কর্মপরিকল্পনা বানিয়ে রাখুন।
3. **"হোস্টিং-নির্ভর" (🏢) প্রশ্নে** আপনাদের সার্ভার প্রদানকারীর নথি (ডাটা সেন্টার, ব্যাকআপ, TLS) আলাদা দেখাতে হবে।
4. **অডিট আসার আগে:** `CORS_ORIGINS` সেট, পাসওয়ার্ড নীতি নিয়ে লিখিত সিদ্ধান্ত (সহজ পাসওয়ার্ড কেন), ~~অব্যবহৃত GPL লাইব্রেরি বাদ~~ (✅ হয়ে গেছে), ব্যাকআপ পরীক্ষা (একবার পুনরুদ্ধার করে দেখা), penetration test বুক করা। এগুলো সবচেয়ে কম খরচে সবচেয়ে বেশি প্রশ্নের উত্তর বদলে দেয়।


**প্রশ্ন: `.env`-এ `CORS_ORIGINS` দেওয়ার পরও সার্ভার "CORS_ORIGINS is not set" দেখাচ্ছিল কেন?**
উত্তর: `.env` লোড হওয়ার আগেই `WebSecurity.ts` মানটা পড়ে ফেলত, তাই তালিকা খালি ধরে নিয়ে CORS সবার জন্য খোলা রাখত। এখন `.env` সবার আগে লোড হয়, তাই তালিকাটা সত্যিই কাজ করে: তালিকার বাইরের সাইট API-র উত্তর পড়তে পারে না।

**প্রশ্ন: কোনো কর্মী ওয়েবসাইটে যা পারেন, মোবাইল অ্যাপে কি তার চেয়ে কম দেওয়া যায়?**
উত্তর: হ্যাঁ। Module Access-এ প্রতিটা module আর Self Service switch-এর আলাদা App switch আছে, আর পুরো অ্যাপ বন্ধ করার একটা মূল switch। অ্যাপ কখনো ওয়েবসাইটের চেয়ে বেশি পায় না। এটা শুধু menu লুকানো না: অ্যাপের token দিয়ে বন্ধ module-এর API ডাকলে সার্ভার 403 দেয়, আর অ্যাপ বন্ধ থাকলে login-ই হয় না (`AppAccess.ts`)। নতুন অ্যাকাউন্টে অ্যাপ ডিফল্টে বন্ধ; প্রতিটা বদল access audit-এ থাকে।

**প্রশ্ন: কল চলাকালে নেট কেটে আবার ফিরলে কেউ কি অন্যের কলে ঢুকে পড়তে পারে?**
উত্তর: না। কল ধরে রাখার ৩০ সেকেন্ডে ফিরে আসতে `call:rejoin` লাগে, আর server সেটা শুধু সেই কলের caller বা callee-র নিজের লগইন করা account থেকে নেয় (socket-এর token যাচাই করা user id দিয়ে, `CallRoutes.ts`)। অন্য কেউ চাইলে "This call has ended." পায়। কলের media আগের মতোই সরাসরি দুই ফোনের মধ্যে encrypted (DTLS-SRTP) থাকে।

**প্রশ্ন: অ্যাপ বন্ধ অবস্থায় কল কাটার (Decline) route-এ sign-in লাগে না কেন, এটা কি ঝুঁকি?**
উত্তর: ফোনের কল-পর্দা অ্যাপ খোলা ছাড়াই চলে, তাই সেখানে sign-in token থাকে না। তার বদলে প্রতিটা কলের জন্য আলাদা ৪৮-অক্ষরের এলোমেলো চাবি তৈরি হয়, যা শুধু callee-র নিজের ফোনের push-এ যায়। চাবি ছাড়া বা ভুল চাবিতে কিছু হয় না; ঠিক চাবিতেও শুধু সেই বাজতে থাকা কলটা Decline হয় — কোনো ডাটা পড়া বা বদলানো যায় না (`CallRoutes.ts`)।

**প্রশ্ন: Claim-এর না পাঠানো খসড়া ফোনে থাকে — একই ফোনে অন্য কেউ login করলে কি তা দেখতে পায়?**
উত্তর: না। খসড়া (`src/lib/formDraft.ts`) প্রতিটা account-এর আলাদা চাবিতে থাকে, তাই অন্য login সেটা পড়ে না; sign-out করলেই সব খসড়া মুছে যায়, পাঠালে বা ৩ দিন পরেও মুছে যায়। খসড়ায় শুধু নিজের লেখা থাকে (ফাইল নয়), আর পাঠানোর সময় server আগের মতোই সব অনুমতি ও হিসাব যাচাই করে — খসড়া কিছুই অনুমোদন করে না।

**প্রশ্ন: "Conveyance Bill Claim" থেকে "Bill Claim" নাম বদলানোর পর কেউ কি অনুমতি হারায় বা বাড়তি পায়?**
উত্তর: না। Server চালু হওয়ার সময় (`billClaimRename.ts`) আগে দেওয়া প্রতিটা অনুমতি একই মানুষের কাছে নতুন নামে সরে যায়: Admin module `conveyance` → `bill_claim`, তার layer, Data Import-এর `import_conveyance` → `import_bill_claims`, Self Service switch `can_view_conveyance_claims` → `can_view_bill_claims`, App access আর Access Template-এর টিক। নতুন কিছু দেওয়া হয় না। পুরনো API (`/api/user-claims`) আর নেই, নতুন `/api/bill-claims` আগের মতোই module / layer / switch যাচাই করে।

**প্রশ্ন: Approval-এর Details-এ কি যে কেউ অন্যের আবেদন (ছুটির কারণ, টাকার অঙ্ক, ফাইল) দেখতে পারে?**
উত্তর: না। দেখতে পারেন শুধু যিনি চেয়েছেন, ঐ আবেদনের approval chain-এর লোকেরা (আগের, এখনকার বা পরের Layer-এর approver, Supervisor / Head, ad-hoc approver, ছুটির Reliever, Exit clearance-এর approver), Approvals module-ওয়ালা Admin আর Superadmin — server প্রতিবার যাচাই করে (`ApprovalDetailsRoutes.ts`), সংযুক্ত ফাইলেও একই নিয়ম। অন্য কেউ id বদলে চাইলেও 403 পান। **HR Action ও Exit আলাদা নিয়ম:** এগুলো কারও *সম্পর্কে* নেওয়া সিদ্ধান্ত, তাই যাঁর সম্পর্কে তিনি নিজে খুলতে পারেন না (অপেক্ষায় থাকা separation / demotion / increment, বা HR-এর খোলা termination) — শুধু নিজের চাওয়া resignation দেখেন; শুধু Approvals module থাকলে এগুলো খোলে না — HR Action-এ HR Operations, Exit-এ Exit / Offboarding module লাগে (chain-এর লোক ছাড়া); HR Action-এর বেতন ("Now → Becomes") দেখেন শুধু Superadmin, যিনি তুলেছেন, তার approver-রা আর Payroll-এর "See salary amounts" যাঁর আছে, বাকিদের `*****`। টেস্ট: `docs/test-logs/2026-11-12/scripts/details-access-api.mjs`।

**প্রশ্ন: HR কারও termination বা increment নিয়ে ভাবছে — কর্মী কি Details দিয়ে আগেই দেখে ফেলতে পারেন?**
উত্তর: না। HR Action বা HR-এর খোলা Exit যাঁর সম্পর্কে, তিনি সেটা খুললে 403 পান (id বদলে চেষ্টা করলেও)। নিজের resignation আর নিজের অন্য আবেদন আগের মতোই দেখেন।

**প্রশ্ন: PEPM-এ একজন কি অন্যের তোলা MPR entry দেখতে বা বদলাতে পারে?**
উত্তর: একই প্রজেক্টের team-এর হলে হ্যাঁ — যাদের একটা প্রজেক্টের permission দেওয়া, তারা সেই প্রজেক্টের সব entry দেখে ও আগের নিয়মে বদলায় (আগে এক প্রজেক্ট account ভাগ করে যেমন হতো), প্রতিটা সারিতে কে দিয়েছে লেখা থাকে। অন্য প্রজেক্টের entry Self Service-এ দেখা বা বদলানো যায় না; সেটা শুধু Admin Panel → PEPM Reports-এ, Reports module-এর Read / Edit / Delete layer থাকলে (Superadmin সবসময়)। শুধু Admin role যথেষ্ট নয়। প্রজেক্ট তুলে নিলে ঐ প্রজেক্টের entry-র অধিকারও যায়। সব যাচাই server-এ (`EntriesRoutes.ts`, `PepmTeam.ts`)।

**প্রশ্ন: কোনো user বা employee মুছে দিলে কি তার হাজিরা, claim, বেতনের রেকর্ড মুছে যায়?**
উত্তর: না। Employee-র বেতন ও চাকরির রেকর্ড (payroll, salary, advance, HR action, letter, transfer) থাকলে Employee মোছা যায় না (`EmployeeRecordsGuard.ts`)। Login-এর কাজের রেকর্ড (attendance, claim, leave, exit / final settlement, task, target, ডকুমেন্ট, chat ইত্যাদি) থাকলে login মোছা যায় না (`UserRecordsGuard.ts`) — দুটোতেই app বলে কী আছে আর Resigned / Block login করতে বলে, আর database নিজেও আটকায়। শুধু ভুল করে বানানো রেকর্ড-ছাড়া account মোছা যায়। টেস্ট: `docs/test-logs/2026-11-19/scripts/user-delete-guard-api.mjs` (৭টা)।

**প্রশ্ন: বদলির পর কর্মী কি পুরনো প্রজেক্টের PEPM এন্ট্রি দেখতে বা সেখানে Check In করতে পারে?**
উত্তর: Transfer-এ "Also changes"-এর টিক থাকলে effective date-এ পুরনো branch-এর প্রজেক্ট তাঁর PEPM অনুমতি থেকে সরে যায়, আর সেখানে Check In আগের দিনেই শেষ হয় — তাই পারেন না (নিজের দেওয়া এন্ট্রি আর By home project-এ For-এর নিয়ম আলাদা)। টিক তুলে দিলে বা branch কোনো প্রজেক্টের সাথে জোড়া না থাকলে HR-কে হাতে বদলাতে হয়। টেস্ট: `docs/test-logs/2026-11-19/scripts/transfer-access-api.mjs` (১৮টা)।

**প্রশ্ন: Employees module আছে কিন্তু HR Operations নেই — এমন কেউ কি transfer দিয়ে কারও বেতন বদলাতে বা approval এড়িয়ে যেতে পারেন?**
উত্তর: না। Employees → ⇄ এখন HR Operations-এর একই Transfer ফর্ম আর একই HR Action বানায়, তাই Transfer-এর approval steps পার হতেই হয়। বেতনের ঘর তাঁর কাছে দেখায় না, API বর্তমান বেতন পাঠায় না, আর বেতনসহ পাঠালে server 403 দেয়। approval এড়িয়ে সাথে সাথে প্রয়োগ ("Approve & apply now") শুধু Superadmin পারেন। একজনের একটা transfer অপেক্ষায় থাকলে দ্বিতীয়টা বানানো যায় না (409)। দুই module-এর কোনোটা না থাকলে ফর্ম আর তার API 403।

**প্রশ্ন: কর্মী রেকর্ড ছাড়া কি কেউ login বানাতে পারে?**
উত্তর: Users → Add New User থেকে login হয় একজন কর্মীর (Employees-এ আছেন, login নেই; Login ID = Employee ID), নয়তো non-employee কারণ লিখে (auditor, vendor ইত্যাদি) — কারণ account-এ লেখা থাকে। নতুন joiner-এর login আসে Onboarding থেকে, কর্মী রেকর্ডের সাথে। কারণ ছাড়া কর্মীহীন login server ফিরিয়ে দেয়। টেস্ট: `docs/test-logs/2026-11-19/scripts/add-user-rule-api.mjs` (১০টা)।

**প্রশ্ন: নতুন joiner-এর Appointment Letter (বেতনসহ) কে দেখতে পারে?**
উত্তর: যে joiner-এর চিঠি তিনি নিজে (My Onboarding), আর HR Operations-এর onboarding অনুমতি থাকা HR — শুধু নিজের company-র joiner-দের। issue বা cancel করতে `onboarding_create` লাগে। অন্য joiner বা সাধারণ কর্মী পান না (403)। টেস্ট: `docs/test-logs/2026-11-19/scripts/joiner-letter-api.mjs` (২৪টা)।

**প্রশ্ন: সবাইকে দেওয়া একটা প্রজেক্টে (যেমন Central Inventory) কি সবাই সবার entry দেখে?**
উত্তর: প্রজেক্টের Entry sharing-এর ওপর নির্ভর করে (Admin Panel → Projects → Edit)। "Team" হলে হ্যাঁ (আগের মতো)। "Own entries only" হলে প্রত্যেকে শুধু নিজেরটা। "By home project" হলে প্রতিটা entry-তে লেখা থাকে কোন প্রজেক্টের জন্য (For), আর শুধু সেই প্রজেক্টের team ও যে দিয়েছে সে দেখে ও বদলায় — অন্য team তালিকায় পায় না, id দিয়ে খুললেও server 403 দেয়। For শুধু নিজের প্রজেক্টের একটা হতে পারে, server যাচাই করে। এক team-এর Final Submit শুধু তাদের অংশ আটকায়। Reports-এর অনুমতি থাকলে (আর Superadmin) সব দেখা যায়। টেস্ট: `docs/test-logs/2026-11-19/scripts/entry-sharing-api.mjs` (৩৮টা), `entry-sharing-ui.cjs` (২০টা)।

**প্রশ্ন: কারো Budget (PEPM) switch বন্ধ থাকলে সে কি API দিয়ে Budget বা MPR No-র তালিকা পড়তে পারে?**
উত্তর: না (৭ নভেম্বর ২০২৬ থেকে)। আগে menu লুকাত কিন্তু `/api/budgets`, budget item, MPR No, Job-এর তালিকা যেকোনো login করা account পেত — পুরো-অ্যাপ টেস্টে ধরা পড়ে। এখন `requireBudgetRead` শুধু Superadmin, Budget switch চালু, Job Edit, আর PEPM module (Imports, MPR Nos, Reports, Projects) থাকা Admin-কে দেয়; বাকিরা 403। Admin Dashboard-ও এখন শুধু দেওয়া module-এর tile দেখায় ও তার ডাটাই চায়।

**প্রশ্ন: অফিসের সবাই একই internet (একই IP) থেকে আসেন। কয়েকজনের ভুল password-এ কি পুরো অফিস আটকে যাবে? আর কেউ কি আমার ID-তে ইচ্ছে করে ভুল দিয়ে আমাকে আটকে রাখতে পারে?**
উত্তর: যাঁরা আগে এই ফোন / browser থেকে সফলভাবে login করেছেন, তাঁরা আটকাবেন না। সফল login-এর পর ডিভাইসটা ওই account-এর জন্য একটা সই করা token পায় (চেনা ডিভাইস, `LoginGuard.ts`)। পরের login-এ সেটা থাকলে network-এর ৩০-বার আর account-এর ৫-বার লক ওই ডিভাইসে খাটে না; শুধু ডিভাইসের নিজের সীমা (১৫ মিনিটে ১০ বার ভুল)। অচেনা ডিভাইস (নতুন ফোন, অন্য কারো কম্পিউটার) আগের নিয়মেই আটকায়, তাই password অনুমান আগের মতোই কঠিন। Token নকল বা বদলানো যায় না (HMAC), অন্য account-এ কাজ করে না, ১৮০ দিন পরে বা password বদলালে বাতিল হয়।

**প্রশ্ন: কেউ chat-এ disappearing messages চালু করে কথোপকথনের প্রমাণ মুছে ফেলতে পারে কি?**
উত্তর: শুধু তাঁরাই পারেন যাঁদের Superadmin Module Access-এ "Disappearing messages" switch দিয়েছেন — শুরুতে কারোরই নেই। switch ছাড়া অপশনটা দেখায় না, আর server-এ চাইলেও 403 আসে (`ChatRoutes.ts`)। বন্ধ করা সবসময় যায়। কোনো switch না দিলে কোম্পানির সব chat-এর রেকর্ড থাকে।

**প্রশ্ন: কেউ chat দিয়ে বড় video পাঠিয়ে server-এর disk ভরে দিতে পারে কি?**
উত্তর: video পাঠাতে Superadmin-এর দেওয়া Module Access → "Chat: send videos" switch লাগে — শুরুতে কারোরই নেই। switch না থাকলে UI-তে অপশন আসে না, আর server-এ চাইলেও 403 (`VIDEO_NOT_ALLOWED`); ফাইলকে `file` নাম দিয়ে বা অন্য MIME-এ পাঠালেও ফাইলের MIME ও নাম দেখে আটকায়। একটা ফাইল সর্বোচ্চ ৫০ MB। ছবি, নথি ও voice আগের মতো switch ছাড়াই যায়।

**প্রশ্ন: Chat-এ লিংক পাঠিয়ে কেউ আমাদের সার্ভারকে ভেতরের নেটওয়ার্ক বা cloud-এর গোপন ঠিকানায় পাঠাতে পারে কি (SSRF)?**
উত্তর: লিংকের কার্ড বানাতে সার্ভার ঠিকানাটা খোলে বলে এটাই মূল ঝুঁকি, তাই কয়েক স্তরে আটকানো: (১) সুইচ (Module Access → "Chat: link previews") ছাড়া কার্ডই হয় না — শুরুতে কারোরই নেই; (২) শুধু সাধারণ `http`/`https` ও পোর্ট ৮০/৪৪৩; (৩) নিজের `dns.lookup` যা `127.x`, `10.x`, `172.16–31.x`, `192.168.x`, `169.254.x` (cloud metadata), `::1` ইত্যাদি সংযোগের মুহূর্তে ফিরিয়ে দেয় — নাম বদলে ভেতরের ঠিকানায় নিয়ে যাওয়াও (DNS rebinding) আটকায়; (৪) redirect প্রতিবার আবার যাচাই; (৫) ৪ সেকেন্ড ও আকারের সীমা, শুধু HTML ও ছবি। পরীক্ষায় এসব ঠিকানা কখনো খোলা হয়নি প্রমাণিত (`tests/link_preview.test.ts`)। ফল গুলো ডাটাবেসে জমা থাকে, তাই একই লিংক বারবার খোলে না।

**প্রশ্ন: কেউ chat-এ কারো নামে জাল Contact card বা ভুয়া Location পাঠাতে পারে কি?**
উত্তর: Contact card-এর নাম, পদ, ফোন ও ইমেল সার্ভার নিজে কর্মী-রেকর্ড থেকে পড়ে — অনুরোধে অন্য নাম/ফোন পাঠালেও কাজে লাগে না, তাই কার্ড সবসময় রেকর্ডের সঙ্গে মেলে। পাঠাতে আলাদা switch লাগে (শুরুতে কারোরই নেই)। Location-এ অ্যাপ নিজের GPS ঠিকানা পাঠায় (attendance-এর মতোই), আর ফোনে নকল GPS-এর সংকেত আলাদা — তবে Chat-এর Location কার্ড প্রমাণ হিসেবে নয়, শুধু সুবিধার; হাজিরার প্রমাণ আগের মতো Attendance/Check In-এ। এই তিনটা forward করা যায় না, তাই অন্যের পাঠানো কার্ড switch ছাড়া ছড়ায় না।

**প্রশ্ন: Chat-এর Approvals বোতাম দিয়ে কেউ এমন কিছু অনুমোদন করতে পারে কি যা সে আগে পারত না?**
উত্তর: না। বোতামটা আগের approval API-ই ডাকে — `GET /api/my-approvals` শুধু সেই অনুরোধগুলো দেয় যেগুলোর এখনকার ধাপে আপনি approver, আর সিদ্ধান্ত নেওয়ার endpoint নিজেও একই যাচাই করে (ভুল লোক হলে সার্ভার ফিরিয়ে দেয়)। তাই অন্যের approval chat থেকে করা যায় না। টাকা ঠিক করার মতো বাড়তি ইনপুট লাগে এমন ধরন (Bill claim, Asset, Ride…) chat-এ Approve/Reject বোতামই পায় না; সেগুলো পুরো Approve Application পাতায় যায়। বোতামটা দেখা যাবে শুধু Superadmin-এর দেওয়া "Chat: approvals" switch থাকলে।

**প্রশ্ন: অ্যাপ না খুলে lock screen থেকে কল ধরা গেলে ফোন হাতে পাওয়া অন্য কেউ অ্যাপে ঢুকতে পারে কি?**
উত্তর: না। Lock screen-এর উপরে শুধু চলমান কলের পর্দা দেখায় (নাম, সময়, Mute / Speaker / End) — Chat, রিপোর্ট বা অ্যাপের অন্য কিছু সেখান থেকে খোলা যায় না; কল শেষ হলে আবার lock screen। কলটা ফোনে আগে থেকে রাখা sign-in দিয়েই চলে, তাই sign-out করা ফোনে এভাবে কল ধরা যায় না, আর server প্রতিবার session যাচাই করে।

**প্রশ্ন: "Message yourself" (আমার নোট)-এ রাখা জিনিস অন্য কেউ দেখতে পায় কি?**
উত্তর: না। নোট-চ্যাটের একমাত্র সদস্য আপনি নিজে, আর Chat-এর সব পড়া-লেখা সদস্যপদ দেখে সার্ভারে আটকানো হয় — অন্য কর্মী, Admin বা Superadmin কেউ সেটা খুলতে পারেন না। এটা শুধু তাঁদের জন্য যাঁদের Module Access-এ "Chat: message yourself" switch দেওয়া হয়েছে (শুরুতে বন্ধ); switch তুলে নিলে নোট-চ্যাট তালিকা থেকে সরে যায় আর খোলা যায় না, তবে মোছে না।

**প্রশ্ন: Auto reply থেকে কেউ জানতে পারে কি আমি কী ছুটিতে, বা দুটো auto reply একে অন্যকে উত্তর দিতে থাকবে কি?**
উত্তর: না। অন্যজন শুধু আপনার লেখা আর শেষ দিনটা দেখে; ছুটির ধরন বা কারণ কোনো উত্তরে থাকে না। "Away till" শুধু সে-ই দেখে যার সাথে আপনার দুজনের চ্যাট আছে। Auto reply শুধু মানুষের পাঠানো message-এর পর যায়, auto reply-এর পর কখনো না, আর একজনকে ২০ ঘণ্টায় একবার (`ChatAutoReply.ts`)। সুবিধাটা আলাদা switch, শুরুতে সবার বন্ধ।

**প্রশ্ন: Select chats দিয়ে একসাথে অনেক chat clear করলে অন্যদের message কি মুছে যায়?**
উত্তর: না। শুধু নিজের পর্দা থেকে সরে, starred message থাকে, অন্যরা আগের মতোই দেখেন। কাজটা সার্ভার শুধু নিজের সদস্য থাকা chat-এ করে, আর **Chat: select several chats** switch লাগে (`ChatSelectChats.ts`)।

**প্রশ্ন: Export chat দিয়ে কেউ কি অন্যের chat বা মুছে ফেলা message নামিয়ে নিতে পারেন? (২৯ ডিসেম্বর ২০২৬)**
উত্তর: না। যাঁকে Module Access-এ "Chat: export chat" দেওয়া হয়েছে তিনি শুধু নিজে যে chat-এ আছেন সেটাই নিতে পারেন, আর তাতে যা পর্দায় দেখতে পান শুধু তা-ই থাকে। Server প্রতিবার switch ও সদস্যপদ দেখে, আর প্রতিটা export Chat Data → Activity log-এ লেখা থাকে। তবে নামানো ফাইল app-এর নিয়ন্ত্রণের বাইরে, তাই অল্প মানুষকে দিন।

**প্রশ্ন: Chat-এ bold, list এসব আসায় কেউ message-এর ভেতর code বা script চালাতে পারবে কি?**
উত্তর: না। Message শুধু লেখা হিসেবেই জমা থাকে, HTML হিসেবে কখনো দেখানো হয় না; `*bold*`-এর মতো কয়েকটা চিহ্ন app নিজে চিনে সাজায় (`src/lib/chatFormat.ts`)। Code বোতাম শুধু অক্ষরের চেহারা বদলায়, কিছু চালায় না।

**প্রশ্ন: আমার Quick replies অন্য কেউ দেখতে পারে কি? আর Document দিয়ে ছবি পাঠালে বাড়তি কিছু জানা যায় কি?**
উত্তর: Quick replies শুধু আপনার; কোনো পর্দা বা API অন্যেরটা দেখায় না (`ChatQuickReplies.ts`)। Document দিয়ে পাঠানো ছবি হুবহু যায়, তাই ক্যামেরা ছবিতে তোলার সময় বা জায়গা লিখে রাখলে যিনি নামাবেন তিনি তা দেখতে পারেন। জায়গা জানাতে না চাইলে Photos দিয়ে পাঠান বা ফোনের ক্যামেরায় location বন্ধ রাখুন।

**প্রশ্ন: "Message info" দিয়ে কি একজন আরেকজনের message কে কখন পড়ল তা দেখতে পারে?**
উত্তর: না। শুধু নিজের পাঠানো message-এর, আর শুধু যাঁদের Module Access-এ "Chat: message info" দেওয়া (শুরুতে কারোরই নেই); সার্ভার নিজেই যাচাই করে। যিনি read receipt বন্ধ রেখেছেন তাঁর দেখা বা সময় আসে না। পড়ার সময় ৯০ দিনের বেশি রাখা হয় না।

**প্রশ্ন: কেউ read receipt বন্ধ করে "আমি দেখিনি" বলে এড়াতে পারে কি? আর last seen দিয়ে কর্মীদের ওপর নজর রাখা হয় কি?**
উত্তর: Read receipt বন্ধ করা আর last seen লুকানো শুধু তাঁরাই পারেন যাঁদের Superadmin Module Access-এ "Chat: last seen & privacy" switch দিয়েছেন — শুরুতে কারোরই নেই; switch না থাকলে সবকিছু আগের মতো দেখা যায়। বন্ধ করলেও পড়ার রেকর্ড সার্ভারে থাকে (শুধু অন্যদের দেখানো হয় না), তাই প্রয়োজনে রেকর্ড নষ্ট হয় না। উল্টো দিকে, "last seen" দেখানোই হয় না যতক্ষণ না দুজনেরই switch আছে আর কেউ লুকায়নি — প্রতিষ্ঠান চাইলে কাউকেই না দিয়ে এটা বন্ধ রাখতে পারে; Superadmin-সহ কেউ switch-হীন কারো last seen দেখেন না।

**প্রশ্ন: Chat কি end-to-end encrypted? কোম্পানি/Superadmin কি লোকের chat পড়তে পারে? কতদিন রাখা হয়? Unsend করলে কি আসলেই মোছে?**
উত্তর: end-to-end encrypted **নয়**, ইচ্ছাকৃতভাবে — এটা কোম্পানির সিস্টেম, তাই রেকর্ড দেখাতে পারা দরকার (কারণ ও বিকল্প `docs/plans/chat-data-policy.md`-এ); তবে সংযোগ সবসময় HTTPS। অ্যাপে কোনো admin-পর্দা নেই যেখানে অন্যের chat পড়া যায় — প্রতিটা API সদস্য কি না যাচাই করে (শুধু ডাটাবেসে সরাসরি ঢোকার অধিকার যাঁর আছেন তিনি পারেন, তাই সেটা সীমিত রাখতে হবে)। **কতদিন:** এখন মেসেজ বয়সের কারণে নিজে মোছে না; Unsend (৪৮ ঘণ্টার মধ্যে) করলে chat-এর সবার কাছ থেকে লেখা ও ফাইল মুছে যায় (শুধু "This message was deleted" থাকে), কিন্তু audit-এর জন্য একটা কপি **Chat Data → Deleted messages**-এ থাকে (শুরুতে ১ বছর, তারপর নিজে মোছে; শুধু Superadmin, লিখিত কারণ দিয়ে, লগসহ); Edit-এর আগের লেখা ও Disappearing message-এরও তাই; Disappearing চালু থাকলে সময়ে মুছে যায় (শুধু যাঁর switch আছে চালু করতে পারেন); "Delete for me" শুধু ওই জনের কাছে লুকায়। পুরোনো **backup**-এ আগের মেসেজ থেকে যেতে পারে। কতদিন রাখা হবে, export, আর আইনি কারণে সংরক্ষণ-আটকানো (legal hold) — এগুলো এখনও প্রতিষ্ঠানের সিদ্ধান্তের অপেক্ষায়; খসড়া ও সুপারিশ `docs/plans/chat-data-policy.md`-এ।

**প্রশ্ন: কলের মাঝে পাঠানো reaction বা মেসেজ কি জমা থাকে?**
উত্তর: Reaction জমা থাকে না, সার্ভার শুধু অন্যজনের পর্দায় পৌঁছে দেয় (Module Access-এর "Calls: reactions & message" switch থাকলে)। মেসেজ সাধারণ chat মেসেজ হয়েই যায়, তাই chat-এ থাকে।

**প্রশ্ন: কলের মাঝে কাউকে যোগ করলে সে কি আগের দুজনের chat দেখতে পায়?**
উত্তর: না। সে শুধু কলে ঢোকে; chat-এর সদস্য হয় না, নতুন group-ও তৈরি হয় না। যোগ করতে পারে শুধু "Calls: add people" switch থাকা কেউ, আর কে যোগ হলো তা কলের সবাই সাথে সাথে দেখে।

**প্রশ্ন: ফোনের Share তালিকা দিয়ে অন্য কোনো অ্যাপ কি আমাদের chat-এ নিজে থেকে কিছু পাঠাতে পারে?**
উত্তর: না। অন্য অ্যাপ শুধু file বা লেখা হাতে দিতে পারে; কাকে যাবে তা মানুষ বাছে আর Send চাপে। "Chat: share from phone" switch না থাকলে Credence Chat তালিকাতেই আসে না। অন্য অ্যাপ আমাদের অ্যাপের ভেতরের file-এর ঠিকানা দিলে সেটা নেওয়া হয় না।

**প্রশ্ন: ফোন থেকে screen share চালু হলে কেউ কি না জানিয়ে আমার ফোনের পর্দা দেখতে পারে?** (২৩ ডিসেম্বর)

**উত্তর:** না। Share শুধু ফোনের মালিক নিজে call-এর ভেতর থেকে শুরু করতে পারে, আর Android প্রতিবার আলাদা অনুমতি চায়। চলার সময় notification আর Stop বোতাম থাকে, call শেষ হলে নিজে থেকেই বন্ধ হয়। Chat: screen sharing switch বন্ধ থাকলে বোতামটাই আসে না।

**প্রশ্ন: কলে স্ক্রিন শেয়ার কে করতে পারে? সার্ভার কি স্ক্রিনের ছবি দেখে বা রাখে?**
উত্তর: শুধু তাঁরাই যাঁদের Superadmin Module Access-এ "Chat: screen sharing" switch দিয়েছেন (শুরুতে কারোরই নেই), আর শুধু কম্পিউটারের ব্রাউজারে। ছবি কলের অন্যদের কাছে **সরাসরি** যায় — সার্ভার দেখে না, রাখেও না (কোনো রেকর্ডিং নেই)। সীমাবদ্ধতা: সার্ভার ছবির bytes আটকাতে পারে না, শুধু switch-হীনের "শেয়ার করছি" সংকেত ফেলে দেয়; নিষিদ্ধ হলে আরও শক্ত করতে SFU লাগবে (`docs/plans/chat-big-group-calls.md`)। শেয়ার শুরুর আগে ব্রাউজার নিজে জিজ্ঞেস করে কোন পর্দা/জানালা যাবে, আর ওপরে স্পষ্ট "You're sharing your screen" লেখা থাকে।

**প্রশ্ন: Group-এ যে-কেউ @all লিখে সবাইকে ডাকতে পারে? mute করা থাকলেও ফোন বাজে?**
উত্তর: না, শুধু তাঁরাই যাঁদের Superadmin Module Access-এ "Chat: @all in groups" দিয়েছেন (শুরুতে কারোরই নেই)। তাঁদের লেখা @all সবার কাছে notification পাঠায়, **mute করা থাকলেও** — তাই ঘণ্টায় সর্বোচ্চ ১০টা, শুধু group-এ, আর forward করা মেসেজে নয়। অনুমতি সার্ভার মেসেজ রাখার সময় ঠিক করে; switch ছাড়া কেউ হাতে-বানানো ক্লায়েন্ট দিয়ে "@all" লিখলেও সেটা সাধারণ লেখা, কারো ফোন বাজে না।

**প্রশ্ন: একসাথে অনেক মেসেজ বেছে forward করে কেউ অন্যের chat-এর মেসেজ বের করে নিতে পারে?**
উত্তর: না। "Select" শুধু তাঁদের, যাঁদের Superadmin Module Access-এ "Chat: select several messages" দিয়েছেন (শুরুতে কারোরই নেই) — আর সার্ভার নিজেও না-থাকলে ৪০৩ দেয় (শুধু একসাথে পাঠানো এক সেট ছবি সবাই পুরোটা forward করতে পারেন, একটা ছবির মতোই)। প্রতিটি মেসেজের chat-এর সদস্য না হলে forward হয় না, আর যেখানে পাঠাচ্ছেন সেখানে লেখার অধিকার থাকতে হবে; একবারে ২০ মেসেজ × ৫ chat-এর বেশি নয়। Poll / location / contact / মুছে-ফেলা মেসেজ বাদ যায়।

**প্রশ্ন: কে আমার মেসেজে reaction দিল সেটা কি সবাই push-এ জানতে পারে? Chat-কে "শুধু mention" করা যায় কি?**
উত্তর: Reaction push শুধু মেসেজের লেখক পান, আর তা-ও কেবল যদি Superadmin তাঁকে Module Access-এ "Chat: notification options" দেন (শুরুতে কারোরই নেই) — তখনও mute/Mentions-only chat-এ আসে না, আর একই জন একই মেসেজে ১০ মিনিটে একবারের বেশি নয়। "Mentions only" একই switch-এর আওতায়, শুধু group/community-তে, শুধু নিজের notification-এ প্রভাব ফেলে — বাকিরা কিছু দেখে না। Switch তুলে নিলেও কেউ Mentions-only-তে আটকে থাকেন না।

প্রশ্ন: Notification থেকে Reply করলে কি কেউ এমন chat-এ লিখতে পারে যেখানে তার লেখার অনুমতি নেই?
উত্তর: না। Notification-এর Reply app-এর সাধারণ মেসেজ-পাঠানোর API-তেই যায়, তাই সদস্য না হলে, "শুধু admin পাঠাতে পারবে" group-এ, বা Chat বন্ধ থাকলে সার্ভার ৪০৩ দেয় — app-এ টাইপ করে পাঠানোর মতোই। Sign-out করা phone থেকে Reply যায় না (৪০১)। Rich notification কে পাবে সেটাও সার্ভার ঠিক করে: phone বললেই হয় না, Module Access-এ "Chat: notification options" থাকতে হয়।

**প্রশ্ন: Chat bubble অন্য app-এর উপরে ভাসে — অন্য app কি bubble-এর chat পড়তে বা খুলতে পারে?**
উত্তর: না। Bubble-এর জানালা (`ChatBubbleActivity`) app-এর ভেতরের, বাইরে থেকে খোলা যায় না (`exported=false`); Android শুধু আমাদের নিজের notification থেকে সেটা খোলে। জানালায় token পাঠানো হয় না — শুধু chat-এর নম্বর; sign-in app-এর নিজের storage-এ, আর server প্রতিবার দেখে আপনি ওই chat-এর সদস্য কি না। কে bubble পাবেন সেটা Superadmin Module Access-এ "Chat: bubbles" দিয়ে ঠিক করেন (শুরুতে বন্ধ); তারপরও phone-এর settings-এ Bubbles বন্ধ রাখা যায়। Sign-out করলে chat-এর shortcut ও notification মুছে যায়।

**প্রশ্ন: নতুন chat head-এর জন্য app "Display over other apps" চায় — এতে কি app অন্য app-এর পর্দা পড়তে বা ছুঁতে পারে?**
উত্তর: না। এই অনুমতি শুধু নিজের জানালা অন্যদের উপরে আঁকতে দেয় — অন্য app-এর লেখা পড়া বা তাদের হয়ে চাপ দেওয়া এতে হয় না। app নিজে অনুমতিটা চালু করতে পারে না; person নিজে phone-এর settings-এ দেন, যেকোনো সময় বন্ধ করা যায়, আর account-এ "Chat: bubbles" switch না থাকলে head আসেই না। Head থাকা পর্যন্ত "Chat heads are on" notification দেখা যায়; Close, ✕ বা sign-out-এ সব বন্ধ। Chat panel app-এর নিজের domain ছাড়া কিছু খোলে না।

**প্রশ্ন: Chat head-এর পাতা app-কে "কোন chat খোলা" জানায় — এই পথে কি কোনো পাতা app দিয়ে কিছু করিয়ে নিতে পারে?**
উত্তর: না। পথটা একটাই কাজ করে: উপরের head-এর সারিতে সেই chat-এর head বসানো (নাম আর ছবি)। ডাক মানা হয় কেবল panel-এ app-এর নিজের domain-এর পাতা খোলা থাকলে (অন্য link panel-এ খোলেই না); ছবি আনা হয় শুধু app-এর নিজের দুটো ছবির ঠিকানা থেকে, অন্য ঠিকানা দিলে কিছুই আনে না; কোনো ফাইল, অনুমতি বা sign-in এই পথে যায় না।

**প্রশ্ন: Chat head / bubble-এ Download চাপলে ফাইল কোথায় যায়?**
উত্তর: পাতা ফাইলটা app-কে দেয়, app সেটা phone-এ নিজের cache-এ সাময়িকভাবে রাখে (৩০ মিনিট পর মুছে যায়) আর phone-এর Save / Share sheet খোলে — কোথায় রাখবেন বা কাকে পাঠাবেন আপনি বাছেন, app নিজে কোথাও পাঠায় না। শুধু app-এর নিজের server-এর পাতা থেকে এটা মানা হয়, বড়জোর ৫০ MB।

**প্রশ্ন: "Report to HR" ব্যবহার করে কেউ কাউকে মিথ্যে অভিযোগে ফাঁসাতে বা chat-এর ভেতর দেখতে পারে? কে রিপোর্ট দেখে?**
উত্তর: শুধু তাঁরাই report দেন যাঁদের Superadmin "Chat: report a message" দিয়েছেন (শুরুতে কারোরই নেই), ঘণ্টায় ১০টার বেশি নয়। Report দেখতে পান শুধু যাঁদের Admin Panel-এ "Chat Reports" মডিউল দেওয়া (আর Superadmin) — গ্রুপ-অ্যাডমিনরা নয়। তাঁরা দেখেন শুধু report-করা মেসেজ আর তার আগে-পরের ৫টা করে — পুরো chat নয়। প্রতিবার খোলা audit log-এ লেখা হয়। কারো মেসেজ পরে মুছে ফেললেও report-এ যা ছিল তা থাকে (প্রমাণ নষ্ট করা যায় না)। Resolve/Dismiss-এর জন্য আলাদা অনুমতি ও নোট লাগে, আর handled report ১ বছর পর মুছে যায়।

**প্রশ্ন: Group-এর invite link ফাঁস হলে যে-কেউ ঢুকে পড়তে পারে — আটকানোর উপায়?**
উত্তর: Group admin (যাঁকে Superadmin Module Access-এ "Chat: group join controls" দিয়েছেন) link-এর মেয়াদ (১/৭/৩০ দিন) ঠিক করতে পারেন — মেয়াদ গেলে link সবার জন্য অচল; Reset করলে পুরোনোটা আগেই অচল। আর "Approve new members" চালু থাকলে link দিয়ে কেউ সরাসরি ঢোকে না — admin-এর Approve না করা পর্যন্ত অপেক্ষায় থাকে, chat দেখতে পায় না। Decline করা মানুষ ২৪ ঘণ্টা আবার চাইতে পারে না। (পুরোনো group-এর link আগের মতোই কখনো মেয়াদ ছাড়া — admin চাইলে বদলাতে হবে।)

উত্তর: Group admin (যাঁকে Superadmin Module Access-এ "Chat: department / project groups" দিয়েছেন) একটি group-কে বিভাগ বা প্রকল্পের সঙ্গে বাঁধতে পারেন; তখন সেই বিভাগের/প্রকল্পের মানুষ (যাঁদের Chat আছে) আপনা থেকে group-এ আসেন-যান। এতে আগে-থেকে হাতে যোগ করা সদস্য কাটা পড়ে না, আর যিনি নিজে group ছেড়েছেন তাঁকে জোর করে ফেরানো হয় না। কারা group-এ আছেন তা group info-তেই দেখা যায়।

উত্তর: যাঁকে Superadmin Module Access-এ "Chat: AI summary of unread messages" দিয়েছেন, শুধু তিনি unread বার্তার সারাংশ চাইতে পারেন। তখন তাঁর নিজের দেখতে-পাওয়া বার্তাগুলোর শুধু লেখা (সর্বোচ্চ সর্বশেষ ২০০টি) Google Gemini-তে ওই মুহূর্তের জন্য যায় — কারও নাম ছাড়া (P1, P2…), কিছু জমা থাকে না, উত্তর শুধু তিনিই দেখেন। Legal hold-এর chat ও disappearing chat কখনো পাঠানো হয় না। (সেবা বন্ধ/কোটা শেষ থাকলে সারাংশ আসে না, chat আগের মতোই চলে।)

প্রশ্ন: Voice message লেখায় রূপান্তরে কী বাইরে যায়?


উত্তর: যাঁকে Superadmin Module Access-এ "Chat: transcribe voice messages" দিয়েছেন, শুধু তিনি কোনো voice message-এ Transcribe চাপলে সেই **একটি অডিও ফাইল** (বক্তার কণ্ঠ সহ, সর্বোচ্চ ৪ MB) Google Gemini-তে ওই মুহূর্তের জন্য যায় — কারও নাম/ID ছাড়া, কিছু জমা থাকে না, লেখা শুধু অনুরোধকারী দেখেন। Legal hold ও disappearing chat-এর অডিও কখনো যায় না। যে voice message-এ কণ্ঠ আছে, তাই এটা summary-র চেয়ে সংবেদনশীল — switch শুধু যাঁর দরকার তাঁকে দেওয়া উচিত।

প্রশ্ন: Reply thread চালু থাকলে কেউ এমন message দেখতে পায় কি যা chat-এ দেখতে পেত না?


উত্তর: না। Thread আলাদা কোনো তথ্য জমায় না — আগের reply-গুলোই সাজিয়ে দেখায়, আর সার্ভার একই নিয়ম মানে: সদস্য না হলে ৪০৪; "Delete for me", unsent বা মেয়াদ-শেষ message বাদ। Switch না থাকলে thread খোলাও যায় না (৪০৩), "N replies"-ও আসে না।

প্রশ্ন: Chat-এর "Notices" বোতাম কি কাউকে এমন notice দেখায় যা তাঁর জন্য নয়?

উত্তর: না। বোতামটা Notice Board-এর নিজের তালিকাই দেখায় (নতুন কোনো API নেই), যেখানে সার্ভার আগে থেকেই শুধু ওই ব্যক্তির জন্য (প্রাপক বা প্রেরক) notice দেয়। Chat-এ notice-এর কপি, ঘর বা দ্বিতীয় push হয় না; পড়া ও "I have read this"-এর গোনা Notices module-এই থাকে।

প্রশ্ন: Chat-এর Communities অংশ দিয়ে কেউ কি এমন group-এর কথা পড়তে বা তাতে ঢুকতে পারে যেখানে তাঁকে নেওয়া হয়নি?

উত্তর: না। Communities অংশ আলাদা switch (Chat: Communities, শুরুতে বন্ধ) ছাড়া দেখা যায় না আর সার্ভারও ৪০৩ দেয়। Switch থাকলেও শুধু যে community-র তিনি সদস্য, তার group-এর **নাম আর সদস্য-সংখ্যা** দেখেন — কোনো message, সদস্যের নাম বা ছবি নয়। "Join" শুধু সেই community-র নিচের group-এ কাজ করে; group-এ "Approve new members" চালু থাকলে Join নয়, অনুরোধ যায় আর group admin মঞ্জুর না করলে ঢোকা যায় না। যে group community-তে link করা নেই, তাতে এই পথে ঢোকার উপায় নেই। Group admin চাইলে "Approve new members" চালু রেখে community-র যে কাউকে আটকাতে পারেন।



**প্রশ্ন: কেউ chat-এ বড় ফাইল বা অসংখ্য মেসেজ পাঠিয়ে সার্ভার অচল করতে পারে?**
উত্তর: বেশ কিছুটা আটকানো আছে, পুরোটা নয়। ফাইল সার্ভারের মেমোরিতে জমে না (ডিস্কে stream হয়; ৩টা ৪৫ MB একসাথে পাঠালে মেমোরি বাড়ল ২৯ MB), ৫০ MB-র সীমা পড়ার সময়ই খাটে, আর সদস্য না হলে বা সীমা পেরোলে ফাইল পড়াই হয় না। একজন ১০ সেকেন্ডে ৪০টার বেশি মেসেজ বা ১ মিনিটে ১৫টার বেশি ফাইল পাঠাতে পারে না, আর একটা মেসেজ ৪০০০ অক্ষরের বেশি হয় না। সীমা: গোনা প্রতি server process-এর, তাই এটা ভুল বা আটকে-যাওয়া loop ঠেকায়, ইচ্ছাকৃত বড় আক্রমণ নয় — সেটার জন্য nginx/firewall স্তরের সীমা আলাদা লাগে।

**প্রশ্ন: বড় group কলে (৮-এর বেশি) ছবি-শব্দ কোথা দিয়ে যায়, আর স্ক্রিন শেয়ার কে করতে পারে?**
উত্তর: এটা `.env`-এ LiveKit সেট করলেই চালু হয়, না করলে কল আগের মতো (সর্বোচ্চ ৮, peer-to-peer)। চালু থাকলে প্রত্যেকে নিজের ছবি-শব্দ **একবার আমাদের নিজেদের LiveKit সার্ভারে** পাঠায়, সার্ভার অন্যদের কাছে পৌঁছে দেয় — তৃতীয় কোনো কোম্পানির সার্ভারে নয় (যদি না আমরা hosted সেবা বেছে নিই; সেটা আলাদা সিদ্ধান্ত)। কলে কে ঢুকবে তা আগের মতোই আমাদের সার্ভার ঠিক করে; মিডিয়া সার্ভারের টোকেন শুধু ওই একটা কলের ঘরের, ৪ ঘণ্টার। স্ক্রিন শেয়ারের অনুমতি এখানে টোকেনেই থাকে, তাই switch ছাড়া কেউ হাতে-বানানো ক্লায়েন্ট দিয়েও স্ক্রিন পাঠাতে পারে না। কল রেকর্ড হয় না।

**প্রশ্ন: Translate দিলে আমাদের মেসেজ কি Google-এ চলে যায়? কী কী যায়? জমা থাকে কি?**
উত্তর: হ্যাঁ, চাপা **একটা** মেসেজের লেখা অনুবাদের জন্য Gemini-তে (Google) যায় — আর কিছু না: প্রেরকের নাম, chat, আশপাশের মেসেজ যায় না। কোথাও জমা থাকে না (আমাদের ডাটাবেসে অনুবাদ রাখা হয় না, তাই Unsend-এর পরে কিছু বাকি থাকে না)। অনুবাদ শুধু যিনি চেপেছেন তিনি দেখেন। Translate শুধু তাঁরাই পান যাঁদের Superadmin "Chat: translate messages" switch দিয়েছেন — শুরুতে কারোরই নেই। সংবেদনশীল বিষয়ের কথা হয় এমন chat-এ কাদের এটা দেবেন সেটা প্রতিষ্ঠানের সিদ্ধান্ত।

**প্রশ্ন: মুছে ফেলা message কি পরে তদন্তে পাওয়া যায়? কে দেখতে পারেন?**
উত্তর: হ্যাঁ, ২৪ ডিসেম্বর ২০২৬-এর version থেকে যা মোছা বা বদলানো হয়। Superadmin Admin Panel → Chat Data → **Deleted messages**-এ একটা chat বা একজনের কপি দেখতে পারেন, কারণ লিখে; কে কখন কী কারণে দেখেছেন Activity log-এ থাকে। আর কেউ দেখেন না। মেয়াদ শেষে কপি ও ফাইল মুছে যায়; আগে মোছা message ফেরানো যায় না।

**প্রশ্ন: Superadmin কি "Chat Data" দিয়ে সবার chat পড়তে বা চুপচাপ মুছতে পারেন? কেউ কি অজান্তে সব পুরোনো মেসেজ মুছে দিতে পারে?**
উত্তর: পাতাটা শুধু Superadmin-এর, আর সেখানে চলতি মেসেজের লেখা **দেখা যায় না** — শুধু chat-এর নাম ও সদস্য (মোছা message-এর কপি ছাড়া, উপরের প্রশ্ন দেখুন)। বাকি যা করা যায় তা চারটা, প্রতিটার সঙ্গে লিখিত কারণ লাগে আর সব `chat_audit`-এ লগ হয় (কে, কখন, কেন): (১) কতদিন রাখা হবে ঠিক করা — শুরুতে "for ever", কিছু মোছে না; সময় দিলে আগে দেখায় কতগুলো মেসেজ মুছবে আর সেই সংখ্যা নিজে ফেরত নিশ্চিত করতে হয়; (২) কোনো chat-এ Legal hold বসানো (তখন সেখানে কিছু মোছা-বদলানো যায় না); (৩) একটা chat বা একজনের মেসেজ export (কারণ বাধ্যতামূলক, লগে থাকে); (৪) লগ দেখা। একজন Superadmin একাই এসব করতে পারেন — তাই প্রতিষ্ঠানের নিয়ম হওয়া উচিত যে export/hold কার অনুমোদনে হবে (`docs/plans/chat-data-policy.md`), আর লগ নিয়মিত দেখা হবে। Admin বা সাধারণ কর্মী এই পাতা বা API পান না।

**প্রশ্ন: কল চলার সময় অ্যাপ থেকে বের হলে কি অ্যাপ গোপনে মাইক বা ক্যামেরা চালু রাখে?**
উত্তর: শুধু চলমান কলের সময়, আর তখন সবসময় একটা "Call in progress" notification দেখা যায় (`CallService.java`)। Android-ও নিজের মাইক/ক্যামেরা চিহ্ন দেখায়। কল শেষ হলে বা notification-এর Hang up চাপলে service বন্ধ হয়ে যায়। কল ছাড়া এই service কখনো চলে না।

**প্রশ্ন: 360 ERP থেকে CredenceHR-এ password ছাড়া ঢোকা যায় — কেউ কি এটা দিয়ে অন্যের account-এ ঢুকে পড়তে পারে?**
উত্তর: link বানাতে পারে শুধু সেই application-এর (360 ERP বা Superadmin যাকে যোগ করেছেন) সার্ভার, Superadmin-এর দেওয়া তার নিজের App ID ও Secret দিয়ে, HTTPS-এ, আর চাইলে শুধু তার IP থেকে। মানুষ মেলে email আর Employee ID দুটো দিয়েই। link একবারই চলে আর দুই মিনিটের মধ্যে মেয়াদ শেষ হয়। ঢোকার পর password sign-in-এর মতোই সব যাচাই হয় (block, App access, ফোনের সীমা)। প্রতিটা চেষ্টা log-এ থাকে (Active Users → Partner app sign-in)। secret হারালে বা সন্দেহ হলে সেই application-এর "New secret" চাপলে আগেরটা সাথে সাথে অকেজো হয়; "Switched on" বন্ধ বা "Remove" করলে শুধু সেই application বন্ধ হয়, বাকিগুলো নয়।


**প্রশ্ন: Check In/Out দ্রুত করতে ফোন আগের অবস্থান মনে রাখে — তাহলে কি পুরোনো জায়গা থেকে check-in করা যায়?**
উত্তর: না। শেষ অবস্থান (`credence_last_fix`) শুধু map কোথায় খুলবে তা ঠিক করে; Check In / Check Out-এ পাঠানো অবস্থান সবসময় নতুন GPS fix (ফোনের নিজের, সর্বোচ্চ ৩০ সেকেন্ড পুরোনো)। শেষ অবস্থান ১২ ঘণ্টা পর বাদ, logout-এ মুছে যায়, তাই একই ফোনে অন্য কেউ login করলে আগের জনের জায়গা দেখে না। Map-এর ছবি (tile) ফোনে জমা থাকে, কিন্তু তাতে কারও তথ্য নেই।

**প্রশ্ন: Payroll-এর কাজ করেন কিন্তু বেতন দেখার কথা নয় — তিনি কি কোনোভাবে অঙ্ক দেখতে পারেন?**
উত্তর: না, যদি "See salary amounts" টিক না থাকে। অঙ্ক লুকানো হয় সার্ভারে, পাঠানোর আগেই — তাই পর্দা, Excel / PDF, AI Assistant বা সরাসরি API, সব জায়গায় `*****`। তিনি Payroll-এ কিছু বদলাতেও পারেন না, আর HR Operations report-এ Salary কলাম পান না। নিজের payslip তিনি আগের মতোই দেখেন।

**প্রশ্ন: Admin Dashboard থেকে একসাথে অনেক হাজিরা approve করলে কি কেউ এমন কিছু approve করতে পারে যা তাঁর approve করার কথা নয়?**
উত্তর: না। যে সারি তিনি একা approve করতে পারতেন না, সেখানে tick box-ই আসে না; আর "Approve selected" প্রতিটা সারির জন্য আগের একক approve-এর API ডাকে, যা প্রতিবার যাচাই করে — Approval Workflow-এ শুধু যাঁর ধাপ বা Superadmin, workflow-এর বাইরের সংশোধনে Attendance module। কেউ API সরাসরি ডাকলেও 403।

**প্রশ্ন: Data Import দিয়ে কি কোনো employee-কে Superadmin বা Admin-এর login-এর সাথে জুড়ে দেওয়া যায়?**
উত্তর: না। মোছা employee আবার import করলে শুধু এই group-এর সাধারণ (`user`) login-এ, Employee ID হুবহু Login ID হলে, আবার যুক্ত হয় (Employees তালিকা বা Tracking খুললেও একই নিয়মে নিজে থেকে জোড়ে)। email বা নাম মিললে নিজে থেকে নয়, Employees → Unlinked logins-এ মানুষ নিশ্চিত করে। Admin বা Superadmin-এর login ID দিয়ে সারি দিলে আটকায় ("already the Login ID of …")। এমন জোড়া লাগাতে হলে Users থেকে হাতে করতে হয়।

**প্রশ্ন: Management Dashboard দিলে কি সে বেতনের মোট খরচও দেখে?**

উত্তর: না, যদি আলাদা করে "Money" layer টিক না দেওয়া হয়। Dashboard-এর প্রতিটা অংশ (People, Attendance, Money, Approvals, Projects & Targets, Recruitment, Fleet & assets, Calendar) Module Access-এ আলাদা টিক; যেটা নেই server সেই সংখ্যা পাঠায়ই না, AI Assistant-ও বলে না। Money শুধু টিক দিলে।

**প্রশ্ন: কর্মী কি নিজের Login ID (username) বদলে ফেলতে পারেন?**
উত্তর: শুরুতে না — Profile-এ Change Username দেখায় না, আর server-ও (`PUT /api/profile/username`) ফিরিয়ে দেয়। Superadmin চাইলে Admin Panel → Users → Password requests-এ "Let people change their own username" চালু করতে পারেন; তখন বর্তমান password দিয়ে বদলানো যায়। বন্ধ থাকলে দরকারে HR Users থেকে বদলে দেয় (Users module-এর Edit/Add layer লাগে)।

**প্রশ্ন: "Their Branch" দিলে কেউ কি অন্য Branch-এর project-এ হাজিরা দিতে পারবেন?** না। প্রতিটা check in / out আর Correct Attendance-এ server নিজেই কর্মীর Employee record-এর Branch থেকে Project বের করে (`checkInProjectsFor`, `AttendanceProjects.ts`), app-এর পাঠানো project মানে না। Branch-এ Project যুক্ত না থাকলে কোথাও হাজিরা হয় না। এই অপশন শুধু Users module-এর edit_add layer আছে এমন Admin চালু করতে পারেন; কর্মীর Branch বদলানো যায় Employees module থেকে, তাই দুটো আলাদা অনুমতির ভেতরে থাকে।

**প্রশ্ন: Tracking Schedule দিলে কর্মীর ব্যক্তিগত সময়ের location কি কোথাও থেকে যায়?** না। সময়ের বাইরে ফোন কিছু পাঠালেও (যেমন পুরনো APK) server `location_pings`-এ কিছু লেখে না, শুধু জানায় "off schedule" আর পরের শুরু কখন (`EmployeeTrackingRoutes.ts`)। Live Follow আর "Live all"-ও সেই সময় কাউকে follow করে না (`LiveTrackingRoutes.ts`)। নিয়ম বসাতে বা বদলাতে আলাদা layer ("Tracking Schedule", explicit-only) লাগে, আর শুধু নিজের tracking scope-এর লোকদের জন্য। Superadmin-এর নিজের account-এও নিয়ম বসে (Superadmin-এরও সময়ের বাইরে location জমা হয় না), তবে সেটা দেখতে ও বদলাতে পারেন শুধু একজন Superadmin — Department-সীমার Tracking manager তালিকায় Superadmin-কে দেখেন না, বদলাতেও পারেন না।

**প্রশ্ন: Employees-এর নতুন Export দিয়ে কি যে কেউ পুরো কর্মী-তালিকা নামাতে পারবেন?** না। Export আলাদা permission (Employees-এ "Export employees (Excel)", HR Operations-এ একই নামে) — দুটোই explicit-only, Superadmin বা যাঁকে টিক দেওয়া হয় শুধু তিনি; API নিজেও যাচাই করে (`EmployeeHeadcount.ts`)। যাঁর Department সীমা আছে তিনি শুধু সেই Department-এর কর্মী পান। ফাইলে password, login বা ব্যাংক হিসাব থাকে না।

**প্রশ্ন: HR কি Monthly report থেকে যে কারো হাজিরা বদলে দিতে পারেন? চিহ্ন থাকে?** শুধু যাঁর "Edit attendance" layer (explicit-only) আছে, আর নিজের Department সীমার কর্মীদের; কারণ না লিখলে server নেয় না। প্রতিটা বদল `attendance_admin_edits`-এ আগের সময়, নতুন সময়, কারণ, কে, কখন সহ থাকে, আর রিপোর্টে সেদিনের remarks-এ "HR edit: …" দেখায়। বেতন Processed / Paid মাসে বদলানো যায় না। অফিস মেশিনের punch কেউ মুছতে পারে না।

**প্রশ্ন: HR Attendance Report-এ Superadmin-এর নাম খুঁজে পান — তাহলে কি Superadmin-এর account-ও HR দেখতে পান?** না। HR পান শুধু সেই Superadmin-এর হাজিরা, যাঁর login কোনো Employee record-এ যুক্ত (তিনি কর্মচারীও) — report আগেও তাঁর সারি দেখাত, এখন Employee ঘরে খুঁজেও পাওয়া যায় (`GET /api/attendance/report/people`: নাম, Employee ID, Designation, Department; Attendance Reports module ও Department সীমা মেনে)। Superadmin-এর account, access বা login তথ্য Users পাতায় আগের মতোই শুধু Superadmin দেখেন।

**প্রশ্ন: HR কে কার হাজিরা কতবার বদলেছেন, সেটা কেউ দেখতে পারেন? কর্মী জানতে পারেন?** Attendance Reports → Edit Log — সব edit তারিখ, কর্মী, বিভাগ, কে edit করেছেন দিয়ে খোঁজা যায়, Excel / PDF-সহ; সারি চাপলে সেই দিনের সব edit আর অফিস মেশিনের আসল punch। দেখতে আলাদা layer "Edit Log" (explicit-only) লাগে — edit করার অনুমতি থাকলেই হয় না, তাই যিনি বদলান তিনি নিজের কাজের তালিকা লুকাতে বা নিয়ন্ত্রণ করতে পারেন না। ওই পাতার switch চালু করলে প্রতিটা বদলে কর্মী নিজে alert পান (নতুন সময়, কে, কারণ), তাই ভুল বা অন্যায় বদল কর্মীই ধরতে পারেন। Log কোনো পাতা থেকে মোছা যায় না (শুধু Data Cleanup-এ পুরো দিন মুছলে, Trash-এ যায়)।

**প্রশ্ন: ZKTeco মেশিন থেকে হাজিরা মুছে গেলে কি ডাটা হারাবে?** না। প্রতি ৫ মিনিটে punch আমাদের ডাটাবেসে (`zk_attendance_logs`) চলে আসে আর সেখানেই থাকে; মেশিন থেকে মুছলে বা মেশিন নষ্ট হলেও আমাদের কপি থাকে, অ্যাপ নিজে মেশিনের log কখনো মোছে না (`zkSync.ts`)। অ্যাপ থেকে punch থাকা মেশিন মোছাও আটকানো (`OfficeAttendanceRoutes.ts`)। শুধু যে punch এখনো sync হয়নি (মেশিন বন্ধ / network নেই) আর তার আগেই মেশিন থেকে মুছে গেছে, সেটা পাওয়া যাবে না — তাই মেশিনের log পরিষ্কার করার আগে Office Attendance-এ "Sync Now" দিয়ে নিন।

**প্রশ্ন: Excel দিয়ে কেউ কি চুপচাপ কারও বেতনের হিসাব নিজের নম্বরে বদলে দিতে পারে?**
না।
- Payment Accounts import-এর জন্য HR Data Import module আর আলাদা explicit-only layer `import_payment_accounts` দুটোই লাগে। দুটো না থাকলে server 403 দেয়।
- একই Bank / MFS নম্বর আগে থেকে অন্য কর্মীর চালু হিসাবে থাকলে সারিটা ভুল ধরা হয়।
- প্রতিটা বদল `employee_change_log`-এ যায়, আর কর্মী "Salary account changed" alert পান।
- Import history-তে কে, কখন, কোন ফাইল, Add না Replace, আর প্রতিটা সারির ফল থাকে।
- Replace-এ পুরনো হিসাব মোছা হয় না, Off হয়ে থাকে।

**প্রশ্ন: কেউ Excel দিয়ে হাজিরা ঢোকালে পরে কি জানা যাবে কে, কেন?** হ্যাঁ। Attendance import-এ কারণ না লিখলে server import নেয় না; প্রতিটা import `data_import_runs`-এ ফাইলের নাম, কে, কখন, কারণ আর প্রতিটা সারির ফলসহ থাকে, আর হাজিরার remarks-এ "Imported: <কারণ>" লেখা থাকে। HR Data Import → Import history-তে দেখা যায় (শুধু সেই import-এর অনুমতি যাঁর আছে)।

**প্রশ্ন: অন্য project-এর relief guard কি যেকোনো সময় অন্য site-এ হাজিরা দিতে পারেন?** না। Duty Roster → Guard Posts-এ (Guard Posts layer আছে এমন কেউ) তাঁকে নির্দিষ্ট দিনের নির্দিষ্ট shift-এ relief বসালেই কেবল সেই post-এর Project খোলে, আর শুধু shift শুরুর ৩০ মিনিট আগে থেকে শেষের ৩০ মিনিট পর পর্যন্ত। সময়টা server প্রতিটা check-in-এ নিজে হিসাব করে (ফোনের ঘড়ি নয়); relief সরালে সাথে সাথে বন্ধ। location-এর সীমা (radius) আগের মতোই যাচাই হয় (`GuardRoutes.ts` activeReliefDuties, `AttendanceRoutes.ts` getAllowedProjectIds)।

**প্রশ্ন: App updates-এর জন্য ফোন থেকে কী তথ্য যায়? tracking বন্ধ থাকলেও কি location যায়?** শুধু app-এর version (build নম্বর)। location, battery বা অন্য কিছু যায় না; সেগুলো আগের মতোই শুধু tracking চালু থাকলে। তালিকাটা দেখে শুধু Superadmin আর যাঁকে Users-এর "App updates" টিক দেওয়া হয়েছে।

**প্রশ্ন: Merge accounts দিয়ে কেউ কি অন্যের account মুছে নিজের সাথে মিশিয়ে নিতে পারে?** শুধু যাঁকে Superadmin Users-এর "Merge accounts" layer আলাদা করে দিয়েছেন (শুরুতে কারো নেই) — না থাকলে বোতাম দেখায় না, API 403। তাও Superadmin-এর account, নিজের account আর কোনো employee-র সাথে যুক্ত login মুছে দেওয়া যায় না; শুধু employee-ছাড়া (হাতে খোলা) login অন্য login-এ মেশে। আগে "What moves"-এ দেখায় কী সরবে, লাল confirm চায়, আর প্রতিটা merge `user_merge_log`-এ নাম-সময়সহ লেখা থাকে। ফেরানো যায় না, তাই লাইভে আগে backup।

**প্রশ্ন: অন্য department-এর কাউকে নিজের টিমে নিয়ে নিলে কি তিনি অন্য department-এর Head-এর অধীনে চলে যান?** না। টিমে নিলে শুধু প্রথম ধাপ (Supervisor) এই টিমের Supervisor হন; Head of Department-এর ধাপ সবসময় কর্মীর **নিজের** department-এর Head। টিমে কাউকে নেওয়া বা "new joiners" নিয়ম বসানো যায় শুধু Departments-এ edit অনুমতি থাকলে; সার্ভার যাচাই করে প্রতিটা মানুষ এই company-র চালু কর্মী। নিয়ম শুধু নিয়ম বসানোর পরে যোগ দেওয়াদের নেয়, আর হাতে বাদ দেওয়া কাউকে আবার ঢোকায় না।

**প্রশ্ন: Credence Mail-এর folder মুছলে কি ভেতরের mail-ও মুছে যায়?** না। Folder (আর তার sub-folder) মোছার আগে ভেতরের সব mail মেইল সার্ভারে INBOX-এ সরানো হয়, তারপর folder মোছে; লাল confirm-এ সেটা লেখা থাকে। Folder বানানো, সরানো, মোছা যায় শুধু নিজের mailbox-এ আর যাঁর Credence Mail চালু (folder Mail-এরই অংশ, আলাদা সুইচ নেই); Mail Administration থেকে অন্যের mailbox খুললে কিছুই বদলানো যায় না।

**প্রশ্ন: Designations-এ কেউ পদের নাম বদলালে কি অন্য company-র কর্মীরাও বদলে যায়?** হ্যাঁ — তালিকা সব company মিলে একটা (মালিকের সিদ্ধান্ত), তাই "Executive"-কে "Officer" করলে সব company-র Executive-রা Officer হন, OT rate / ছুটির workflow-ও। এটা পারেন শুধু যাঁর Designations module-এ Edit (edit_add) আছে; popup আগে দেখায় কতজন (সব company) আর কোন নিয়ম বদলাবে। পদের code (DSG-…) বদলায় না, তাই code দিয়ে চেনা report / অন্য software ভাঙে না; Service Book-এ পদোন্নতি হিসেবে কিছু লেখা হয় না, Transfer-এর ইতিহাস আগের নামেই থাকে।

**প্রশ্ন: Drop & pick up report-এ কে কতবার গাড়ি ছেড়ে দিয়ে আবার ডেকেছেন — এটা কে দেখতে পারে?** শুধু Vehicle Management module-এর যে account-এ "Drop & pick up report" (`trip_report`) টিক দেওয়া (Superadmin সব পান); টিক ছাড়া Vehicle Management-এর লোকও tab দেখেন না, আর API 403 দেয়। Pick-ups tab-ও তেমনি নিজের টিক (`pickups`)। যাত্রী নিজের ride-এর সব (কখন dropped, কে গাড়ি দিল, release-এর কারণ) Ride Status-এ দেখেন।

**প্রশ্ন: Close short করে কেউ কি MPR-এর Qty চুপচাপ মুছে দিতে পারে?** না। Close short শুধু PEPM Reports-এর `close_short` layer টিক দেওয়া account পারে (Superadmin ছাড়া কেউ নিজে থেকে পায় না), কারণ লিখতেই হয়, আর কে, কবে, কতটা, কেন — সারিতে, Dispatch timeline-এ আর MPR Edit Log-এ থাকে। চাওয়া Qty বা Budget-এর হিসাব বদলায় না, শুধু বাকি অংশ "Set aside"-এ আলাদা থাকে; Budget-এর শেষ তারিখ পর্যন্ত Undo করা যায়।

**প্রশ্ন: সহকর্মী Credence Mail ব্যবহার না করলে তাঁকে পাঠানো mail কোথায় যায় — CredenceHR-এর বাইরে কি চলে যায়?** Default-এ (১৭ নভেম্বর থেকে) mail server (আমাদের নিজের cPanel SMTP) দিয়ে তাঁর নিজের অফিসের mailbox-এ যায় — অন্য কোনো server বা তৃতীয় পক্ষে নয়, আর শুধু Mail Administration-এর "Our domains"-এর ঠিকানায় এই নিয়ম খাটে। যিনি Credence Mail-এ mailbox যুক্ত করে রেখেছেন, Mail চালু ও block নয়, তাঁর কাছে mail আগের মতো শুধু CredenceHR-এর ভেতরে থাকে। Mail Administration-এ ("mail_settings" layer যাঁর আছে) "Keep it inside CredenceHR" বাছলে আগের নিয়মে সবার mail ভেতরে থাকে।

**প্রশ্ন: Employee Tracking-এর "Nearest project" আর "Employees by place" report কে দেখতে পারেন?**

উত্তর: যিনি Employee Tracking খুলতে পারেন (`tracking` module + Read layer) তিনিই — আলাদা অনুমতি নেই। তিনি শুধু তাঁর Tracking সীমার মানুষদের (বাছা Department / কর্মী) কাছের project আর নিজের branch থেকে দূরত্ব দেখেন; project-এর location-এর তালিকাও (`/api/tracking/sites`) একই অনুমতিতে বাঁধা।

**প্রশ্ন: Remote Attendance-এ "Any project" দিলে একজন User কোন কোন project-এ check in করতে পারেন?**

উত্তর: কোম্পানির যেকোনো project-এ — তবে শুধু সেই project-এর location-এর radius-এর ভেতরে দাঁড়িয়ে (server দূরত্ব মাপে)। নির্দিষ্ট project-এ সীমিত রাখতে Module Access-এ "Only these projects" (From / To তারিখসহ) বা "Their Branch" বাছুন।


**প্রশ্ন: Bill Claim-এর নিয়ম "পড়েছি" না দিলে কেউ কি app এড়িয়ে সরাসরি API দিয়ে claim জমা দিতে পারেন?**
না। `POST /api/bill-claims` ও নিজের claim edit-এ server দেখে কর্মী বর্তমান নিয়মের version নিশ্চিত করেছেন কিনা (`hasReadCurrentRules`); না করলে 403 `rules_unread`। নিয়ম বদলালে নতুন version হয়, তাই আবার পড়তে হয়। কে পড়েছেন সেই তালিকা ও reminder শুধু Superadmin বা Bill Claim module-ওয়ালারা দেখেন / পাঠান; কর্মী শুধু নিজের অবস্থা দেখেন।

**প্রশ্ন: Bill Claim Policy দেখতে পারেন এমন সবাই কি "Who has read the rules" (কে নিয়ম পড়েছেন) তালিকাও দেখতে পারেন?**
না, আলাদা অনুমতি লাগে: Bill Claim module-এর layer "Who has read the rules" (`rules_readers`)। যে account-এ Bill Claim-এর layer আলাদা করে save করা নেই, তাতে এটা চালু থাকে; layer save করা থাকলে টিক না দিলে তালিকা ও reminder দুটোই server-এ 403, বোতামও দেখায় না। Superadmin সবসময় পান।

**প্রশ্ন: তৈরি থাকা "Accounts" বা "Audit" template দিলে কি তাঁরা বেতন বদলাতে পারবেন?**
না। দুটোতেই Payroll-এর শুধু "View only" (`payroll_view`) — সব পাতা দেখা যায়, কিছু বদলানো যায় না (`requirePayroll`: বদলাতে `read` লাগে, যেটা এ দুই template-এ নেই)। Accounts পান "Accounts Pay" (টাকা দেওয়া), Audit পান "Audit (after payment)" ও Activity Log। HR template-এ উল্টো — বানানো ও চালানো আছে, কিন্তু HR Director review / Accounts Pay / Audit নেই। মনে রাখবেন: Module Access-এ Payroll হাতে চালু করলে "Payroll" আর "View only" দুটোই নিজে থেকে টিক হয় — Accounts / Audit-কে হাতে দিলে "Payroll" তুলে দিতে হয়; template ব্যবহার করলে এটা ঠিক থাকে।

**প্রশ্ন: প্রজেক্টের Branch Type বদলানোর অনুমতি কার?**
উত্তর: যাঁর Projects (Edit/Add) ও Branches দুটো সেকশনই আছে। Branches না থাকলে UI-তে ঘর দেখা যায় না, আর সরাসরি API-তে `branch_type` / `branch_link` পাঠালেও 403 আসে। ধরন বদলের আগে কত জন কর্মীর ক্যালেন্ডার বদলাবে তা দেখিয়ে নিশ্চিতকরণ চাওয়া হয়।

**প্রশ্ন: ভুল করে প্রজেক্ট বা Branch মুছে ফেললে ইতিহাস হারায় কি?**
উত্তর: না। যে প্রজেক্টে PEPM Entry, হাজিরা, সংশোধন, প্রজেক্ট-অনুমতি, Check In-তালিকা, Guard Post, Site Attendance Team বা Budget Lock কিছু একটা আছে সেটা মোছা যায় না (409), আর যে Branch-এ কর্মী, নতুন-যোগদান আবেদন, Team নিয়ম, অফিস মেশিন বা SIM যুক্ত আছে সেটাও না। অচল জিনিস "Archive" করে লুকানো যায় (ফেরানো যায়), আর ডুপ্লিকেট Branch "Merge" করলে কর্মীরা ইতিহাসসহ আসল Branch-এ যায়।

**প্রশ্ন: চাকরি ছেড়ে দেওয়া বা Inactive করা কর্মীর login দিয়ে কি ঢোকা যায়?**
উত্তর: না। কর্মীর রেকর্ড Inactive হলে বা Job Status Resigned / Terminated / Inactive / Hold / Regain হলে, কোন পথে সেটা করা হয়েছে তা বিচার না করে, তার login সাইন-ইনে 403 পায় ও খোলা সেশন সর্বোচ্চ ৩০ সেকেন্ডে বন্ধ হয়। আবার চালু করলে login ফিরে আসে। Superadmin ও Employee রেকর্ডহীন একাউন্ট এ নিয়মের বাইরে।

**প্রশ্ন: Sidebar-এর লাল সংখ্যা দেখে কি অনুমতি না থাকা module-এর খবর জানা যায়?**
উত্তর: না। সংখ্যা আসে শুধু সেই menu-র যা এই account খুলতে পারে — Admin queue গোনার আগে module ও layer-এর অনুমতি দেখা হয় (Bill Claim-এ Department-সীমাও), আর নিজের জিনিসগুলো (Mail, Chat, Approve…) সেই পাতার API থেকেই একই sign-in দিয়ে আসে, তাই সেখানে যা দেখার অনুমতি নেই, সংখ্যাতেও তা ধরা পড়ে না। শুধু সংখ্যা যায়, কোনো নাম বা বিবরণ নয়।

| প্রশ্ন | উত্তর | অবস্থা |
|---|---|---|
| Payroll-এ HR কি নিজে বেতন হিসাব করে জমা দিতে পারে? | না (১ ডিসেম্বর থেকে)। HR শুধু উপস্থিতি ও ছুটির দিন Accounts-এ পাঠায়; OT / Bonus / Fine, হিসাব আর Submit করে Accounts (`payroll_calculate`)। Salary Adjustment, Loan / Advance আর Bonus-ও শুধু Accounts-এর নিজের layer দিয়ে। Server ও UI দুই জায়গায় আটকানো। | ✅ |
| "See salary amounts" ছাড়া HR কি কারো বেতন দেখতে বা বদলাতে পারে? | না। HR শুধু দিন দেখে ও বদলায় (কারণসহ, ইতিহাসে থাকে); টাকার সব ঘর server-এ `*****`, টাকার কোনো ঘর বদলাতে চাইলে 403। ব্যতিক্রম একটাই: MD-র সইয়ের জন্য print করা কাগজের কপি (মাস MD-র কাছে থাকলে)। ফেরত আসা মাস Accounts আবার হিসাব না মেলালে HR Director-এ যায় না। | ✅ |
| কাউকে "Fixed" (উপস্থিতি-নির্ভর নয়) বা "No late cut" কে করতে পারে? | শুধু Payroll-এর "Payroll" permission-ওয়ালা (HR) আর Superadmin; কারণ লিখতে হয়, কে কবে করলেন থাকে। Accounts দেখতে পারে, বদলাতে পারে না (403)। নিয়মটা server হিসাবের সময়ই লাগায়। | ✅ |
| কর্মীর বেতন (Salary Structure, Pay Grade) কে বসাতে বা বদলাতে পারে? | যাঁর Payroll-এ "Salary Setup — add / change" আর "See salary amounts" দুটোই আছে (Accounts), অথবা পুরোনো ব্যবস্থায় "Payroll" + "See salary amounts"। অঙ্ক না দেখা HR পারে না। Server ও UI দুই জায়গায় আটকানো। | ✅ |
| Bill Claim-এর Claim Report (সব কর্মীর claim, টাকা সহ) কে দেখতে বা নামাতে পারে? | শুধু যাঁর Bill Disbursement-এ "Claim Report (PDF / Excel)" টিক দেওয়া (ডিফল্টে বন্ধ) আর Superadmin। Bill Claim-এ যাঁর বিভাগ সীমা দেওয়া, তিনি শুধু সেই বিভাগের claim পান। Server ও UI দুই জায়গায় আটকানো। | ✅ |
| ছুটির আবেদন কে বাতিল করতে পারে? | HR বা অন্য কেউ না (Cancel ও HR-এর Cancel Leave সরানো, route দুটো 404)। শুধু আবেদনকারী নিজে **Withdraw** করতে পারেন — নিজের আবেদন, শেষ approval-এর আগে, শুরুর তারিখ পার হওয়ার আগে, কারণসহ; মোছা হয় না ("Withdrawn", কে / কখন / কারণ থাকে), দিন ফেরত, approver-এর queue থেকে সরে। Approve হয়ে গেলে কোনো বদল নেই। অপেক্ষায় থাকা আবেদন approver আগের মতো Reject করতে পারেন। | ✅ |
| Timesheet-এর সংশোধন (Timesheet Corrections) কে দেখতে ও approve করতে পারে? | যাঁর Module Access-এ "Timesheet Corrections" টিক দেওয়া (ডিফল্টে বন্ধ) বা Remote Attendance আছে, আর Superadmin। Project-এর বাইরে থেকে দেওয়া In / Out-এর তালিকা দেখায় Remote Attendance পাতায়, শুধু Remote Attendance module যাঁর আছে। Approval chain থাকলে শুধু সেই ধাপের approver। নিজের সংশোধন নিজে approve / reject করা যায় না। Server ও UI দুই জায়গায় আটকানো। | ✅ |
| Accounts কি HR-এর দেওয়া উপস্থিতির দিন বদলে বেতন বাড়াতে-কমাতে পারে? | না। হিসাবের সময় server HR-এর জমা দেওয়া দিন নেয় (`applySubmittedDays`), তৈরি বেতনে দিন বদলাতে HR-এর layer লাগে। ভুল মনে হলে Accounts কারণ লিখে মাসটা HR-এ ফেরত পাঠায়। | ✅ |
| Chat-এ বাছা কিন্তু না-পাঠানো ফাইল (draft) কোথায় থাকে, অন্য কেউ দেখতে পায়? | শুধু সেই ডিভাইসে (IndexedDB), account ও chat অনুযায়ী আলাদা — একই ডিভাইসে অন্য account সেটা দেখায় না; সার্ভারে Send-এর আগে কিছু যায় না। Send / Discard-এ মোছে, ৭ দিন পর নিজে মোছে। পাঠানোর সময় সার্ভারের সব যাচাই আগের মতোই (৯ ডিসেম্বর)। | ✅ |
| Developer Options কে দেখতে পারে, partner-এর secret কোথায় থাকে? | Module Access-এ Developer Options আর আলাদা tick (API Service / API Client) যার আছে — দুটোই explicit-only, module দিলেই কিছু খোলে না; Superadmin সবসময়। UI আর API দুটোই আটকায়। আমাদের দেওয়া secret শুধু hash হিসেবে থাকে (একবারই দেখায়); আমরা যে partner API ডাকি তার secret AES-256-GCM-এ encrypt, শুধু 👁 চাপলে tick থাকা লোক দেখেন, log-এ কখনো যায় না। Partner call শুধু সেই app-এর Base URL-এ, redirect ছাড়া, ১৫ সেকেন্ড ও ১ MB সীমায় (৯ ডিসেম্বর)। | ✅ |
| Partner app কি project-এর ঠিকানা পায়? | শুধু যে app-এ Superadmin `service.projects.list` tick দিয়েছেন, আর শুধু সেই app-এর company-র project: নাম, status, site-এর ঠিকানা আর map pin। এটা কাজের জায়গার ঠিকানা; কর্মীর বাসার ঠিকানা Service API-তে যায় না। |

প্রশ্ন: Live কোড office repo-তে নিজে নিজে যায় — এতে office repo-র token কি ফাঁস হতে পারে?
উত্তর: Token থাকে শুধু GitHub-এর encrypted secret-এ (`OFFICE_REPO_TOKEN`), কোডে বা repo-তে নয়; GitHub run-এর log-এ তা ঢেকে দেয়। Token-টা fine-grained — শুধু office-এর একটা repo-তে কোড লেখার অনুমতি, আর কিছু নয়। Workflow শুধু `deployed-live`-এ push হলে চলে, আর নিজে থেকে force push করে না, তাই office repo-র আলাদা কাজ মুছে যায় না। একবার office branch পুরোটা live দিয়ে বদলানো যায় শুধু হাতে চালিয়ে — আগে তুলনা দেখায়, তারপর `yes` লিখলে ও office branch তখনও ঠিক বলা commit-এ থাকলে তবেই। দরকার হলে GitHub-এ token revoke করলেই সব বন্ধ।

**প্রশ্ন: AI Assistant-কে করা প্রশ্ন কি কোথাও জমা থাকে? কে দেখতে পারে?**
উত্তর: প্রশ্নের লেখা, কে, কখন আর কোন রিপোর্ট চলল — ৯০ দিন, তারপর নিজে থেকে মুছে যায়; Assistant-এর উত্তর জমা হয় না। দেখতে পান শুধু যাঁদের Admin Panel-এ "Assistant Insights" module দেওয়া আর Superadmin, শুধু সক্রিয় কোম্পানির। উদ্দেশ্য: কোন প্রশ্নের উত্তর দিতে পারেনি আর কোন উত্তরে 👎 পড়েছে দেখে Assistant-কে উন্নত করা।

**প্রশ্ন: Assistant দিয়ে কি এমন রিপোর্ট পাওয়া যায় যা পাতায় আমার দেখার অনুমতি নেই?**
উত্তর: না। নতুন "যেকোনো কলামের রিপোর্ট", "একজনের সব তথ্য" আর "দুই মাসের তুলনা" একই রিপোর্টের নিজের API ডাকে আপনার নিজের login দিয়ে — module / layer / Department সীমা না থাকলে "অনুমতি নেই"; Payroll-এর অনুমতি না থাকলে বেতনের কলাম আসে না। HR Operations না থাকলে কারো "সব তথ্য" চাইলে শুধু Directory-তে যা সবাই দেখে তা আসে।

**প্রশ্ন: Insights পাতায় কি Gemini API key দেখা যায়?**
উত্তর: না। শুধু "Key 1", "Key 2" — আজ কতবার ব্যবহার, কতবার quota শেষ, কতক্ষণ বিশ্রামে। Key-এর কোনো অক্ষর পাতা বা API-তে আসে না।

**প্রশ্ন: Assistant যে অনুমতির বাইরে কিছু বলে না, সেটা কীভাবে নিশ্চিত — শুধু একবার পরীক্ষা করে?**
উত্তর: না, commit-এর বার্তায় `[qa]` দিলেই চলে (payroll, permission-এর মতো বদলে আর live-এর আগে)। QA tests workflow-এ (`assistant-local`, `assistant-gemini`) একজন সাধারণ কর্মী, একজন HR admin আর একজন Superadmin প্রত্যেকে ~২৫০টা প্রশ্ন করেন — local engine-এ আর Gemini-র জায়গায় একটা stub-এ। Suite ব্যর্থ হয় যদি: অনুমতি ছাড়া কোনো উত্তর আসে, কর্মী বা HR অন্যের বেতন দেখেন (সব সংখ্যা-রূপে খোঁজা হয়), কর্মী অন্যের ছুটির কারণ দেখেন, Gemini-কে এমন টুল দেওয়া হয় যা ওই account চালাতে পারে না, বা Google-এ device IP, Gemini key, password hash বা login token যায়। ৭ ডিসেম্বরের ফল: দুই mode-এ ৭৫০টা যাচাই সব ঠিক। আসল Google Gemini দিয়ে এই পরীক্ষা হয় না — শুধু stub দিয়ে।

**প্রশ্ন: "Inventory-র cluster head কতজন" বা "কার supervisor নেই" — Assistant কি যে কাউকে এই তালিকা দেবে?**
উত্তর: না। তালিকাটা HR Operations-এর Report Builder থেকে আসে প্রশ্নকারীর নিজের login দিয়ে — HR Operations module না থাকলে "অনুমতি নেই", Department সীমা থাকলে শুধু সেই department-এর কর্মী। প্রশ্ন বোঝার জন্য server শুধু পদবি, department আর branch-এর নামগুলো পড়ে (কোনো ব্যক্তিগত তথ্য নয়), আর এগুলো Gemini-তে পাঠায় না — এই প্রশ্ন Gemini ছাড়াই উত্তর হয়।

**প্রশ্ন: "Accounts department-এর অক্টোবর থেকে আজকের হাজিরা" — Assistant কি যে কাউকে দেবে? আর বড় department-এ এক বছর চাইলে server কি আটকে যাবে?**
উত্তর: না, আর না। হিসাবটা Monthly Attendance Report → Date Wise-এর API থেকে আসে প্রশ্নকারীর নিজের login দিয়ে — Attendance Reports module না থাকলে "অনুমতি নেই", Department সীমা থাকলে শুধু সেই department। এক প্রশ্নে সর্বোচ্চ এক বছর; server মাসে মাসে নিয়ে গুনে ফেলে, পুরো দৈনিক তালিকা memory-তে রাখে না — dev database-এ ১৫৮৭ জন × ১২৯ দিন ৫ সেকেন্ডে আসে। হাতে Date Wise এখন ৯২ দিন পর্যন্ত নেয়।

**প্রশ্ন: Assistant অনুমতি না থাকায় ফিরিয়ে দিলে সেটা কি কোথাও দেখা যায়?**
উত্তর: হ্যাঁ। Local engine-এর "অনুমতি নেই" উত্তরও এখন প্রশ্নের হিসাবে `no_access` লেখা হয় (আগে "answered" লেখা হতো), তাই Assistant Insights-এ কে কী চেয়ে পাননি দেখা যায়।

**প্রশ্ন: Assistant-কে "আমার payslip" বা "Rahim-এর payslip" জিজ্ঞেস করলে কী হয়?**
উত্তর: শুধু নিজের payslip — আর তাও শুধু যাঁর account-এ My Payslip চালু। Assistant একই পাতার API ডাকে, যেটা login থেকেই মানুষ ঠিক করে, তাই অন্যের নাম দিলেও নিজেরটাই আসে। প্রকাশ না হওয়া বা hold-এ থাকা মাস আসে না।

**প্রশ্ন: Assistant দিয়ে কে online বা কার কোন access আছে জানা যায়?**
উত্তর: কার কোন module আছে — শুধু যাঁর Users module আছে, আর তিনি Superadmin-এর account দেখেন না। কে online আর সিস্টেমের অবস্থা — শুধু Superadmin। online তালিকায় নাম, app না website আর device আসে; IP address বা login Google-এ পাঠানো হয় না।

**প্রশ্ন: Settle হওয়া Exit-এর হিসাব (কত টাকা, কবে) কারা দেখতে পারেন?** Exit / Offboarding module যাঁর আছে এবং যাঁর "Exit Report" layer আছে (layer save না থাকলে নিজে থেকেই থাকে; save করা থাকলে টিক দিতে হয়) — server-এ module আর layer দুটোই দেখা হয়। শুধু নিজের company-র কর্মী। HR Operations-এর Ready Reports-এর "Left / settled" preset-এ শুধু তারিখ ও পদ, টাকা নেই। Admin Dashboard-এর "Exits settled this month" শুধু একটা সংখ্যা, Exit / Offboarding module থাকলেই দেখা যায়।

**প্রশ্ন: Chat-এ ছবির ছোট কপি কে বদলাতে পারে? কেউ কি অন্য কারো ছবির জায়গায় অন্য ছবি দেখাতে পারে?** না। ছোট কপি পাঠাতে পারেন শুধু যিনি ছবিটা পাঠিয়েছেন, একবারই, আর server শুধু আসল JPEG নেয় (৩০০ KB পর্যন্ত; ১৫ ডিসেম্বরের আগে ২০০ KB)। দেখতে পারেন শুধু সেই chat-এর সদস্যরা — পুরো ছবির মতোই। ছবি মুছলে বা unsend করলে ছোট কপিও মোছে।

**প্রশ্ন: Audit-এর লোককে কি শুধু Claim Report দেখতে দেওয়া যায়, যাতে তিনি টাকা দিতে বা বিল বদলাতে না পারেন?** হ্যাঁ। Bill Disbursement-এ শুধু "Claim Report (PDF / Excel)" টিক দিন, "Disbursement — pay / undo" টিক তুলে দিন। তখন তিনি শুধু Claim Report পান। Disburse / Undo আর বিলের তালিকা server-এও 403।

**প্রশ্ন: Bill Claim কি শুধু দেখার জন্য দেওয়া যায়?** হ্যাঁ। "Bill Claim" টিক রেখে "Edit bills / items / claims" আর "Delete bills / items / claims" তুলে দিন। নতুন কাউকে দিলে এ দুটো নিজে থেকে টিক থাকে না। Server ও UI দুই জায়গাতেই আটকানো।

**প্রশ্ন: Chat-এ কেউ অন্যের পাঠানো ছবিতে দাগ দিলে কি আসল ছবি বদলে যায়?** না। ঘোরানো আর দাগ শুধু নিজের পর্দায় হয়। "Send in this chat" চাপলে দাগ দেওয়া ছবিটা আলাদা নতুন ছবি হয়ে যায়, আসলটা যেমন ছিল তেমন থাকে। পাঠানো যায় শুধু যেখানে তিনি এমনিতেই ছবি পাঠাতে পারেন। আলাদা কোনো অনুমতি নেই, ছবি দেখতে পারলেই এটা করা যায়।

**প্রশ্ন: Payroll-এ MD-র অনুমোদন ছাড়া কি টাকা দেওয়া যায়?** নতুন ক্রমে (৮ ডিসেম্বর থেকে শুরু হওয়া মাস) না। Accounts হিসাব করে "Send to MD for approval" দেয়। তারপর দুটোর একটা হলে তবেই "Disburse" খোলে, আর server-ও আগে আটকায়:
- যাঁর "MD approval (with amounts)" layer আছে তিনি app-এ Approve দেন, অথবা
- Accounts MD-র সই করা salary sheet attach করে।

যিনি MD-র কাছে পাঠিয়েছেন তিনি নিজে অনুমোদন দিতে পারেন না। এই layer নিজে থেকে কারও থাকে না, Module Access-এ টিক দিতে হয়, সাথে "See salary amounts" আর "View only"।

**প্রশ্ন: HR Director আর MD কি আগে উপস্থিতির দিন দেখেন?** হ্যাঁ। নতুন ক্রমে HR দিন পাঠায় HR Director-এর কাছে, তারপর কাগজে MD-র কাছে। এই সময় কোনো টাকা দেখানো হয় না, আর Accounts তখন হিসাব করতে পারে না। MD দিন বদলালে HR তা ঠিক করে Accounts-এ পাঠায়।

**প্রশ্ন: Sign in-এর location কি এখন কম নির্ভুল?** হতে পারে। ঘরের ভেতরে GPS না পেলে ফোনের network বা শেষ জানা location (১০ মিনিট পর্যন্ত পুরনো) নেওয়া হয়, যাতে Location চালু থাকা কর্মী আটকে না যান। এটা শুধু শেষ login-এর জায়গা দেখানোর জন্য; হাজিরার Check In / Out-এর location-এর নিয়ম আগের মতোই কড়া।

**প্রশ্ন: অন্য application কি CredenceHR-এর কর্মীদের তথ্য নিতে পারে?** শুধু Superadmin যে application-কে App ID / Secret দিয়েছেন আর Admin Panel → Active Users-এ যে তালিকার tick দিয়েছেন, শুধু সেটুকু, শুধু সেই application-এর company-র, আর শুধু তার server-এর IP থেকে (IP তালিকা বসানো থাকলে)। যায় নাম, Employee ID, অফিসের email, Contact No., status, joining date, department / branch / designation — বেতন, NID, ঠিকানা, ব্যক্তিগত নম্বর কখনো নয়। প্রতিটা call log-এ থাকে; Secret ফাঁস হলে "New secret" চাপলেই পুরনোটা সাথে সাথে বন্ধ।

**প্রশ্ন: Employee ID দিয়ে sign-in কি নতুন কোনো পথ খোলে?**
না। আগেও Login ID = Employee ID ছিল; শুধু যে কয়েকজনের username আলাদা (যেমন `abid`), তাঁদের Employee ID এখন সেই কর্মীর সাথে যুক্ত login-এ নিয়ে যায়। Password লাগে আগের মতোই, ৫ ভুলে লক-আউট একই, Employee ID দুবার থাকতে পারে না, একাধিক মিললে কিছুই মেলে না, আর Forgot password-এর উত্তর আগের মতোই সবসময় এক (কোন account আছে বোঝা যায় না)। (`EmployeeLoginId.ts` → `loginForEmployeeId`, `AuthRoutes.ts`, `PasswordResetRoutes.ts`)


**প্রশ্ন: Chat-এর camera কি লুকিয়ে ছবি বা শব্দ নিতে পারে?**
না। Camera শুধু Camera বোতাম চাপলে খোলে, browser/phone-এর permission লাগে, আর বন্ধ করলে camera ও mic দুটোই থামে। Mic শুধু video রেকর্ডের সময় চাওয়া হয়। তোলা ছবি বা video Send না চাপা পর্যন্ত কোথাও যায় না; video পাঠাতে আগের মতোই `can_send_chat_video` switch লাগে, server-ও যাচাই করে।

**প্রশ্ন: Employee Directory-তে কি কারো ব্যক্তিগত ফোন নম্বর দেখা যায়?**
না। Directory দেখায় অফিসের Contact No. আর অফিসের Extension No.। Personal Contact-এর Telephone আগে "Ext" নামে দেখাত; ১৩ ডিসেম্বর থেকে সেটা আর Directory-র API-তেই আসে না। Extension বদলাতে Employees module লাগে।

**প্রশ্ন: Manage Extension-এ কে কী করতে পারে, আর বদলের রেকর্ড থাকে কি?**
Manage Extension-এর PDF / Excel export কি আলাদা অনুমতি চায়? না — View যার আছে সে যে তালিকা দেখে, export-এ শুধু সেটাই যায় (অন্য কোম্পানির কেউ নয়, ব্যক্তিগত ফোন নয়)। Users → Module Access-এ Manage Extension-এর চারটা আলাদা টিক: View, Add, Edit / Update, Delete। Add / Edit / Delete নিজে থেকে কারো চালু হয় না, টিক দিতে হয়; যার টিক নেই তার বোতাম দেখায় না আর server-ও ৪০৩ দেয়। প্রতিটা যোগ / বদল / মোছা কে কখন করল, আগে-পরে কী ছিল — `extension_change_log`-এ থাকে, পাতার "Last changed" থেকে দেখা যায়। Employees → Edit বা Data Import দিয়ে extension বদলালেও একই ইতিহাসে ওঠে, পাশে লেখা থাকে কোথা থেকে।

**প্রশ্ন: Manage Extension-এর "Office numbers" (Reception, Kitchen…) কে দেখতে আর বদলাতে পারে?**
এগুলো কোনো কর্মীর নম্বর নয়, অফিসের। Module Access-এ দুটো আলাদা টিক: "Office numbers — View" আর "Office numbers — Add / Edit / Delete"। বদলানোর টিক নিজে থেকে কারো চালু হয় না; যার নেই তার বোতাম দেখায় না, server-ও 403 দেয়। View টিক না থাকলে পাতায় অংশটা দেখায় না আর PDF / Excel-এ যায় না। প্রতিটা কোম্পানির নম্বর আলাদা — অন্য কোম্পানির নম্বর দেখা যায় না। প্রতিটা যোগ / বদল / মোছা কে কখন করল, আগে-পরে কী — `office_extension_log`-এ থাকে।

**প্রশ্ন: Employee Directory-র "Extension numbers" তালিকা কে দেখতে পারে?**
Module Access-এ যার "Extension numbers" switch চালু, আর Superadmin। শুরুতে সবার বন্ধ; বন্ধ থাকলে বোতাম দেখায় না, server-ও 403 দেয়। তালিকা শুধু পড়ার, PDF-এ সেই তালিকাই যায়। প্রত্যেকের নিজের extension Directory-র কার্ডে আগের মতোই সবাই দেখে।

**প্রশ্ন: Attendance Date Wise-এর "Employee wise"-এ কি সবাই কর্মীদের Break Time দেখতে পায়?**
না। Report খুলতে আগের মতোই Attendance Reports module আর নিজের Department সীমা লাগে। Break Time কলাম আসে শুধু যার Break Time module-এর View (read) অনুমতি আছে; না থাকলে server break-এর তথ্য পাঠায়ই না, কলামটাও থাকে না।



**প্রশ্ন: Chat-এর "Search by date" দিয়ে কি অন্যের chat-এর message দেখা যায়?**
না। তারিখে যাওয়ার API (`/api/chat/rooms/:id/on-date`) শুধু ওই chat-এর সদস্যকে উত্তর দেয়, অন্যদের 403। উত্তরে থাকে শুধু ওই দিনের প্রথম message-এর id আর সময়; message-টা দেখায় chat নিজে, আগের নিয়মে। নিজে মুছে ফেলা, "Delete for me" আর মেয়াদ-শেষ message কখনো আসে না।


**প্রশ্ন: নতুন user তৈরি হলে কি তাঁর location track হওয়া শুরু হয়?**
হ্যাঁ, ১৭ ডিসেম্বর থেকে নতুন account-এ "Live location tracking" switch শুরু থেকেই চালু (HR-এর সিদ্ধান্ত), সাথে Remote Attendance, Fingerprint, Timesheet, Update check-out ও Break Time। ফোন location পাঠায় শুধু কর্মী ফোনে অনুমতি দিলে; সেটা দেখতে পারেন শুধু যাঁর Tracking module আছে। Module Access থেকে যেকোনো account-এ বন্ধ করা যায়। পুরনো account-এ কিছু বদলায়নি। অন্যদের login-এর জায়গা দেখার অনুমতি ("Login location দেখা") ডিফল্টে দেওয়া হয় না।

**প্রশ্ন: ছুটির Balance Snapshot কারা দেখতে বা নিতে পারে?**
দেখতে পারেন শুধু যাঁদের Leave Manage-এ সবার ব্যালেন্স দেখার অনুমতি আছে — এটা একই তথ্য, অতীতের একটা সময়ের। হাতে নতুন snapshot নিতে পারেন শুধু যাঁদের "Apply Now"-এর অনুমতি (workflow_manage) আছে; অন্যদের বোতাম দেখায় না, server-ও আটকায়। Snapshot কিছু বদলায় না, শুধু কপি রাখে; এক কোম্পানি group-এর snapshot অন্য group দেখে না।

**প্রশ্ন: HR কি যেকোনো কর্মীর নামে ছুটি নিয়ে নিতে পারে (Leave on Behalf)?**
শুধু যাঁদের Leave Manage-এ "Leave on Behalf: Apply" টিক দেওয়া আছে, আর শুধু তাঁদের company-র কর্মীর জন্য। আবেদনে লেখা থাকে কে জমা দিয়েছেন, কর্মী নিজের তালিকায় সেটা দেখেন, আর সাধারণত approver-দের অনুমোদন লাগে। সরাসরি Approved রাখতে আলাদা টিক ("Record approved") লাগে, সাথে কর্মীর সই করা চিঠি আর সইকারীর নাম — HR নিজেকে সইকারী দিতে পারেন না।

**প্রশ্ন: Leave Manage-এর নতুন Reports (Leave Balance, Leave Analysis, Leave Summary, Approver History) কারা দেখতে পারে?**
শুধু যাঁদের Leave Manage আছে **এবং** Module Access → Leave Manage-এ সেই report-এর টিক দেওয়া আছে — প্রতিটা report আলাদা টিক। আগে থেকে Leave Manage আছে এমন কেউ টিক ছাড়া পান না; টিক না থাকলে Reports ভাগ দেখায় না আর server-ও ৪০৩ দেয়। Superadmin সব পান। Report শুধু পড়ে, কিছু বদলায় না, আর নিজের কোম্পানির কর্মীদেরই দেখায়।

**প্রশ্ন: Chat-এ ছবি এডিট করলে আসল ছবি কি server-এ যায়?**
না। আঁকা, লেখা, blur, crop — সব ব্যবহারকারীর ফোন / কম্পিউটারেই হয়; Send-এ শুধু এডিট করা ছবিটা যায়। Blur করা অংশ পাঠানো ছবিতে পড়া যায় না। সুবিধাটা Module Access-এর "Chat: edit photos before sending" টিক যাঁর আছে শুধু তাঁর (শুরুতে কারো নেই); টিক দিতে Module Access দেওয়ার অধিকার লাগে।

**প্রশ্ন: Chat-এ video-র preview ছবি কে দেখতে পায়?** (২৩ ডিসেম্বর)

**উত্তর:** শুধু ওই chat-এর সদস্যরা, video-র মতোই। ছবিটা পাঠানো মানুষের নিজের device-এ তৈরি হয়, বাইরের কোনো service-এ video যায় না, আর অন্য কেউ সেটা বদলাতে পারে না।

**প্রশ্ন: Chat-এ PDF-এর প্রথম পাতার ছবি কে দেখতে পায়, কোথায় তৈরি হয়?**
প্রথম পাতার ছবি পাঠানো মানুষের নিজের device-এ তৈরি হয়ে server-এ যায়, আর দেখতে পায় শুধু সেই chat-এর সদস্যরা — PDF-টা যারা আগেই খুলতে পারত তারাই। অন্য কেউ কোনো message-এর ছবি বদলাতে পারে না; শুধু পাঠানো মানুষ, একবার।


**প্রশ্ন: Chat-এ reply দিয়ে কি অন্যের chat-এর মেসেজ পড়া যেত?**
২০ ডিসেম্বরের আগে API সরাসরি ব্যবহার করে যেত: অন্য chat-এর message id দিয়ে নিজের chat-এ reply পাঠালে উত্তরে সেই message-এর লেখা আর পাঠানোর জনের নাম আসত (ফাইল নয়)। App-এর বোতাম দিয়ে এটা হতো না। এখন server quote করা message একই chat-এর কি না দেখে — না হলে quote বাদ দেয়, আর দেখানোর সময়ও শুধু একই chat-এর quote জোড়ে।

**প্রশ্ন: "Reply privately" দিয়ে কি group-এর বাইরের কাউকে group-এর মেসেজ দেখানো যায়?**
না। Group-এর মেসেজ one-to-one chat-এ quote হয় শুধু যখন সেই one-to-one chat-এর দুজনেই group-এর সদস্য; না হলে server quote বাদ দেয়। আর কেউ group-এর মেসেজ অন্যকে দেখাতে চাইলে সেটা Forward — যার নিজের নিয়ম আছে।

**প্রশ্ন: Group info-তে কারও নামে চাপলে কী তথ্য দেখা যায়, কারা দেখতে পারে?**
নাম, About, Employee ID, পদ, Department, Branch, অফিসের phone, extension ও email, আর দুজনের common group — one-to-one chat-এর Contact info-তে যা থাকে তা-ই; ব্যক্তিগত mobile নয়। দেখতে পারেন শুধু একই group-এর সদস্য, আর যাঁর Module Access-এ "Chat: message a group member" টিক আছে। Server নিজে সদস্যপদ যাচাই করে।

**প্রশ্ন: Android-এর নতুন launcher "দরজা" (`MainActivity`) দিয়ে কি অন্য app আমাদের app-কে কিছু করাতে পারে?**
না, আগের চেয়ে বেশি কিছু নয়। দরজাটা আগের মতোই exported (home-screen icon-এর জন্য লাগে), নিজে কিছু দেখায় না, শুধু আসা intent হুবহু `AppActivity`-কে দিয়ে বন্ধ হয়। "কোন icon" (`EXTRA_LAUNCH`) সে বসায় শুধু launcher থেকে এলে; অন্য কোথাও থেকে আসা intent-এ ঐ মান থাকলে মুছে দেয়। কেউ সরাসরি `AppActivity`-কে "chat" পাঠালেও সর্বোচ্চ Chat পর্দা খোলে — তাও শুধু যাঁর login আর Chat চালু; সব তথ্য আগের মতো server-এর permission দিয়েই আসে।

**প্রশ্ন: Employees-এর HR কি কারও team বদলে আবেদন অন্য Supervisor-এর কাছে পাঠাতে পারেন?**
উত্তর: শুধু Employees module দিয়ে পারেন না। Edit → Supervisor-এ team শুধু দেখা যায় (🔒)। বদলাতে Departments module আর তার "Edit / Add" layer লাগে, যা Departments page-এ team বানাতেও লাগে। API (`PUT /api/employees/:id/team`, আর নতুন কর্মী যোগের `team_id`) একই অনুমতি দেখে, না থাকলে 403 দেয়। login নেই বা চালু নয় এমন কর্মীর team বদলায় না। বন্ধ team-ও বাছা যায় না (`DepartmentTeams.ts`)।

**প্রশ্ন: Employees-এর HR কি কারও Check In করার project বদলাতে পারেন?**
উত্তর: শুধু Employees module দিয়ে পারেন না, শুধু দেখতে পারেন (Edit → Check-in-এ 🔒)। বদলাতে Users module-এর "Edit / Add" অনুমতি লাগে, Module Access-এর মতোই। API-ও একই অনুমতি দেখে, না থাকলে 403 দেয়। একজন Admin অন্য Admin বা Superadmin-এর project বদলাতে পারেন না (`AttendanceProjects.ts`)। ব্যতিক্রম একটাই (৩০ ডিসেম্বর): নতুন কর্মী যোগ করার সময় তাঁর check-in জায়গা যোগকারীই বাছেন, কারণ ওটা ছাড়া যোগ হয় না।

**প্রশ্ন: পুরোনো তারিখে ছুটির আবেদন করে কি কেউ নতুন বছরের ব্যালেন্স বাঁচাতে বা বাড়াতে পারেন?**
উত্তর: না। দিন কোন Leave Year-এর, server নিজে ঠিক করে। পুরোনো বছরের দিন সেই বছরে যা বাকি ছিল তা থেকেই কাটে, শেষ হলে আবেদন আটকায়। সেই বাকি থেকে নতুন বছরে আসা (carry-forward) দিনও সঙ্গে কমে। আগে ভুল বছর থেকে কাটা দিন ঠিক করতে Leave Manage-এর আলাদা টিক লাগে, শুরুতে Superadmin ছাড়া কারও নেই।

**প্রশ্ন: ছুটির আবেদনে দেওয়া prescription কারা দেখতে পারেন?**
উত্তর: আবেদনকারী নিজে, ঐ আবেদনের approver, আর Superadmin / Approvals / Leave Applications module-এর HR। Reliever আবেদন দেখেন, কিন্তু file নয়। অন্য কেউ link জানলেও server 403 বা 404 দেয়।

**প্রশ্ন: Chat-এ "APPROVED" sticker পাঠালে কি কোনো আবেদন অনুমোদন হয়ে যায়?**
উত্তর: না, sticker শুধু একটা ছবি। অনুমোদন হয় শুধু Approvals থেকে, approver নিজের account দিয়ে করলে। Sticker কে রাখবেন সেটা আলাদা অনুমতি (**Manage stickers**); ভুল বোঝার ভয় থাকলে Admin Panel → Chat Reports → Stickers থেকে ওটা বন্ধ করা যায়।

**Employees-এর account কি Contact No. বদলে অন্যের SIM নিয়ে নিতে পারে?**

উত্তর: না। শুধু stock-এ থাকা (কাউকে না দেওয়া) চালু SIM যুক্ত হয়। অন্যের SIM সরাতে Mobile Bill module লাগে, আর প্রতিটা বদল SIM-এর activity log-এ থাকে (`SimContactLink.ts`)। Stock-এর নম্বরগুলোর তালিকা দেখতে আলাদা টিক লাগে (Employees → "Pick Contact No. from SIM stock")।

**প্রশ্ন: Job Base বদলালে Casual নিজে থেকে বদলায় — এতে কি Employees-এর যে কেউ কারও ছুটি বাড়াতে পারে? (২৭ ডিসেম্বর ২০২৬)**
উত্তর: না। যিনি Job Base বদলাতে পারেন তিনি দিনের সংখ্যা বাছতে পারেন না; server Leave Manage-এর Joiner & Probation নিয়ম থেকে হিসাব করে, আর একই Save বারবার করলে আবার যোগ হয় না। কত দিন বদলাল তা শুধু "Joiner & Probation Rules" টিক থাকা account-কে দেখায়। পুরোনো গরমিলের তালিকা আর Fix-ও একই টিকের পেছনে, API-তেও আটকানো। প্রতিটি বদল কর্মীর change history-তে থাকে।

**প্রশ্ন: Employee profile-এর email বদলালে কি Forgot password-এর code নতুন email-এ চলে যায়? (২৮ ডিসেম্বর ২০২৬)**
উত্তর: না। Code শুধু login account-এর নিজের email-এ যায়। Users → Change Login ID খুললে, login-এ email না থাকলে, profile-এর email ঘরে বসানো থাকে, কিন্তু Users-এর `edit_add` অনুমতি থাকা কেউ Save চাপলে তবেই login-এ বসে। অন্য login-এ থাকা email server নেয় না।

**প্রশ্ন: একটা team-এর Approval Template কে বদলাতে পারে, আর তাতে অপেক্ষায় থাকা আবেদন কি অন্যের কাছে চলে যায়? (২৯ ডিসেম্বর ২০২৬)**
উত্তর: শুধু Superadmin আর যাঁদের Approvals-এ "Assign Templates to Teams" টিক আছে। টিকটা শুরুতে কারও নেই; API-তেও আটকানো। অপেক্ষায় থাকা আবেদন যে chain-এ জমা হয়েছিল সেখানেই শেষ হয়, নতুন Template শুধু নতুন আবেদনে লাগে।

**প্রশ্ন: চাকরি ছাড়ার পর কর্মীর login কবে বন্ধ হয়? (৩১ ডিসেম্বর ২০২৬)**
উত্তর: HR Exit accept করলে শেষ কর্মদিবসের পরের দিন নিজে থেকে (১০ মিনিটের মধ্যে), clearance বা settlement বাকি থাকলেও। শেষ দিন কে বদলাতে পারে সেটা আলাদা permission, শুরুতে কারও নেই; কে, কখন, কেন বদলেছেন তা Exit-এর History-তে থাকে।
