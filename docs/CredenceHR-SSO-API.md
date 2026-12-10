# CredenceHR Partner Sign-in (SSO) & Service API

Let people who are already signed in to **another application** (360 ERP, or any
other partner app) open **CredenceHR** without typing a password.

Every partner application gets **its own App ID and App Secret**, its own IP list,
request limit, link life and on/off switch — so one can be changed, switched off or
removed without affecting the others.

With the **same keys**, a partner server can also read CredenceHR's lists —
users (employees), departments, designations and branches — of the company
the application belongs to (see [11. Service API](#11-service-api--lists)). Each
API has a **permission name** that the Superadmin ticks per application.

> Code: `Erp360InboundSsoRoutes.ts` (server, and the shared API gate), `ServiceApiRoutes.ts` (the lists), `src/components/SsoConsume.tsx`
> (the sign-in page), `src/components/DeveloperOptions.tsx` (settings, Access Logs).
> The opposite direction (CredenceHR → 360 ERP) is `Erp360SsoRoutes.ts` and the
> `ERP360_*` settings in `.env`.

---

## Contents

1. [How it works](#1-how-it-works)
2. [Setup in CredenceHR (Superadmin) — বাংলায়](#2-setup-in-credencehr-superadmin--বাংলায়)
3. [API reference](#3-api-reference)
4. [The sign-in link](#4-the-sign-in-link)
5. [Who can be signed in](#5-who-can-be-signed-in)
6. [Code examples](#6-code-examples)
7. [Testing](#7-testing)
8. [Troubleshooting](#8-troubleshooting)
9. [Security](#9-security)
10. [Server requirements](#10-server-requirements)
11. [Service API — lists](#11-service-api--lists)

---

## 1. How it works

```mermaid
sequenceDiagram
    participant P as Partner app server
    participant G as CredenceHR API guard
    participant B as Person's browser / phone
    participant C as CredenceHR sign-in page

    P->>G: POST /api/v1/service/sso/initiate (X-App-Id + X-App-Secret)
    G->>G: HTTPS? app on? secret? IP allowed? per-minute limit? route allowed?
    G->>G: find the person by email AND employee ID (active, not blocked)
    G->>G: make a 64-character one-time token, store only its hash (120 s)
    G-->>P: { forward_url, expires_in }
    P->>B: send the browser to forward_url
    B->>C: GET /sso/consume/<token>
    C->>C: spend the token once, sign in with the same checks as a password sign-in
    C-->>B: Dashboard (or the reason + "Sign in with password")
    Note over G: every call (refused too) -> api_access_logs
    Note over C: every attempt (good or bad) -> sso_login_logs
```

1. The partner app's **server** (never a browser — the secret must not reach one)
   asks CredenceHR for a one-time link.
2. CredenceHR checks the app, finds the person, and returns `forward_url`.
3. The partner app sends the person's browser to `forward_url`.
4. CredenceHR signs them in and opens the **Dashboard**.

---

## 2. Setup in CredenceHR (Superadmin) — বাংলায়

**কোথায় (৯ ডিসেম্বর থেকে):** Admin Panel → **Developer Options** → **API Service**
(Module Access-এ Developer Options আর তার **API Service** tick লাগে; Superadmin সবসময় পান। API-ও একই permission দেখে।)
উপরে **Register New API Service Client**-এ Company, নাম, Rate limit আর IP দিয়ে Register; তালিকায় প্রতিটা client-এর 🛡 Route permission, 🔑 নতুন secret, ⏻ চালু/বন্ধ, 🗑 মোছা। **Access Logs**-এ সব API call আর SSO sign-in চেষ্টা।

### নতুন application যোগ করা
1. **Add application** চাপুন → নাম লিখুন (যেমন `360 ERP`, `Accounts Portal`) →
   **Make its keys**।
2. হলুদ বাক্সে **X-App-Id** আর **X-App-Secret** দেখাবে। দুটোই কপি করে ওই
   application-এর টিমকে নিরাপদে দিন (email-এ খোলা না পাঠানোই ভালো)।
   **Secret আর কখনো দেখাবে না** — CredenceHR-এ শুধু তার hash থাকে।
3. "I've saved it" চাপুন।

প্রতিটা application-এর নিজের key। একটা application বন্ধ করলে বা মুছলে বাকিগুলো
আগের মতোই চলে।

### প্রতিটা application-এর setting

| Setting | কী করে |
|---|---|
| নাম | তালিকা আর log-এ দেখায়; বদলানো যায় |
| **Switched on** | বন্ধ করলে ওই application আর কিছুই ডাকতে পারে না (`401 Unauthorized / Invalid API key.`) |
| **Company** | এই application কোন company-র — শুধু সেই company-র কর্মী, department আর branch পায় (একাধিক company থাকলে দেখায়) |
| **May use** | কোন API ডাকতে পারবে: Sign-in (SSO) `sso.initiate`, Users list `service.users.list`, Departments `service.departments.list`, Designations `service.designations.list`, Branches `service.branches.list`, Projects `service.projects.list`। নতুন application-এ শুধু Sign-in (SSO) চালু থাকে; তালিকাগুলো নিজে থেকে চালু হয় না, হাতে tick দিতে হয়। tick না থাকলে `403 This API client has no permission for this route.` |
| **Its server IPs** | শুধু এই IP থেকে ডাকা যাবে (কমা দিয়ে একাধিক)। ফাঁকা = যেকোনো IP। লাইভে অবশ্যই বসান। |
| **Requests per minute** | প্রতি মিনিটে মোট কতবার ডাকা যাবে, সব API মিলিয়ে (ডিফল্ট ৬০, ১–১০০০) |
| **Link valid for (seconds)** | link কতক্ষণ চলবে (ডিফল্ট ১২০, ৩০–৬০০) |
| **New secret** | নতুন Secret বানায়; পুরনোটা **সাথে সাথে** অকেজো। Secret হারালে বা ফাঁস হওয়ার সন্দেহ হলে। |
| **Remove** | application মুছে দেয়; তার App ID সাথে সাথে বন্ধ, না-খোলা link-গুলো বাতিল। log থেকে যায়। |

বদল করলে **Save** চাপবেন।

### Log দেখা
**Show recent sign-ins and calls** → বাঁয়ে sign-in-এর চেষ্টা (সবুজ সফল, লাল ব্যর্থ,
কারণসহ), ডানে প্রতিটা API call (200 / 401 / 403 / 422 / 429)। একাধিক application থাকলে
উপরের তালিকা থেকে একটা বেছে শুধু তার log দেখা যায়।

---

## 3. API reference

### `POST /api/v1/service/sso/initiate`

Called by the partner app's **server**. HTTPS only.

**URL**

```
https://hr.credencegroupbd.com/api/v1/service/sso/initiate
```

**Headers**

| Header | Required | Value |
|---|---|---|
| `X-App-Id` | yes | The App ID CredenceHR gave this application, e.g. `360erp_3f9a1c2b7d4e8a01` |
| `X-App-Secret` | yes | The 64-character App Secret |
| `Content-Type` | yes | `application/json` |
| `Accept` | recommended | `application/json` |

**Body (JSON)**

| Field | Required | Type | Notes |
|---|---|---|---|
| `email` | **yes** | string | The person's CredenceHR login email **or** their office email in CredenceHR |
| `employee_id` | **yes** | string | Their Employee ID in CredenceHR (e.g. `CPL-0101`). Must be the **same person** as `email` |
| `name` | no | string | Not used for matching |
| `request_ip` | no | string | The person's own IP, for the log |
| `redirect_path` | no | string | Accepted for compatibility; CredenceHR always opens the Dashboard |

```json
{
  "email": "someone@credencehousinglimited.com",
  "employee_id": "CPL-0101",
  "name": "Someone",
  "request_ip": "103.120.10.5"
}
```

**Success — `200 OK`**

```json
{
  "forward_url": "https://hr.credencegroupbd.com/sso/consume/3f9a1c...e8a0 (64 hex characters)",
  "expires_in": 120
}
```

`expires_in` is in seconds (the application's "Link valid for" setting).

**Errors**

All errors are JSON with a `message`; `422` also has `errors` per field. The
gate's answers (401 / 403 / 429) are the same for every Service API call and
also carry `"status": "error"`.

| HTTP | `message` | Meaning |
|---|---|---|
| 401 | `Missing API credentials header.` | `X-App-Id` or `X-App-Secret` header missing |
| 401 | `Unauthorized / Invalid API key.` | Unknown App ID, wrong secret (or the secret was replaced), or the application is switched off |
| 403 | `HTTPS required.` | Called over plain http |
| 403 | `IP Address not allowed.` | The caller's IP is not in the application's IP list; the body also has `your_ip` (the address CredenceHR saw) |
| 403 | `This API client has no permission for this route.` | `sso.initiate` isn't ticked for the application |
| 422 | `The given data was invalid.` | `email` / `employee_id` missing or malformed — see `errors` |
| 422 | `No CredenceHR account matches this email and employee ID.` | No one, or not the same person, or no CredenceHR login |
| 422 | `This employee is not active.` | The employee is marked inactive |
| 422 | `This account is blocked.` | The CredenceHR account is blocked |
| 429 | `Rate limit exceeded for this API client.` | Over the application's per-minute limit; wait the `Retry-After` header's seconds (also `retry_after` in the body) |
| 500 | `SSO request could not be initiated.` | Unexpected error (details only in the server log) |

Every successful answer has `X-RateLimit-Limit` and `X-RateLimit-Remaining` headers.

```json
{
  "message": "The given data was invalid.",
  "errors": {
    "email": ["The email field is required."],
    "employee_id": ["The employee id field is required."]
  }
}
```

---

## 4. The sign-in link

Send the person's browser to `forward_url` — a redirect or a new tab.

- Works **once**, within `expires_in` seconds. A second open, or a late one, shows
  *"This sign-in link has expired or was already used…"* and a **Sign in with password** button.
- The token is removed from the address bar as soon as the page opens.
- The sign-in passes **exactly the same checks as a password sign-in** (blocked
  account, mobile-app access, the one-phone limit, workspace, new-joiner login…).
  If one fails, the page shows the reason.
- On success the person lands on the **Dashboard**. If someone else was signed in
  on that browser, that sign-in is ended first.
- **Android phone browser:** the page asks *Open in the CredenceHR app* (opens the
  installed app with `credencehr://sso/consume/<token>`) or *Continue in the
  browser*. In the app the person allows location, as for a password sign-in.
- iPhone and computers: signs in straight away in the browser.

---

## 5. Who can be signed in

The person is found by **both** `email` and `employee_id`, and must:

- have an Employee record in CredenceHR **linked to a CredenceHR login**,
- have that `employee_id`, and that `email` as their login email or office email
  (letters' case and spaces around the email don't matter),
- be an **active** employee,
- not be blocked.

Superadmin accounts can be signed in this way too (if they have an Employee record).
**No account is ever created** — someone without a CredenceHR login gets `422`.

---

## 6. Code examples

### PHP (Laravel)

```php
use Illuminate\Support\Facades\Http;

$res = Http::withHeaders([
    'X-App-Id'     => config('services.credencehr.app_id'),
    'X-App-Secret' => config('services.credencehr.secret'),
])->acceptJson()->timeout(10)->post('https://hr.credencegroupbd.com/api/v1/service/sso/initiate', [
    'email'       => $user->email,
    'employee_id' => $user->employee_id,
    'name'        => $user->name,
    'request_ip'  => request()->ip(),
]);

if ($res->ok()) {
    return redirect()->away($res->json('forward_url'));
}
return back()->withErrors($res->json('message') ?? 'CredenceHR sign-in failed');
```

### Node.js

```js
const r = await fetch('https://hr.credencegroupbd.com/api/v1/service/sso/initiate', {
  method: 'POST',
  headers: {
    'X-App-Id': process.env.CREDENCEHR_APP_ID,
    'X-App-Secret': process.env.CREDENCEHR_APP_SECRET,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  },
  body: JSON.stringify({ email: user.email, employee_id: user.employeeId, request_ip: req.ip })
});
const data = await r.json();
if (r.ok) res.redirect(data.forward_url);
else res.status(r.status).send(data.message);
```

### Python

```python
import os, requests

r = requests.post(
    "https://hr.credencegroupbd.com/api/v1/service/sso/initiate",
    headers={"X-App-Id": os.environ["CREDENCEHR_APP_ID"], "X-App-Secret": os.environ["CREDENCEHR_APP_SECRET"]},
    json={"email": user.email, "employee_id": user.employee_id},
    timeout=10,
)
if r.ok:
    return redirect(r.json()["forward_url"])
```

### curl / PowerShell

```bash
curl -X POST https://hr.credencegroupbd.com/api/v1/service/sso/initiate \
  -H "X-App-Id: <app id>" -H "X-App-Secret: <secret>" -H "Content-Type: application/json" \
  -d '{"email":"someone@credencehousinglimited.com","employee_id":"CPL-0101"}'
```

```powershell
$h = @{ "X-App-Id" = "<app id>"; "X-App-Secret" = "<secret>" }
$b = '{"email":"someone@credencehousinglimited.com","employee_id":"CPL-0101"}'
Invoke-RestMethod -Method Post -Uri "https://hr.credencegroupbd.com/api/v1/service/sso/initiate" -Headers $h -ContentType "application/json" -Body $b
```

Keep the App ID and Secret in the partner server's configuration (e.g. `.env`),
never in front-end code or a mobile app.

---

## 7. Testing

### Postman
1. **POST** `https://hr.credencegroupbd.com/api/v1/service/sso/initiate`
   (on a test server reached by its IP: `http://<ip>:3000/...` — see the note below).
2. **Headers:** `X-App-Id`, `X-App-Secret`, `Content-Type: application/json`.
3. **Body → raw → JSON:** `{ "email": "...", "employee_id": "..." }` of a real
   employee who has a CredenceHR login.
4. **Send** → copy `forward_url` → open it within 2 minutes in a **private / incognito**
   window (so your own sign-in isn't replaced) → that person's Dashboard opens.

> **Test server on plain http** (e.g. `http://192.168.x.x:3000`): `https://` with port
> 3000 doesn't work (the server itself speaks http), and http is refused with
> `HTTPS required.` For a test only, put `SSO_ALLOW_HTTP="1"` in that server's
> `.env` and restart; remove it afterwards. `http://localhost` is always allowed.

### Checklist

| Do | Expect |
|---|---|
| Correct request | `200` + `forward_url`; opening it → Dashboard as that person |
| Open the same link again | "expired or was already used" |
| Open it after the link life | same |
| Change one character of the secret | `401 Unauthorized / Invalid API key.` |
| Another person's employee ID with this email | `422 No CredenceHR account matches…` |
| Empty body `{}` | `422` with the missing fields |
| Switch the application off | `401 Unauthorized / Invalid API key.` |
| Put another IP in its IP list | `403 IP Address not allowed.` |
| Call over http (not localhost) | `403 HTTPS required.` |
| Block the account, then open a fresh link | the page says the account is blocked |

Then check **Show recent sign-ins and calls** in the settings.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Postman: SSL error / "Could not get response" | `https://` with `:3000` — use the domain (`https://hr…`) or `http://<ip>:3000` |
| `404` / `Not found` | That server doesn't have this version of CredenceHR yet |
| `403 HTTPS required.` on the live domain | Nginx doesn't pass the scheme on: add `proxy_set_header X-Forwarded-Proto $scheme;` and reload Nginx |
| `401 Unauthorized / Invalid API key.` though the secret looks right | Spaces copied before/after it, or someone pressed **New secret** |
| `422 …email field is required` though it's in the body | The body wasn't sent as JSON — Body → raw → JSON, and the `Content-Type` header |
| `422 No CredenceHR account matches…` | Email and employee ID aren't the same person, or the employee has no CredenceHR login (Employees → link the login) |
| `forward_url` starts with the wrong address | Set `PUBLIC_APP_URL` in the server's `.env` (e.g. `https://hr.credencegroupbd.com`) and restart |
| `429` | Over the per-minute limit — wait a minute or raise it in the settings |
| Link opens the login page with "expired" | Opened twice (some chat apps / email scanners open links first), or later than the link life |
| Android: "Open in the CredenceHR app" does nothing | The installed app is older than this feature — install the latest APK, or use *Continue in the browser* |

---

## 9. Security

- **Server to server only.** The secret never goes to a browser or a phone app.
- **HTTPS only**, per-application **IP list**, **per-minute limit**, and a per-application
  **route permission** (`sso.initiate`).
- **Secrets:** 64 random characters, stored **only as a SHA-256 hash**, compared in
  constant time. Shown once; **New secret** replaces it and the old one stops at once.
- **Links:** a 256-bit (64 hex) one-time token, stored only as a hash, valid
  30–600 s (default 120), used up in a single step — it can never be used twice —
  and taken out of the address bar at once. Sign-in attempts are limited per IP.
- **Same rules as a password sign-in** (`finishLogin()`): blocked account, mobile-app
  access, one-phone limit, workspace, onboarding. No account is ever created.
- **Logs:** every API call (refused ones too) → `api_access_logs`; every sign-in
  attempt (good or bad) → `sso_login_logs`. Shown in the settings, per application.
- **Only a Superadmin** can add, change, switch off or remove applications.

Tables (see `docs/architecture/database/data-dictionary.md`): `api_clients`,
`sso_login_requests`, `api_access_logs`, `sso_login_logs`.

---

## 10. Server requirements

In the CredenceHR server's `.env`:

```
PUBLIC_APP_URL="https://hr.credencegroupbd.com"   # forward_url is built on this
# SSO_ALLOW_HTTP="1"                              # test servers on plain http only
```

In Nginx (in front of CredenceHR):

```
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
```

Opening the Android app from a phone browser needs the APK built with this
feature (Android build #41 or later).

---

## 11. Service API — lists

Read-only lists for a partner **server**, with the same App ID / App Secret,
HTTPS, IP list and per-minute limit as sign-in (section 3). Each list has its
own permission name; the Superadmin ticks it under **May use** (section 2).
Only the records of the **application's own company** come back.

**Base URL:** `https://hr.credencegroupbd.com/api` — every path below is relative to it.

| # | API | Method and path | Permission name |
|---|---|---|---|
| 1 | Sign-in (SSO) – initiate | `POST /v1/service/sso/initiate` | `sso.initiate` |
| 2 | User list | `GET /v1/service/users` | `service.users.list` |
| 3 | Department list | `GET /v1/service/departments` | `service.departments.list` |
| 4 | Designation list | `GET /v1/service/designations` | `service.designations.list` |
| 5 | Branch list | `GET /v1/service/branches` | `service.branches.list` |
| 6 | Project list | `GET /v1/service/projects` | `service.projects.list` |

Headers for every call: `X-App-Id`, `X-App-Secret`, `Accept: application/json`.

**Quick test** (needs `service.departments.list`):

```bash
curl -s -i "https://hr.credencegroupbd.com/api/v1/service/departments" \
  -H "X-App-Id: YOUR_APP_ID" -H "X-App-Secret: YOUR_APP_SECRET" -H "Accept: application/json"
```

`200` means the keys, HTTPS and IP list are fine. Errors 401 / 403 / 429 / 500
are the table in section 3; a wrong query parameter is `422`:

```json
{ "status": "error", "message": "Validation failed.", "errors": { "per_page": ["The per page field must not be greater than 100."] } }
```

A `500` here is `{ "status": "error", "message": "Server error." }`.

### `GET /v1/service/users`

The **employees** of the application's company (CredenceHR's Employee records;
`id` is the Employee record's id — many employees have no login).

| Parameter | Description |
|---|---|
| `per_page` | 1–100 (default 25) |
| `page` | Page number (default 1) |
| `status` | `1` active, `0` inactive. Left out: **both** |
| `name`, `employee_id`, `email`, `phone` | Part of the value (contains) |
| `dept_id`, `branch_id`, `designation_id` | Exact id from the lists below |

```json
{
  "status": "success",
  "data": [
    {
      "id": 15,
      "employee_id": "CPL-0101",
      "name": "Someone",
      "email": "someone@credencehousinglimited.com",
      "phone": "01700000000",
      "status": 1,
      "joining_date": "2024-09-12",
      "department":  { "id": 3, "name": "MIS" },
      "branch":      { "id": 1, "name": "Head Office" },
      "designation": { "id": 7, "name": "Senior Executive" }
    }
  ],
  "meta": { "current_page": 1, "last_page": 4, "per_page": 25, "total": 92 }
}
```

- `email` is the **office** email and `phone` the **Contact No.** (office number)
  on the Employee record — never the personal mobile or personal email.
- Nothing else leaves CredenceHR through this API: no salary, NID, address,
  bank or family details.
- `department` / `branch` / `designation`: `id` is `null` when the employee has
  only a typed name (e.g. imported) that is not in the list; `name` is `null`
  when there is none at all.
- Sorted by name. To fetch everyone, ask `per_page=100` and walk `page` up to
  `meta.last_page`.

### `GET /v1/service/departments`, `/designations`, `/branches`

The whole list in one answer, sorted by name.

| Parameter | Description |
|---|---|
| `status` | `1` active only (**default**), `0` inactive only, `all` both |
| `name` | Part of the name |

| List | Fields | Notes |
|---|---|---|
| Departments | `id`, `name`, `code`, `status` | Only the application's company. CredenceHR keeps no department codes: `code` is always `null` |
| Designations | `id`, `name`, `status` | One list for the whole group; deleted / merged ones are left out |
| Branches | `id`, `name`, `status` | Only the application's company; an archived branch is `status: 0` |

```json
{ "status": "success", "data": [ { "id": 3, "name": "MIS", "code": null, "status": 1 } ], "meta": { "total": 1 } }
```

### `GET /v1/service/projects`

Project sites, the whole list in one answer, sorted by name. Same `status` and
`name` parameters as above. Only the application's company; an archived
project is `status: 0`.

| Field | Description |
|---|---|
| `id`, `name`, `status` | As for branches |
| `address` | The site's street address as typed in CredenceHR, or `null` |
| `location` | The site's map pin: `lat`, `lng` and `radius_m` (check-in circle in metres, may be `null`); `null` when no pin is set |

```json
{ "status": "success", "data": [ { "id": 1, "name": "Head Office", "status": 1, "address": "Plot 7, Road 3, Uttara, Dhaka", "location": { "lat": 23.7806, "lng": 90.4074, "radius_m": 300 } } ], "meta": { "total": 1 } }
```

### Example (Node.js 18+)

```js
const res = await fetch('https://hr.credencegroupbd.com/api/v1/service/users?per_page=100&page=1&status=1', {
  headers: { 'X-App-Id': process.env.CREDENCEHR_APP_ID, 'X-App-Secret': process.env.CREDENCEHR_APP_SECRET, Accept: 'application/json' },
});
const body = await res.json();
if (!res.ok) throw new Error(`CredenceHR ${res.status}: ${body.message}`);
console.log(body.meta.total, body.data[0]);
```

### Example (PHP, Laravel)

```php
$users = Http::withHeaders([
        'X-App-Id'     => config('services.credencehr.app_id'),
        'X-App-Secret' => config('services.credencehr.app_secret'),
    ])->acceptJson()->timeout(15)
    ->get('https://hr.credencegroupbd.com/api/v1/service/users', ['per_page' => 100, 'page' => 1])
    ->throw()->json();
```

### Changelog

| Date | Change |
|---|---|
| 2026-12-10 | New `GET /v1/service/projects` (`service.projects.list`): project sites with address and map pin. Off for every application until ticked. |
| 2026-12-08 | Service API lists (users, departments, designations, branches) with per-application permission ticks and company. The gate's error messages now follow the common partner API wording (`Missing API credentials header.`, `Unauthorized / Invalid API key.`, `HTTPS required.`, `IP Address not allowed.`, `This API client has no permission for this route.`, `Rate limit exceeded for this API client.`) with `X-RateLimit-*` and `Retry-After` headers. Status codes are unchanged. |
