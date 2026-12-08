// Credence Mail — the send queue (Outbox). A fake SMTP server on 127.0.0.1:2526 that can accept, be down,
// answer a temporary error (451), refuse for good (550 on RCPT) or be slow. The dev server must run with
// MAIL_SEND_INLINE_WAIT_MS=3000 and MAIL_SEND_QUEUE_TICK_MS=2000 (see the header of the test log).
//   1 sent        mail server up: Send answers 201 "sent", the mail is in Sent, the server got it once
//   2 down        unreachable: 202, stays in the Outbox (queued, try 1 of 6, next try ~1 min), Outbox count 1;
//                 when the time comes and the server is back, the worker sends it -> Sent
//   3 temporary   451: kept for another try; "Send now" sends it once the server is fine again
//   4 permanent   550: 502, back in Drafts with the reason, not retried
//   5 cancel      a waiting mail -> Cancel sending -> Drafts; the worker never sends it afterwards
//   6 give up     6 failed tries -> Drafts + an Alert "Mail not sent"
//   7 restart     a mail left 'sending' by a stopped server (claimed 11 min ago) is sent again by the worker
//   8 once        two "Send now" at the same moment -> the mail server gets it exactly once
//   9 slow        a slow mail server: 202 while it is still sending, then it lands in Sent
//  10 scheduled   a scheduled mail whose time has come goes through the queue -> Sent
//  11 delete      deleting a waiting mail removes it; one being sent can't be deleted (409)
//  12 access      another account can't touch it (404); an account without Mail gets 403
//  13 UI          Outbox folder with its count, the row status, the reader banner with Send now / Cancel sending
const net = require('net');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const KEY = Buffer.from('0'.repeat(64), 'hex'); // MAIL_ENCRYPTION_KEY of the dev server
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const J = { 'content-type': 'application/json' };
const PASS = 'Mq#2026pass';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const enc = (plain) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const e = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return `v1:${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${e.toString('hex')}`; };

// ---- fake SMTP --------------------------------------------------------------
const smtp = { mode: 'ok', got: [], slowMs: 0, server: null };
function startSmtp() {
  return new Promise((res) => {
    smtp.server = net.createServer((sock) => {
      let data = false, buf = '', body = '';
      sock.write('220 fake ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString('latin1');
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              const answer = () => {
                if (smtp.mode === 'temp') return sock.write('451 4.3.0 Try again later\r\n');
                smtp.got.push(body); body = '';
                sock.write('250 2.0.0 queued\r\n');
              };
              smtp.slowMs ? setTimeout(answer, smtp.slowMs) : answer();
            } else body += line + '\n';
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO') sock.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
          else if (cmd === 'HELO') sock.write('250 fake\r\n');
          else if (cmd === 'AUTH') sock.write('235 2.7.0 ok\r\n');
          else if (cmd === 'MAIL') sock.write('250 2.1.0 ok\r\n');
          else if (cmd === 'RCPT') sock.write(smtp.mode === 'perm' ? '550 5.1.1 No such user here\r\n' : '250 2.1.5 ok\r\n');
          else if (cmd === 'DATA') { data = true; sock.write('354 go ahead\r\n'); }
          else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
          else if (cmd === 'RSET' || cmd === 'NOOP') sock.write('250 ok\r\n');
          else sock.write('502 5.5.2 what\r\n');
        }
      });
      sock.on('error', () => {});
    });
    smtp.server.listen(2526, '127.0.0.1', res);
  });
}
const stopSmtp = () => new Promise((r) => (smtp.server ? smtp.server.close(() => r()) : r()));
const gotSubject = (s) => smtp.got.filter((b) => b.includes(`Subject: ${s}`)).length;

async function person(SA, tag, n, mail = true) {
  const email = `mq.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Mq ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_mail=${mail ? 1 : 0} WHERE id=${uid}`);
  let acc = 0;
  if (mail) {
    // A mailbox on the fake server (IMAP on a closed port: the Sent copy on the server is skipped, as on any IMAP error).
    sql(`INSERT INTO mail_accounts (user_id, email, display_name, provider, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, is_default)
         VALUES (${uid}, '${email}', 'Mq ${n}', 'custom', '127.0.0.1', 1, 0, '127.0.0.1', 2526, 0, '${email}', '${enc('pw')}', 1)`);
    acc = Number(sql(`SELECT id FROM mail_accounts WHERE user_id=${uid}`));
  }
  return { uid, email, acc, auth: await login(email, PASS) };
}
const row = (id) => {
  const [labels, state, attempts, next, err] = sql(`SELECT labels_json, IFNULL(send_state,'-'), send_attempts, IFNULL(TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), next_attempt_at),'-'), IFNULL(send_error,'-') FROM mail_messages WHERE id=${id}`).split('\t');
  return { labels: JSON.parse(labels || '[]'), state, attempts: Number(attempts), nextIn: next, err };
};
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(500); } return false; };
const dueNow = (id) => sql(`UPDATE mail_messages SET next_attempt_at = UTC_TIMESTAMP() WHERE id=${id}`);

(async () => {
  await startSmtp();
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const u = await person(SA.token, tag, 'a'), other = await person(SA.token, tag, 'b'), noMail = await person(SA.token, tag, 'c', false);
  const send = (subject, extra = {}) => api(u.auth.token, '/api/mail/send', 'POST', { accountId: u.acc, to: 'someone@outside.test', subject, body: `<p>${subject}</p>`, ...extra });

  console.log('--- 1 sent');
  let r = await send('Q1 ' + tag);
  ok(r.s === 201 && r.j.delivery?.external === 1, 'Send answers 201 with the delivery');
  ok(row(r.j.id).labels.includes('Sent') && row(r.j.id).state === '-', 'it is in Sent, nothing left in the queue');
  ok(gotSubject('Q1 ' + tag) === 1, 'the mail server got it once');

  console.log('--- 2 down');
  await stopSmtp();
  r = await send('Q2 ' + tag);
  const q2 = r.j.id;
  ok(r.s === 202 && r.j.queued === true && r.j.sendState === 'queued', 'unreachable: 202, queued');
  let x = row(q2);
  ok(x.labels.includes('Outbox') && x.attempts === 1 && Number(x.nextIn) > 30 && Number(x.nextIn) <= 61, `in the Outbox, try 1, next try in ~1 min (${x.nextIn}s)`);
  ok(/Try 1 of 6/.test(x.err), 'the reason says try 1 of 6: ' + x.err.slice(0, 80));
  ok((await api(u.auth.token, `/api/mail/counts?accountId=${u.acc}`)).j.outbox === 1, 'the Outbox count is 1');
  const list = await api(u.auth.token, `/api/mail/messages?accountId=${u.acc}&label=Outbox`);
  ok(list.j.items?.some((m) => m.id === q2 && m.sendState === 'queued' && m.nextAttemptAt), 'the Outbox list shows it with its state and next try');
  await startSmtp();
  dueNow(q2);
  ok(await until(() => row(q2).labels.includes('Sent')), 'when its time comes and the server is back, the worker sends it -> Sent');
  ok(gotSubject('Q2 ' + tag) === 1, 'the mail server got it once');

  console.log('--- 3 temporary');
  smtp.mode = 'temp';
  r = await send('Q3 ' + tag);
  const q3 = r.j.id;
  ok(r.s === 202 && row(q3).state === 'queued' && /451/.test(row(q3).err), '451: kept for another try');
  smtp.mode = 'ok';
  r = await api(u.auth.token, `/api/mail/messages/${q3}/send-now`, 'POST');
  ok(r.s === 201 && row(q3).labels.includes('Sent') && gotSubject('Q3 ' + tag) === 1, '"Send now" sends it at once');
  ok((await api(u.auth.token, `/api/mail/messages/${q3}/send-now`, 'POST')).s === 409, '"Send now" on a sent mail = 409');

  console.log('--- 4 permanent');
  smtp.mode = 'perm';
  r = await send('Q4 ' + tag);
  const q4 = Number(sql(`SELECT id FROM mail_messages WHERE user_id=${u.uid} AND subject='Q4 ${tag}'`));
  x = row(q4);
  ok(r.s === 502 && /550/.test(r.j.error) && /Drafts/.test(r.j.error), '550: 502 "kept in Drafts"');
  ok(x.labels.includes('Drafts') && x.state === '-' && x.attempts === 1, 'back in Drafts, not queued, tried once');
  smtp.mode = 'ok';

  console.log('--- 5 cancel');
  await stopSmtp();
  const q5 = (await send('Q5 ' + tag)).j.id;
  r = await api(u.auth.token, `/api/mail/messages/${q5}/cancel-send`, 'POST');
  ok(r.s === 200 && row(q5).labels.includes('Drafts') && row(q5).state === '-', 'Cancel sending -> Drafts');
  ok((await api(u.auth.token, `/api/mail/messages/${q5}/cancel-send`, 'POST')).s === 409, 'cancel again = 409');
  await startSmtp();
  dueNow(q5); await wait(5000);
  ok(gotSubject('Q5 ' + tag) === 0 && row(q5).labels.includes('Drafts'), 'the worker never sends a cancelled mail');

  console.log('--- 6 give up');
  await stopSmtp();
  const q6 = (await send('Q6 ' + tag)).j.id;
  for (let t = 2; t <= 6; t++) {
    dueNow(q6);
    await until(() => row(q6).attempts >= t || row(q6).labels.includes('Drafts'));
  }
  x = row(q6);
  ok(x.labels.includes('Drafts') && x.state === '-' && x.attempts === 6, `after 6 tries: back in Drafts (tries ${x.attempts})`);
  ok(Number(sql(`SELECT COUNT(*) FROM alerts WHERE user_id=${u.uid} AND title='Mail not sent' AND related_id=${q6}`)) === 1, 'and an Alert "Mail not sent"');
  await startSmtp();

  console.log('--- 7 restart');
  await stopSmtp();
  const q7 = (await send('Q7 ' + tag)).j.id;
  await startSmtp();
  sql(`UPDATE mail_messages SET send_state='sending', send_claimed_at = UTC_TIMESTAMP() - INTERVAL 11 MINUTE WHERE id=${q7}`);
  ok(await until(() => row(q7).labels.includes('Sent')), 'a mail left "sending" by a stopped server is sent again');
  ok(gotSubject('Q7 ' + tag) === 1, 'once');

  console.log('--- 8 once');
  await stopSmtp();
  const q8 = (await send('Q8 ' + tag)).j.id;
  await startSmtp();
  smtp.slowMs = 1500;
  const both = await Promise.all([1, 2].map(() => api(u.auth.token, `/api/mail/messages/${q8}/send-now`, 'POST')));
  smtp.slowMs = 0;
  await until(() => row(q8).labels.includes('Sent'));
  ok(gotSubject('Q8 ' + tag) === 1, `two "Send now" at once -> sent exactly once (answers ${both.map((b) => b.s).join(', ')})`);

  console.log('--- 9 slow');
  smtp.slowMs = 6000;
  r = await send('Q9 ' + tag);
  ok(r.s === 202 && r.j.sendState === 'sending', 'a slow server: 202 while it is still sending');
  ok(await until(() => row(r.j.id).labels.includes('Sent')), 'then it lands in Sent');
  smtp.slowMs = 0;

  console.log('--- 10 scheduled');
  const later = new Date(Date.now() + 5 * 60_000).toISOString();
  const q10 = (await send('Q10 ' + tag, { scheduledAt: later })).j.id;
  ok(row(q10).labels.includes('Scheduled'), 'scheduled');
  sql(`UPDATE mail_messages SET scheduled_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id=${q10}`);
  ok(await until(() => row(q10).labels.includes('Sent'), 75000), 'its time comes -> through the queue -> Sent');

  console.log('--- 11 delete');
  await stopSmtp();
  const q11 = (await send('Q11 ' + tag)).j.id;
  ok((await api(u.auth.token, `/api/mail/messages/${q11}`, 'DELETE')).s === 200 && sql(`SELECT COUNT(*) FROM mail_messages WHERE id=${q11}`) === '0', 'deleting a waiting mail removes it');
  const q11b = (await send('Q11b ' + tag)).j.id;
  sql(`UPDATE mail_messages SET send_state='sending', send_claimed_at=UTC_TIMESTAMP() WHERE id=${q11b}`);
  ok((await api(u.auth.token, `/api/mail/messages/${q11b}`, 'DELETE')).s === 409, 'one being sent cannot be deleted (409)');
  sql(`UPDATE mail_messages SET send_state='queued', send_claimed_at=NULL, next_attempt_at = UTC_TIMESTAMP() + INTERVAL 1 HOUR WHERE id=${q11b}`);

  console.log('--- 12 access');
  ok((await api(other.auth.token, `/api/mail/messages/${q11b}/send-now`, 'POST')).s === 404, "another account can't Send now (404)");
  ok((await api(other.auth.token, `/api/mail/messages/${q11b}/cancel-send`, 'POST')).s === 404, "another account can't cancel (404)");
  ok((await api(noMail.auth.token, `/api/mail/messages/${q11b}/send-now`, 'POST')).s === 403, 'an account without Mail = 403');

  console.log('--- 13 UI');
  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(([t, usr]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(usr)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [u.auth.token, u.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/self/mail', { waitUntil: 'domcontentloaded' });
  const outboxBtn = p.getByRole('button', { name: /^Outbox/ }).first();
  ok(await outboxBtn.waitFor({ timeout: 60000 }).then(() => true, () => false), 'the Outbox folder shows while a mail waits');
  ok((await outboxBtn.textContent()).includes('1'), 'with its count (1)');
  await outboxBtn.click(); await p.waitForTimeout(2000);
  ok((await p.getByTestId('outbox-row-status').first().textContent()).includes('will try again'), 'the row says when it will try again');
  await p.getByText('Q11b ' + tag).first().click(); await p.waitForTimeout(2000);
  ok(await p.getByTestId('outbox-banner').isVisible(), 'the reader shows the Outbox banner');
  await p.screenshot({ path: `${OUT}/mail-outbox.png` });
  await startSmtp();
  await p.getByTestId('outbox-send-now').click();
  ok(await until(() => row(q11b).labels.includes('Sent')), 'Send now in the reader sends it');
  await p.waitForTimeout(2500);
  ok((await p.getByRole('button', { name: /^Outbox/ }).count()) <= 1, 'the Outbox empties');
  ok(!errs.length, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await bro.close();
  await stopSmtp();

  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
