# প্রযুক্তি ও লাইব্রেরি: কোথায় কোনটি, কেন, কী সুবিধা

> ভিত্তি: `package.json`, `node_modules` ও সোর্স কোডের import (২৫ অক্টোবর ২০২৬)। "কত ফাইলে" = কোডে কতগুলো ফাইল import করে (যাচাই করা)। পুরো তালিকা (ট্রানজিটিভ সহ ৭২৬টি প্যাকেজ, লাইসেন্স সহ): [`dependency-sbom.csv`](dependency-sbom.csv)।

## ১. প্রযুক্তি স্ট্যাক এক লাইনে

| স্তর | ব্যবহৃত | কেন |
|---|---|---|
| ভাষা | **TypeScript** (সার্ভার ও ফ্রন্টএন্ড একই ভাষা) | একই টাইপ দুই দিকে; ভুল আগেই ধরা পড়ে |
| সার্ভার | **Node.js ≥ 22 + Express 4** | ছোট, সরল; Chat (WebSocket) ও API একই প্রসেসে |
| ডাটাবেস | **MySQL / MariaDB** (InnoDB) | প্রতিষ্ঠিত, ACID, HR/payroll-এর সম্পর্কযুক্ত ডাটার উপযুক্ত |
| ফ্রন্টএন্ড | **React 19 + Vite + Tailwind 4** | দ্রুত UI, এক কোডে সব পেজ |
| মোবাইল | **Capacitor 8** (Android/iOS) | ওয়েব কোডই অ্যাপ হয়; GPS, পুশ, fingerprint-এর plugin |
| রিয়েলটাইম | **Socket.IO** (+ Redis ঐচ্ছিক) | Chat, কল সংকেত |
| চালানো | **PM2 cluster + Nginx** | একাধিক CPU কোর, HTTPS, auto-restart |

## ২. লাইব্রেরি তালিকা

### Backend

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `@google/genai` | 2.31.0 | Apache-2.0 | 1 | `AiAssistantRoutes.ts` | AI Assistant-এ Gemini | ঐচ্ছিক। চালু থাকলে প্রশ্ন ও ফলাফল Google-এ যায়, তাই বন্ধ রাখার সুইচ আছে। |
| `@signpdf/placeholder-pdf-lib` | 3.4.0 | MIT | 1 | `ESignCertificate.ts` | PDF-এ স্বাক্ষরের জায়গা রাখা | pdf-lib-এর সাথে জোড়া। |
| `@signpdf/signer-p12` | 3.4.0 | MIT | 1 | `ESignCertificate.ts` | .p12 সার্টিফিকেট দিয়ে স্বাক্ষর | কেনা সার্টিফিকেট ব্যবহারের পথ। |
| `@signpdf/signpdf` | 3.4.0 | MIT | 1 | `ESignCertificate.ts` | PDF-এ PKCS#7 ডিজিটাল স্বাক্ষর | Adobe Reader-এ "Signed" দেখায়; এক বাইট বদলালেও ধরা পড়ে। |
| `@simplewebauthn/server` | 14.0.3 | MIT | 1 | `FingerprintRoutes.ts` | Passkey (WebAuthn) যাচাই | পাসওয়ার্ড ছাড়া fingerprint/Windows Hello লগইন; ফিশিং-প্রতিরোধী। |
| `@socket.io/redis-adapter` | 8.3.0 | MIT | 1 | `server.ts` | একাধিক worker-এ Chat মেসেজ ছড়ানো | PM2 cluster-এ ব্যবহারকারী যে worker-এই থাকুক মেসেজ পৌঁছায়। |
| `bcryptjs` | 3.0.3 | BSD-3-Clause | 9 | `AuthRoutes.ts`, `CompanyRoutes.ts` | পাসওয়ার্ড hash (bcrypt, cost 10) | ধীর ও salt-যুক্ত hash: ডাটাবেস চুরি গেলেও পাসওয়ার্ড বের করা কঠিন। Pure JS, ইনস্টলে সমস্যা নেই। |
| `compression` | 1.8.2 | MIT | 1 | `server.ts` | HTTP উত্তর gzip করা | ৩MB-এর JS বান্ডেল প্রায় ১/৪ হয়ে যায়; ধীর মোবাইল নেটে লগইন পেজ দ্রুত খোলে। |
| `sharp` | 0.34.5 | Apache-2.0 | 1 | `profileRoutes.ts` | Profile photo থেকে avatar-এর ছোট copy (২৫৬ px WebP) বানানো | উচ্চমানের resize, তাই ছোট avatar মসৃণ দেখায় আর list-এ কয়েক KB-র ছবি যায় (আগে ৫ MB পর্যন্ত আসল ছবি)। Platform-এর তৈরি binary সহ আসে; না পেলে আগের মতো আসল ছবি পাঠায়। |
| `cors` | 2.8.6 | MIT | 1 | `WebSecurity.ts` | কোন ওয়েবসাইট API ডাকতে পারবে তা ঠিক করা | `CORS_ORIGINS` দিয়ে শুধু নিজের ঠিকানা অনুমোদন। |
| `dotenv` | 17.4.2 | BSD-2-Clause | 1 | `server.ts` | `.env` ফাইল থেকে কনফিগ পড়া | গোপন মান (ডাটাবেস পাসওয়ার্ড, চাবি) কোডের বাইরে থাকে। |
| `express` | 4.22.3 | MIT | 74 | `AccountBlock.ts`, `ActiveUsersRoutes.ts` | Web server ও API routing | সবচেয়ে প্রচলিত Node framework; middleware (auth, CORS, JSON) জোড়া সহজ; ছোট, দ্রুত শেখা যায়। (Laravel-এর Route + Middleware) |
| `firebase-admin` | 14.5.0 | Apache-2.0 | 1 | `PushNotificationService.ts` | মোবাইল অ্যাপে পুশ নোটিফিকেশন (FCM) | অ্যাপ বন্ধ থাকলেও নোটিফিকেশন। |
| `imapflow` | 2.9.1 | MIT | 1 | `MailRoutes.ts` | IMAP-এ মেইল পড়া/সিঙ্ক | Credence Mail-এর ইনবক্স আসে মেইল সার্ভার থেকে। |
| `jsonwebtoken` | 9.0.3 | MIT | 3 | `AuthRoutes.ts`, `ChatRoutes.ts` | লগইন token (JWT) তৈরি ও যাচাই | সার্ভারে সেশন-ডাটা না রেখেই কে লগইন তা প্রমাণ; ওয়েব ও মোবাইল একই পদ্ধতি। |
| `mailparser` | 3.12.4 | MIT | 1 | `MailRoutes.ts` | আসা মেইল (MIME) বিশ্লেষণ | বিষয়, বডি, সংযুক্তি আলাদা করা। |
| `mysql2` | 3.24.6 | MIT | 3 | `schemaMigrations.ts`, `server.ts` | MySQL/MariaDB সংযোগ, prepared statement, connection pool | `?` প্যারামিটারে SQL injection রোধ; pool-এ একসাথে অনেক রিকোয়েস্ট; দ্রুত। |
| `node-cron` | 4.6.0 | ISC | 1 | `zkSync.ts` | নির্ধারিত কাজ (ZK ডিভাইস sync) | ক্রন-ধাঁচের সময়সূচি সহজে। |
| `node-forge` | 1.4.0 | (BSD-3-Clause OR GPL-2.0) | 1 | `ESignCertificate.ts` | কোম্পানির self-signed সার্টিফিকেট, .p12 খোলা | ডিজিটাল স্বাক্ষরের সার্টিফিকেট তৈরি/পড়া। |
| `node-zklib` | 1.3.0 | ISC | 1 | `zkSync.ts` | ZKTeco বায়োমেট্রিক ডিভাইসের সাথে কথা বলা | অফিসের fingerprint মেশিন থেকে punch টেনে আনা, আলাদা সফটওয়্যার ছাড়াই। |
| `nodemailer` | 10.2.1 | MIT-0 | 2 | `MailRoutes.ts`, `mailer.ts` | SMTP-তে ইমেইল পাঠানো | Forgot-password কোড, OTP, রিপোর্ট ইমেইল, Credence Mail। |
| `pdf-lib` | 1.17.1 | MIT | 2 | `ESignCertificate.ts`, `ESignRoutes.ts` | PDF তৈরি/সম্পাদনা (স্বাক্ষর, সার্টিফিকেট পাতা) | Pure JS, নির্ভরতা কম। |
| `@pdf-lib/fontkit` | 1.1.1 | MIT | 1 | `ESignRoutes.ts` | সই করা PDF-এ বাংলা ফন্ট (Noto Sans Bengali, `assets/fonts/`) বসানো ও যুক্তাক্ষর সাজানো | আগে বাংলা নাম "????" হতো। শুধু বাংলা লেখা থাকলে ফন্ট যোগ হয় (ব্যবহৃত অক্ষরের subset)। |
| `regenerator-runtime` | 0.13.11 | MIT | 1 | `ESignRoutes.ts` | fontkit-এর বাংলা shaper-এর দরকারি global | এটা ছাড়া বাংলা লেখায় fontkit "regeneratorRuntime is not defined" দেয়। |
| `qrcode` | 1.5.4 | MIT | 1 | `ESignRoutes.ts` | QR কোড (স্বাক্ষর যাচাই লিংক) | সার্টিফিকেট পাতায় /verify লিংক। |
| `redis` | 4.7.1 | MIT | 1 | `server.ts` | Redis সংযোগ (Socket.IO adapter-এর জন্য) | শুধু একাধিক worker চালালে লাগে; এক প্রসেসে বাধ্যতামূলক নয়। |
| `sanitize-html` | 2.18.1 | MIT | 1 | `NoticeSafety.ts` | Notice-এর HTML পরিষ্কার (স্ক্রিপ্ট, onerror বাদ) | Stored XSS রোধ। সার্ভারে সংরক্ষণ ও পড়া, দুবারই। |
| `socket.io` | 4.8.4 | MIT | 6 | `AssistantSupportRoutes.ts`, `CallRoutes.ts` | রিয়েলটাইম Chat, কল সংকেত | WebSocket + fallback; রুম, পুনঃসংযোগ নিজে সামলায়। |
| `web-push` | 3.6.7 | MPL-2.0 | 1 | `WebPushService.ts` | ব্রাউজারে Web Push | ওয়েব ব্যবহারকারীকেও alert পাঠানো (VAPID)। |

### Backend (অব্যবহৃত)

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| ~~`@mlightcad/libredwg-web`~~ | ~~0.7.17~~ | GPL-3.0 | 0 | — | DWG ফাইল পড়া (আগে Measurement Sheet-এ) | ✅ বাদ দেওয়া হয়েছে (২৫ অক্টোবর ২০২৬) — কোডে ব্যবহার ছিল না। এর সাথে GPL-3.0 লাইসেন্সের ঝুঁকিও গেল। |
| ~~`dxf-parser`~~ | ~~1.1.2~~ | MIT | 0 | — | DXF ফাইল পড়া (আগে Measurement Sheet-এ) | ✅ বাদ দেওয়া হয়েছে (২৫ অক্টোবর ২০২৬) — কোডে ব্যবহার ছিল না। |

### Frontend

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `@simplewebauthn/browser` | 14.0.0 | MIT | 1 | `fingerprint.ts` | ব্রাউজারে Passkey তৈরি/ব্যবহার | WebAuthn API সহজ করে। |
| `dompurify` | 3.4.17 | (MPL-2.0 OR Apache-2.0) | 2 | `MailBody.tsx`, `noticeHtml.ts` | HTML পরিষ্কার (Notice, Mail বডি) | সার্ভারের পরিষ্কারের পরে ব্রাউজারে দ্বিতীয় স্তর (defence in depth)। |
| `jspdf` | 4.2.1 | MIT | 29 | `AdminPanel.tsx`, `ConveyanceBillPanel.tsx` | ব্রাউজারে PDF বানানো (payslip, bill, voucher, রিপোর্ট) | সার্ভারে লোড না ফেলে ব্যবহারকারীর ব্রাউজারেই PDF। |
| `jspdf-autotable` | 5.0.9 | MIT | 22 | `AdminPanel.tsx`, `ConveyanceBillPanel.tsx` | PDF-এ টেবিল | রিপোর্ট ও বিলের সারি-কলাম সহজে। |
| `leaflet` | 1.9.4 | BSD-2-Clause | 10 | `AttendanceMapConfirm.tsx`, `ClaimLocationMap.tsx` | মানচিত্র (উপস্থিতি, ক্লেইম, ট্র্যাকিং) | ওপেন-সোর্স, হালকা; ট্যাইল CARTO। |
| `livekit-client` | 2.26.2 | Apache-2.0 | 1 | `GroupCallLayer.tsx` | বড় group কলে মিডিয়া সার্ভারে (LiveKit) যুক্ত হওয়া | শুধু `LIVEKIT_*` সেট থাকলে ও কলে ঢোকার সময় dynamic import — বাকিদের bundle বাড়ে না; না থাকলে mesh কল আগের মতো। |
| `livekit-server-sdk` | 2.20.1 | Apache-2.0 | 1 | `SfuService.ts` | কলে যোগ দেওয়ার স্বল্পমেয়াদি টোকেন বানানো | টোকেনে ঘর (`gcall-<callId>`) ও কী কী publish করা যাবে (স্ক্রিন শুধু switch থাকলে) লেখা থাকে; API secret সার্ভার ছাড়ে না। |
| `lottie-react` | 3.1.2 | MIT | 9 | `AuthHeroLottie.tsx`, `BookRideCard.tsx` | অ্যানিমেশন (লগইন, কার্ড) | ছোট JSON অ্যানিমেশন, ভিডিওর চেয়ে হালকা। |
| `lucide-react` | 0.546.0 | ISC | 209 | `App.tsx`, `AccessTemplatesModal.tsx` | আইকন | হালকা, একরকম স্টাইল; ২০৯ ফাইলে ব্যবহৃত। |
| `pdfjs-dist` | 6.4.299 | Apache-2.0 | 2 | `DocReader.tsx`, `PdfPreviewModal.tsx` | PDF দেখানো (DocReader, preview) | ব্রাউজারে PDF পাতা আঁকা, ডাউনলোড ছাড়াই। |
| Caladea (ফন্ট ফাইল, প্যাকেজ নয়) | 1.x | OFL-1.1 | 1 | `src/assets/fonts/caladea/`, `pdfCambria.ts` | যেসব PDF-এ Cambria ফন্ট ভরা নেই (ERP-এর MRR রিপোর্ট), সেখানে Cambria-র বদলি | Cambria-র সমান মাপের অক্ষর, তাই ফাঁক ঠিক থাকে; ফ্রি। শুধু এমন PDF খুললে নামে। |
| `react` | 19.3.1 | MIT | 242 | `App.tsx`, `ChatStandalone.tsx` | UI লাইব্রেরি (কম্পোনেন্ট, state) | বড় ইকোসিস্টেম; পেজ ছোট ছোট অংশে ভাগ করা যায়; JSX-এ লেখা ডিফল্টে escape হয় (XSS কম)। (Blade-এর বদলে) |
| `react-dom` | 19.3.1 | MIT | 32 | `AlertsBell.tsx`, `AttendanceCorrectionModal.tsx` | React-কে ব্রাউজারে আঁকা | React-এর অংশ। |
| `socket.io-client` | 4.8.4 | MIT | 1 | `chatSocket.ts` | Chat-এর ক্লায়েন্ট | socket.io সার্ভারের সাথে জোড়া। |

**Emoji তালিকা (package নয়, data):** `src/lib/emojiFull.json` বানানো হয়েছে emojibase-data 18.0.0 (MIT, © Miles Johnson) আর আমাদের নিজের খোঁজার শব্দ থেকে। Emoji-র ছবি থাকে না, শুধু অক্ষর ও শব্দ; ছবি device-এর নিজের। চললে বাইরের কোনো সেবায় কিছু যায় না।

### Frontend (অব্যবহৃত)

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| ~~`motion`~~ | ~~12.43.0~~ | MIT | 0 | — | অ্যানিমেশন লাইব্রেরি | ✅ বাদ দেওয়া হয়েছে (২৫ অক্টোবর ২০২৬) — কোডে import ছিল না। |

### Frontend + Backend

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `xlsx` | 0.18.5 | Apache-2.0 | 22 | `HrOpsReportsRoutes.ts`, `AdminPanel.tsx` | Excel পড়া ও লেখা (import/export) | HR ডাটা import, রিপোর্ট export, Budget import। নতুন সংস্করণ অফিসিয়াল SheetJS 0.20.3 (tarball)। |

### Mobile

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `@capacitor-community/background-geolocation` | 1.3.1 | MIT | 0 | — | ব্যাকগ্রাউন্ডে লোকেশন (Employee Tracking) | অ্যাপ বন্ধ থাকলেও (সম্মতি নিয়ে) ট্র্যাকিং। |
| `@capacitor/app` | 8.1.2 | MIT | 3 | `App.tsx`, `TrackingNoticeCard.tsx` | অ্যাপের জীবনচক্র (back button, resume) |  |
| `@capacitor/core` | 8.5.3 | MIT | 49 | `App.tsx`, `AdminPanel.tsx` | ওয়েব অ্যাপকে Android/iOS অ্যাপ বানানোর ভিত্তি | একই কোড ওয়েব ও মোবাইলে; আলাদা native কোড কম। |
| `@capacitor/device` | 8.0.3 | MIT | 1 | `device.ts` | ডিভাইস ID (একটি ফোন নিয়ম) | ডিভাইস সীমাবদ্ধতার জন্য স্থির ID। |
| `@capacitor/filesystem` | 8.1.5 | MIT | 3 | `assistantReportExport.ts`, `mailApi.ts` | ফাইল সংরক্ষণ (PDF, রিপোর্ট) |  |
| `@capacitor/geolocation` | 8.2.4 | MIT | 8 | `AttendanceCard.tsx`, `AttendanceMapConfirm.tsx` | GPS লোকেশন | উপস্থিতি/ক্লেইমে অবস্থান যাচাই। |
| `@capacitor/keyboard` | 8.0.6 | MIT | 3 | `AuthScreen.tsx`, `ChatPanel.tsx` | কীবোর্ড খোলা-বন্ধে লেআউট ঠিক রাখা |  |
| `@capacitor/push-notifications` | 8.1.3 | MIT | 1 | `pushNotifications.ts` | পুশ নোটিফিকেশন গ্রহণ | Firebase-এর সাথে। |
| `@capacitor/share` | 8.0.3 | MIT | 3 | `assistantReportExport.ts`, `mailApi.ts` | শেয়ার (PDF/ফাইল অন্য অ্যাপে) |  |
| `@capacitor/status-bar` | 8.0.4 | MIT | 1 | `App.tsx` | স্ট্যাটাস বার রং |  |
| `@capgo/capacitor-native-biometric` | 8.9.1 | MPL-2.0 | 1 | `fingerprint.ts` | ফোনের fingerprint/face + Keystore/Keychain | সিক্রেট ফোনের নিরাপদ স্টোরে, fingerprint ছাড়া খোলে না। |
| `capacitor-voice-recorder` | 7.0.6 | MIT | 1 | `ChatPanel.tsx` | Chat-এ ভয়েস মেসেজ রেকর্ড |  |
| `@capacitor/android` | 8.5.2 | MIT | 0 | — (বিল্ড টুল) | Android নেটিভ প্রজেক্ট (android/) | Android অ্যাপ বিল্ড (`.github/workflows/android.yml`)। |
| `@capacitor/ios` | 8.5.2 | MIT | 0 | — (বিল্ড টুল) | iOS নেটিভ প্রজেক্ট (ios/) | iOS অ্যাপ বিল্ড (`.github/workflows/ios.yml`)। |
| `@capacitor/cli` | 8.5.2 | MIT | 0 | — (বিল্ড টুল) | `npx cap sync` — ওয়েব বিল্ড নেটিভ প্রজেক্টে কপি | শুধু বিল্ডের সময় লাগে, অ্যাপের ভেতরে যায় না। |
| `@capacitor/assets` | 3.0.5 | MIT | 0 | — (বিল্ড টুল) | অ্যাপ আইকন ও splash ছবি বানানো | একটা ছবি থেকে সব সাইজ নিজে বানায়। |
| `io.github.webrtc-sdk:android` (Gradle) | 125.6422.07 | BSD-3-Clause | 2 | `NativeCallEngine.java`, `NativeCallActivity.java` | ফোনের নিজের call engine: অ্যাপ না খুলে one-to-one কল ধরা (WebRTC microphone / camera / ভিডিও) | WhatsApp-এর মতো lock screen থেকেই কল চলে; অ্যাপ (WebView) খোলার অপেক্ষা নেই। APK কিছুটা বড় হয়। |
| `io.socket:socket.io-client` (Gradle) | 2.1.2 | MIT | 1 | `NativeCallEngine.java` | native call engine-এর নিজের Socket.IO সংযোগ (call:accept / signal / end) | server-এর একই call protocol (`CallRoutes.ts`) — server-এ কিছু বদলাতে হয়নি। |

### Build

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `@vitejs/plugin-react` | 5.2.0 | MIT | 1 | `vite.config.ts` | Vite-এ React সমর্থন | Fast refresh। |
| `vite` | 6.4.5 | MIT | 2 | `server.ts`, `vite.config.ts` | ডেভ সার্ভার ও ফ্রন্টএন্ড build | খুব দ্রুত রিলোড; production-এ ছোট বান্ডেল। |
| `esbuild` | 0.25.12 | MIT | 0 | — | সার্ভার কোড এক ফাইলে (dist/server.cjs) | খুব দ্রুত bundle; production এ ছোট শুরু সময়। |

### Build/UI

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `@tailwindcss/vite` | 4.3.3 | MIT | 1 | `vite.config.ts` | Tailwind-এর Vite প্লাগইন | দ্রুত CSS তৈরি। |
| `autoprefixer` | 10.6.1 | MIT | 0 | — | পুরোনো ব্রাউজারের জন্য CSS prefix | সামঞ্জস্য। |
| `tailwindcss` | 4.3.3 | MIT | 0 | — | Utility CSS framework | HTML-এই স্টাইল; আলাদা CSS ফাইল ছোট থাকে; liquid-glass ডিজাইন এর উপর। |

### Dev

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `tsx` | 4.23.15 | MIT | 0 | — | TypeScript সরাসরি চালানো (dev server) | আলাদা compile ছাড়া। |
| `typescript` | 5.8.3 | Apache-2.0 | 0 | — | টাইপ চেক (`npm run lint`) | রানটাইমের আগে ভুল ধরা; ২৫ অক্টোবর পরিষ্কার। |

### Ops

| প্যাকেজ | সংস্করণ | লাইসেন্স | কত ফাইলে | কোথায় (উদাহরণ) | কী কাজে | কেন / সুবিধা |
|---|---|---|---|---|---|---|
| `pm2` | 5.4.3 | AGPL-3.0 | 0 | — | production-এ একাধিক worker, auto-restart | মাল্টি-কোর ব্যবহার; ক্র্যাশে নিজে চালু। ⚠ লাইসেন্স AGPL-3.0 (সরঞ্জাম হিসেবে চালানো, কোডে মেশানো নয়)। |

### ভারী লাইব্রেরি কখন নামে (মোবাইলে দ্রুত খোলার জন্য)

`xlsx`, `jspdf` / `jspdf-autotable`, `pdfjs-dist`, `leaflet`, `lottie-web` আর বড় অ্যানিমেশন JSON অ্যাপের প্রথম download-এ থাকে না; যে বোতাম বা পাতা সেগুলো ব্যবহার করে, প্রথম ব্যবহারের সময় নামে (`import()`):

- Admin Panel-এর প্রতিটা module-এর পাতা আলাদা ফাইল (`lazyPanel` in `AdminPanel.tsx`) — সব module-ওয়ালা account (Superadmin) আর সব পাতা একসাথে download করে না।
- Profile, CredenceHR AI Assistant, Profile → Service Book / My Asset, মানচিত্রের popup, Tracking report: খুললে তবেই।
- Excel / PDF export: বোতাম চাপলে লাইব্রেরি নামে; PDF দেখা `src/lib/pdfjs.ts`-এর `openPdf` দিয়ে। PDF-এ Cambria ফন্ট ভরা না থাকলে `pdfCambria.ts` দেখানোর আগে (শুধু স্ক্রিনের কপিতে, ফাইলে নয়) ফন্টের নম্বরগুলোকে অক্ষরে ফেরায়, নইলে মোবাইলে `GRL (12"x24")` ভাঙা চিহ্ন হয়ে আসত (২৯ ডিসেম্বর)। পাসওয়ার্ড-সুরক্ষিত PDF বদলানো হয় না।
- অ্যানিমেশন JSON: `useLottieJson` (`LazyLottie.tsx`)।
- অ্যানিমেশনের player: `lottie-react`-এর index তিনটা player (full, svg, light) একসাথে আনত — ২০৪ KB gzip, প্রথম অ্যানিমেশন দেখালেই। এখন `vite.config.ts`-এর alias `lottie-react/full` ও `lottie-react/light` দিয়ে `LazyLottie.tsx` শুধু যেটা লাগে সেটা আনে: Leave card / spinner-এ full (~৮৪ KB gzip), notice popup-এ light (~৫৩ KB gzip); svg player আর নামে না (২০২৬-১১-১৯)।
- **Android app-এ হালকা glass (২০২৬-১১-১৯):** frosted blur (`backdrop-filter`) প্রতিটা frame-এ পেছনের পুরো পাতা নতুন করে ঝাপসা করে — কম দামি ফোনের WebView-এ এটাই ঝাঁকুনির মূল কারণ ছিল (More sheet scroll: ৩০ fps)। `main.tsx` Android app-এ `html[data-lite-glass]` বসায় (৪ core বা ৪ GB-এর কম ফোনে `"low"`); `index.css`-এর প্রতিটা blur `blur(calc(Npx * var(--glass-k, 1)))` — website ও iPhone-এ মান ঠিক আগের মতো, Android-এ ছোট (Tailwind-এর `--blur-*`-ও)। Popup-এর পেছনের blur পুরো থাকে (দেখতে একই), তার ওপরের card আর দ্বিতীয়বার blur করে না, একটু ঘন রঙ পায় — More sheet ৩০ → ~৪২ fps।
- **পেছনে থাকলে polling বন্ধ:** Alerts / Chat-এর badge (AlertsBell, ChatBell, FloatingChatButton, HeaderMoreMenu, `useChatUnread`) ৩০ সেকেন্ড পরপর server-এ জিজ্ঞেস করে — এখন `useVisibleInterval` (`src/lib/useVisibleInterval.ts`) দিয়ে app / tab পেছনে থাকলে থামে, সামনে এলে সাথে সাথে একবার আনে। নতুন বার্তা আগের মতোই socket ও push-এ আসে।
- খুব ছোট টুকরো (২০ KB-র কম) `vite.config.ts`-এর `experimentalMinChunkSize`-এ জুড়ে যায়, যাতে ফোনে অনেকগুলো ছোট request না যায়।

মাপা ফল (production build, মোবাইল আকার, CPU ৪ গুণ ধীর, ২০২৬-১১-০৫): Superadmin-এর শুরুর download ১,৪২৪ KB → ৬৪২ KB, JS memory ৩৩ → ১৭ MB, Home দেখা যায় ~২.৭ → ~২.১ সেকেন্ডে; সাধারণ account ৮৮৬ → ৩৯৪ KB। নতুন কোনো ভারী লাইব্রেরি যোগ করলে সেটাও এভাবে দরকারের সময় import করুন।

- **ফোনে জমা থাকে (cache):** `dist/assets`-এর সব ফাইল (কোড, অ্যানিমেশন, CSS, ছবি, font) নামে hash থাকে, server সেগুলো `Cache-Control: public, max-age=31536000, immutable` দিয়ে পাঠায় (`server.ts`); অ্যাপ আবার খুললে এগুলো আর নামে না (মেপে দেখা: দ্বিতীয়বার ০টা file network থেকে)। নতুন build হলে নাম বদলায়, তাই পুরনো জিনিস আটকে থাকে না। শুধু `index.html` প্রতিবার যাচাই হয় (`no-cache`)। সামনে nginx থাকলে সে যেন এই header না বদলায়।
- **Web font (Google Fonts, `index.html`):** Inter (৪০০–৮০০, সারা app) আর **Comfortaa Bold (৭০০)** — শুধু Dashboard-এর "Wishing you a smooth, energizing and productive day ahead." লাইনে (`DashboardGreeting.tsx`, ১০ ডিসেম্বর)। দুটোই SIL Open Font License; একই `fonts.googleapis.com` link-এ আসে, না এলে Inter / system font-এ দেখায়।
- প্রতিটা অ্যানিমেশন (`src/assets/*.json`) নিজের ফাইল (`anim-*`, `vite.config.ts` `manualChunks`), যাতে শুধু যে কার্ড দেখায় সে-ই নামায়।
- ফোনের অ্যাপে Admin Panel-এর কোড আগাম নামানো হয় না (খুললে তবেই); ওয়েবে আগের মতো ফাঁকা সময়ে আগাম নামে (`App.tsx`)।
- একই সময়ে কয়েক জায়গা থেকে চাওয়া `companies/mine`, `chat/unread-count`, `site-attendance/my-teams` একটাই request (`dedupedFetchJson`, `lib/siteSupervisor.ts`)।

## ৩. পরিষ্কার করার তালিকা (গুরুত্বপূর্ণ)

| সমস্যা | ঝুঁকি | করণীয় |
|---|---|---|
| `@mlightcad/libredwg-web` **GPL-3.0**, কোডে আর ব্যবহার নেই (Measurement Sheet সরানোর পর) | বাণিজ্যিক/বন্ধ-কোড সফটওয়্যারে GPL থাকা আইনি প্রশ্ন তোলে | ✅ বাদ দেওয়া হয়েছে |
| `dxf-parser`, `motion` ব্যবহার নেই | অকারণ আকার, নিরাপত্তা-হালনাগাদের বোঝা | ✅ দুটোই বাদ দেওয়া হয়েছে |
| `pm2` **AGPL-3.0** | সরঞ্জাম হিসেবে চালালে সমস্যা নেই; কোডে import নেই (শুধু devDependency) | ঠিক আছে, তবে লাইসেন্স তালিকায় উল্লেখ রাখুন |
| `node-forge` দ্বৈত লাইসেন্স (BSD-3-Clause **অথবা** GPL-2.0) | আমরা BSD বেছে নিই | উল্লেখ রাখুন |
| `xlsx` SheetJS tarball `cdn.sheetjs.com` থেকে নামে | CDN বন্ধ থাকলে `npm install` ব্যর্থ | ঠিকানা CI/মিররে রাখুন বা `.tgz` সংরক্ষণ |
| লাইসেন্স অজানা: `cli-tableau` (pm2-এর ভেতরের) | ছোট | pm2-এর অংশ |

## ৪. নিরাপত্তায় যে লাইব্রেরি ভূমিকা রাখে

`bcryptjs` (পাসওয়ার্ড) · `jsonwebtoken` (token) · `sanitize-html` + `dompurify` (XSS) · `mysql2` prepared statement (SQL injection) · `@simplewebauthn/*` (passkey) · `@signpdf/*` + `node-forge` + `pdf-lib` (ডিজিটাল স্বাক্ষর) · `cors` (অন্য সাইট) · `node:crypto` (AES-256-GCM মেইল পাসওয়ার্ড, SHA-256 হ্যাশ)। বিস্তারিত: `04-security.md`।

## ৫. কোনো লাইব্রেরিতে সমস্যা হলে কীভাবে সমাধান করবেন

### ৫.১ সাধারণ ধাপ (যেকোনো লাইব্রেরির জন্য)

1. **কোথায় ভাঙছে ধরুন।** সার্ভারের লগ: `npm run pm2:logs`। ব্রাউজারের লগ: F12 → Console।
2. **সম্প্রতি কী বদলেছে দেখুন।** `git log -5 -- package.json package-lock.json`। সমস্যা আপডেটের পর শুরু হলে প্রায়ই সেটাই কারণ।
3. **আগের সংস্করণে ফেরত যান।** `package.json`-এ সংস্করণ পিন করুন (`^` সরিয়ে), `npm ci`, তারপর `npm run build` ও `npm run pm2:reload`। `package-lock.json` কমিটে থাকে বলে `npm ci` সবসময় একই সংস্করণ বসায়।
4. **নিরাপত্তা সমস্যা হলে** `npm audit` চালান। ঠিক করার চেষ্টা: `npm audit fix`। বড় সংস্করণ লাফ দিলে (`--force`) আগে স্টেজিং-এ পরীক্ষা করুন।
5. **ঠিক হলে যাচাই করুন:** `npm run lint` (tsc), `npm run test:onboarding`, `npm run test:hr-linkage`, তারপর ব্রাউজারে মূল পেজগুলো।
6. **ফেরত যাওয়া না গেলে** সেই লাইব্রেরি একটা ছোট wrapper ফাইলে (যেমন `mailer.ts`, `NoticeSafety.ts`) থাকে, তাই বদলাতে এক ফাইলই ছুঁতে হয়।

### ৫.২ গুরুত্বপূর্ণ লাইব্রেরি ধরে ধরে

| লাইব্রেরি | সম্ভাব্য সমস্যা | প্রথমে কী দেখবেন | সমাধান / বিকল্প |
|---|---|---|---|
| `mysql2` | সংযোগ ছিঁড়ে যায়, "too many connections" | `.env`-এ DB host/user/password, MariaDB চলছে কিনা (`systemctl status mariadb`) | DB চালু করুন, pool সীমা ঠিক করুন। সার্ভার ডিবি না পেলে in-memory-তে নামে, ডেটা থাকে না। |
| `express` | রুট কাজ করে না, 500 | `pm2 logs`; কোন `*Routes.ts`-এ এরর | ওই ফাইলের `registerXxxRoutes` দেখুন। `ApiErrors` JSON এরর দেয়। |
| `jsonwebtoken` | সবাই হঠাৎ লগআউট | JWT key ফাইল/env বদলেছে কিনা | পুরনো key ফিরিয়ে দিন। key বদলালে সবার নতুন লগইন লাগবে। |
| `bcryptjs` | লগইন ধীর | সার্ভারের CPU | cost কমানো ঠিক না; সার্ভার বাড়ান। এটি pure JS, তাই `bcrypt` (native)-এ গেলে দ্রুত হয়। |
| `socket.io` / `redis` | Chat/real-time বন্ধ | Redis চলছে কিনা, `REDIS_URL` | একাধিক worker থাকলে Redis লাগে। Redis নামলে এক worker-এ চালানো যায় (শুধু একটি process)। |
| `nodemailer` / `imapflow` | মেইল যায় না/আসে না | SMTP/IMAP host, port, পাসওয়ার্ড, প্রোভাইডারের "app password" | `mailer.ts`-এ সেটিং ঠিক করুন; প্রোভাইডার বদলাতে শুধু সেটিং। |
| `sanitize-html` / `dompurify` | Notice/মেইলে ফরম্যাট হারায় | `NoticeSafety.ts`-এর allow-list | দরকারি ট্যাগ allow-list-এ যোগ করুন। নিরাপত্তা শিথিল করবেন না। |
| `pdf-lib`, `@signpdf/*`, `node-forge` | ই-স্বাক্ষর PDF ভুল/খালি | `.p12` সার্টিফিকেট ও পাসফ্রেজ, মেয়াদ | নতুন সার্টিফিকেট দিন। `ESignCertificate.ts` একটাই ফাইল। |
| `firebase-admin`, `web-push` | পুশ নোটিফিকেশন আসে না | সার্ভিস অ্যাকাউন্ট JSON, VAPID key | key নবায়ন করুন; ডিভাইস টোকেন পুরনো হলে অ্যাপ আবার খুলুন। |
| `node-zklib`, `node-cron` | ZKTeco ডিভাইস থেকে হাজিরা আসে না | ডিভাইসের IP/পোর্ট, নেটওয়ার্ক | `zkSync.ts`-এর লগ দেখুন; ডিভাইস রিস্টার্ট। |
| `@google/genai` | AI Assistant কাজ করে না | API key, কোটা | key/কোটা ঠিক করুন; বাকি অ্যাপ এতে ভাঙে না। |
| `react`, `vite`, `tailwindcss` | বিল্ড ফেল, সাদা পেজ | `npm run build`-এর এরর, ব্রাউজার Console | এরর-এর ফাইল ঠিক করুন; না পারলে আগের সংস্করণে ফেরত (৫.১)। |
| `jspdf`, `jspdf-autotable` | PDF রিপোর্ট ভাঙা | কোন রিপোর্ট; ফন্ট/বাংলা অক্ষর | সব PDF `src/lib/jspdf.ts` থেকে jsPDF নেয় — বাংলা লাইন ব্রাউজার নিজে সাজিয়ে ছবি হিসেবে বসায় (তাই PDF-এ বাংলা খোঁজা/কপি করা যায় না)। নতুন ফাইলে `'jspdf'` নয়, `../lib/jspdf` import করুন। বড় রিপোর্টে সারি ভাগ করুন। |
| `@pdf-lib/fontkit` | সই করা PDF-এ বাংলা "?" বা ভাঙা | `assets/fonts/NotoSansBengali-*.ttf` আছে কিনা | ফন্ট ফাইল সার্ভারে রাখুন (না পেলে `/usr/share/fonts/truetype/noto/` খোঁজে)। |
| `xlsx` (import) | CSV-র বাংলা "à¦°à¦¹" হয়ে আসে | ফাইলটা কোথা থেকে export করা | সব upload `src/lib/readWorkbook.ts` দিয়ে পড়ে (UTF-8 CSV ঠিক পড়ে); নতুন import পাতায়ও এটা ব্যবহার করুন। |
| `leaflet`, `@capacitor/geolocation` | ম্যাপ/লোকেশন আসে না | ব্রাউজার/ফোনের লোকেশন অনুমতি, HTTPS | HTTPS ছাড়া লোকেশন চলে না; অনুমতি দিন। |
| `capacitor` (মোবাইল) | অ্যাপ বিল্ড ফেল | Android Studio/Gradle সংস্করণ | `npx cap sync`, তারপর আবার বিল্ড। |

### ৫.৩ বিশেষ সতর্কতা

- **অব্যবহৃত লাইব্রেরি** (`libredwg-web`, `dxf-parser`, `motion` — তিনটিই এখন বাদ, §৩; ভবিষ্যতে এমন কিছু পেলে): কোনো সমস্যা হলে আগে মুছে ফেলুন (`npm uninstall`), কারণ কোডে নেই। GPL লাইসেন্সের প্যাকেজ থাকলে আইনি ঝুঁকিও কমে।
- **`xlsx`** npm রেজিস্ট্রিতে পুরনো (0.18.5); নতুন সংস্করণ SheetJS-এর নিজস্ব সাইট থেকে আসে। সেখানে নেটওয়ার্ক আটকালে বিল্ড ফেল করতে পারে। তখন সার্ভারে `package-lock.json` অনুযায়ী `npm ci` চালান।
- **ডেটা বা নিরাপত্তা-সংক্রান্ত লাইব্রেরি** (`jsonwebtoken`, `bcryptjs`, `sanitize-html`, `mysql2`) আপডেট করলে লগইন, Notice ও রিপোর্ট আগে স্টেজিং-এ পরীক্ষা করুন।
- **আপডেটের নিয়ম:** মাসে একবার `npm outdated` ও `npm audit`; এক এক করে আপডেট, প্রতিবার লিন্ট+টেস্ট+বিল্ড।
