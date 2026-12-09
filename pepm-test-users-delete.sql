-- =====================================================================
-- PEPM-এর পুরনো test login মোছা (46টা) — 9 Dec 2026
-- File: Project_name_users_not_linked_to_employee.xlsx
-- 1246 "Claim Disbursement ID" বাদ রাখা হয়েছে (মানুষ নয়, claim report-এর label)।
--
-- চালানোর আগে: database-এর একটা backup নিন (mysqldump)।
-- ধাপ ১ আর ২ শুধু দেখায়, আসল data কিছু বদলায় না (দুটো ছোট tmp_ table বানায়, শেষে মুছে দেবেন)। ধাপ ৩ মোছে — শেষে COMMIT না দিলে
-- কিছুই স্থায়ী হয় না।
-- =====================================================================

-- ---------- ধাপ ১: কোন login-গুলো মোছা হবে ----------
DROP TABLE IF EXISTS tmp_del_users;
DROP TABLE IF EXISTS tmp_keep_users;
CREATE TABLE tmp_del_users (id INT PRIMARY KEY);
CREATE TABLE tmp_keep_users (id INT PRIMARY KEY);
INSERT INTO tmp_del_users (id) VALUES
 (16),(17),(18),(19),(20),(21),(22),(23),(24),(25),(26),(27),(28),(29),(30),(31),
 (32),(33),(34),(35),(36),(37),(38),(39),(40),(42),(43),(44),(45),(46),(47),(48),
 (49),(50),(51),(52),(53),(54),(55),(56),(62),(63),(64),(65),(69),(87);
-- Admin / Superadmin কখনো মুছবে না
DELETE d FROM tmp_del_users d JOIN users u ON u.id = d.id WHERE u.role <> 'user';

-- এখানে 46টা সারি আসা উচিত — নাম/username sheet-এর সাথে মিলিয়ে নিন
SELECT u.id, u.username, u.name, u.role, u.is_blocked
  FROM users u JOIN tmp_del_users d ON d.id = u.id ORDER BY u.id;

-- ---------- ধাপ ২: এদের পেছনে কোথাও record আছে কি না ----------
-- delete_rule = RESTRICT লেখা কোনো সারি এলে সেই login মুছবে না (ধাপ ৩ error দেবে)।
-- CASCADE / SET NULL হলে login-এর সাথে ওগুলো নিজেরাই মুছে / খালি হয়ে যাবে।
-- কিছুই না এলে: কোথাও কিছু নেই।
SET SESSION group_concat_max_len = 1000000;
SELECT GROUP_CONCAT(
         CONCAT('SELECT ''', k.TABLE_NAME, '.', k.COLUMN_NAME, ''' AS where_found, ''', r.DELETE_RULE,
                ''' AS delete_rule, COUNT(*) AS n FROM `', k.TABLE_NAME, '` WHERE `', k.COLUMN_NAME,
                '` IN (SELECT id FROM tmp_del_users)')
         SEPARATOR ' UNION ALL ')
  INTO @chk
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN information_schema.REFERENTIAL_CONSTRAINTS r
    ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
 WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'users' AND k.REFERENCED_COLUMN_NAME = 'id';
SET @chk = CONCAT('SELECT * FROM (', @chk, ') x WHERE n > 0 ORDER BY delete_rule, n DESC');
PREPARE s FROM @chk; EXECUTE s; DEALLOCATE PREPARE s;

-- যাদের পেছনে রাখার মতো record আছে (RESTRICT), তারা মুছবে না — আলাদা করে রাখা হলো
SELECT GROUP_CONCAT(
         CONCAT('SELECT `', k.COLUMN_NAME, '` FROM `', k.TABLE_NAME, '` WHERE `', k.COLUMN_NAME, '` IN (SELECT id FROM tmp_del_users)')
         SEPARATOR ' UNION ')
  INTO @keep
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN information_schema.REFERENTIAL_CONSTRAINTS r
    ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
 WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'users' AND k.REFERENCED_COLUMN_NAME = 'id'
   AND r.DELETE_RULE IN ('RESTRICT', 'NO ACTION');
SET @keep = CONCAT('INSERT IGNORE INTO tmp_keep_users (id) ', @keep);
PREPARE s FROM @keep; EXECUTE s; DEALLOCATE PREPARE s;
DELETE FROM tmp_del_users WHERE id IN (SELECT id FROM tmp_keep_users);

-- এগুলো মুছবে না (record আছে) — দরকার হলে Users পাতা থেকে Block করুন
SELECT u.id, u.username, u.name FROM users u JOIN tmp_keep_users k ON k.id = u.id ORDER BY u.id;
-- এতগুলো মুছবে:
SELECT COUNT(*) AS will_delete FROM tmp_del_users d JOIN users u ON u.id = d.id;

-- team-এর head হিসেবে আছে কি না (এটা ধাপ ৩-এ খালি করা হবে)
SELECT t.id AS team_id, t.name AS team, t.supervisor_user_id
  FROM department_teams t WHERE t.supervisor_user_id IN (SELECT id FROM tmp_del_users);

-- ---------- ধাপ ৩: মোছা (transaction-এর ভেতরে) ----------
START TRANSACTION;

-- employee-র সাথে জোড়া থাকলে খুলে দেওয়া, team-এর head থেকে সরানো
UPDATE all_employees    SET user_id = NULL            WHERE user_id IN (SELECT id FROM tmp_del_users);
UPDATE department_teams SET supervisor_user_id = NULL WHERE supervisor_user_id IN (SELECT id FROM tmp_del_users);

-- এই login-গুলোর অনুমতি, sign-in, device
DELETE FROM user_project_permissions            WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM admin_module_permissions            WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM admin_module_permission_layers      WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM attendance_report_department_access WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM leave_application_department_access WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM bill_claim_department_access        WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM duty_roster_department_access       WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM claim_department_access             WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM tracking_department_access          WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM tracking_employee_access            WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_company_access                 WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_attendance_projects            WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_app_access                     WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_profile_details                WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_sessions                       WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_devices                        WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM user_device_requests                WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM web_push_subscriptions              WHERE user_id IN (SELECT id FROM tmp_del_users);
DELETE FROM chat_push_tokens                    WHERE user_id IN (SELECT id FROM tmp_del_users);

-- login নিজেই
DELETE FROM users WHERE role = 'user' AND id IN (SELECT id FROM tmp_del_users);
SELECT ROW_COUNT() AS deleted_logins;   -- উপরের will_delete-এর সমান আসা উচিত

-- সব ঠিক থাকলে (উপরে কোনো error নেই, সংখ্যা মিলেছে):
--     COMMIT;
-- কোনো error এলে বা সংখ্যা না মিললে:
--     ROLLBACK;
-- তারপর:
--     DROP TABLE tmp_del_users; DROP TABLE tmp_keep_users;
