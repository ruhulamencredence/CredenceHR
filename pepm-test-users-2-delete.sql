-- =====================================================================
-- ভাগ ২ / ২ — মোছা। আগে ভাগ ১ চালিয়ে ফল দেখে নিন।
-- চালানোর আগে database-এর backup নিন (phpMyAdmin → Export)।
-- শুধু ভাগ ১-এ বাছা login-গুলো (tmp_del_users) মুছবে।
-- পুরোটা একটা transaction: মাঝে কোনো error এলে কিছুই মুছবে না।
-- =====================================================================

START TRANSACTION;

-- employee-র সাথে জোড়া খোলা, team head থেকে সরানো
UPDATE all_employees    SET user_id = NULL            WHERE user_id IN (SELECT id FROM tmp_del_users);
UPDATE department_teams SET supervisor_user_id = NULL WHERE supervisor_user_id IN (SELECT id FROM tmp_del_users);

-- অনুমতি, session, device, chat সদস্যপদ, notice-পড়া ইত্যাদি
DELETE FROM `admin_module_permission_layers` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `admin_module_permissions` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `alerts` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `attendance_report_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `bill_claim_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_link_optout` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_lists` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_message_hidden` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_message_reactions` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_poll_votes` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_push_tokens` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_room_members` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_room_reads` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_room_settings` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_starred_messages` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `chat_wallpapers` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `claim_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `duty_roster_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `esign_otps` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `feedback_prompts` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `fingerprint_logins` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `leave_application_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `notice_dismissals` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `notice_reads` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `notice_targets` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `password_reset_codes` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `password_reset_requests` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `profile_photo_requests` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `ride_saved_places` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `tracking_department_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `tracking_device_state` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `tracking_employee_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `tracking_notice_recipients` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `tracking_schedules` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_app_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_attendance_projects` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_company_access` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_device_requests` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_devices` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_profile_details` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_project_permissions` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `user_sessions` WHERE `user_id` IN (SELECT id FROM tmp_del_users);
DELETE FROM `web_push_subscriptions` WHERE `user_id` IN (SELECT id FROM tmp_del_users);

-- login নিজেই
DELETE FROM users WHERE role = 'user' AND id IN (SELECT id FROM tmp_del_users);
SELECT ROW_COUNT() AS deleted_logins;   -- ভাগ ১-এর will_delete-এর সমান

COMMIT;

DROP TABLE tmp_del_users;
DROP TABLE tmp_keep_users;
DROP TABLE tmp_user_refs;
