-- =====================================================================
-- ভাগ ১ / ২ — শুধু দেখা (PEPM-এর পুরনো test login মোছা, 9 Dec 2026)
-- আসল data কিছুই বদলায় না; শুধু তিনটা ছোট tmp_ table বানায় (ভাগ ২-এর লাগে)।
-- phpMyAdmin-এ পুরোটা একবারে paste করে Go দিন, ফল দেখুন।
-- 1246 "Claim Disbursement ID" বাদ রাখা হয়েছে (মানুষ নয়, claim report-এর label)।
-- =====================================================================

DROP TABLE IF EXISTS tmp_del_users;
DROP TABLE IF EXISTS tmp_keep_users;
DROP TABLE IF EXISTS tmp_user_refs;
CREATE TABLE tmp_del_users (id INT PRIMARY KEY);
CREATE TABLE tmp_keep_users (id INT PRIMARY KEY);
-- যেসব table-এর কলাম একজন login-কে দেখায়।
-- kind: clean  = ভাগ ২ মুছে দেবে (অনুমতি, session, device, chat সদস্যপদ…)
--       unlink = ভাগ ২ খালি করে দেবে (employee-র সাথে জোড়া, team head)
--       log    = পুরনো ইতিহাস, যেমন আছে থাকবে
--       keep   = আসল কাজের record — এমন কিছু থাকলে সেই login মুছবে না
CREATE TABLE tmp_user_refs (t VARCHAR(64), c VARCHAR(64), kind VARCHAR(10));
INSERT INTO tmp_user_refs (t, c, kind) VALUES
 ('admin_module_permission_layers','user_id','clean'),
 ('admin_module_permissions','user_id','clean'),
 ('advance_requests','decided_by','keep'),
 ('advance_requests','requested_by','keep'),
 ('alerts','user_id','clean'),
 ('all_employees','user_id','unlink'),
 ('app_feedback','user_id','keep'),
 ('approval_chain_steps','user_id','keep'),
 ('approval_requests','requested_by','keep'),
 ('approval_requests','supervisor_step_user_id','keep'),
 ('approval_template_step_approvers','user_id','keep'),
 ('approval_templates','created_by','keep'),
 ('asset_assignment_claims','employee_user_id','keep'),
 ('asset_assignment_claims','resolved_by','keep'),
 ('asset_assignments','assigned_by','keep'),
 ('asset_assignments','employee_user_id','keep'),
 ('asset_requisitions','admin_decided_by','keep'),
 ('asset_requisitions','employee_user_id','keep'),
 ('asset_requisitions','manager_id','keep'),
 ('assets','created_by','keep'),
 ('assistant_question_log','user_id','log'),
 ('assistant_support_sessions','user_id','keep'),
 ('attendance','user_id','keep'),
 ('attendance_admin_edits','user_id','keep'),
 ('attendance_corrections','reviewed_by','keep'),
 ('attendance_corrections','user_id','keep'),
 ('attendance_mock_attempts','user_id','keep'),
 ('attendance_report_department_access','user_id','clean'),
 ('bill_claim_department_access','user_id','clean'),
 ('bill_claim_rule_reads','user_id','keep'),
 ('bill_claims','reviewed_by','keep'),
 ('bill_claims','user_id','keep'),
 ('branches','created_by','keep'),
 ('budget_project_locks','user_id','keep'),
 ('budget_submissions','user_id','keep'),
 ('budgets','created_by','keep'),
 ('candidate_emails','sent_by','keep'),
 ('candidate_interview_events','done_by','keep'),
 ('candidate_interviews','interviewer_id','keep'),
 ('case_feedback','user_id','keep'),
 ('chat_join_requests','user_id','keep'),
 ('chat_link_optout','user_id','clean'),
 ('chat_lists','user_id','clean'),
 ('chat_message_hidden','user_id','clean'),
 ('chat_message_reactions','user_id','clean'),
 ('chat_messages','sender_id','keep'),
 ('chat_poll_votes','user_id','clean'),
 ('chat_push_tokens','user_id','clean'),
 ('chat_room_members','user_id','clean'),
 ('chat_room_reads','user_id','clean'),
 ('chat_room_settings','user_id','clean'),
 ('chat_rooms','created_by','keep'),
 ('chat_scheduled','sender_id','keep'),
 ('chat_starred_messages','user_id','clean'),
 ('chat_wallpapers','user_id','clean'),
 ('claim_department_access','user_id','clean'),
 ('claims','user_id','keep'),
 ('conveyance_bills','created_by','keep'),
 ('conveyance_bills','disbursed_by','keep'),
 ('conveyance_bills','user_id','keep'),
 ('delivery_date_conditions','updated_by','keep'),
 ('departments','supervisor_user_id','keep'),
 ('disciplinary_actions','issued_by','keep'),
 ('disciplinary_actions','user_id','keep'),
 ('document_events','user_id','keep'),
 ('document_signatures','signer_user_id','keep'),
 ('document_signers','signer_user_id','keep'),
 ('duty_roster_department_access','user_id','clean'),
 ('employee_advances','created_by','keep'),
 ('employee_breaks','user_id','keep'),
 ('employee_change_log','action_by','keep'),
 ('employee_documents','uploaded_by','keep'),
 ('employee_documents','user_id','keep'),
 ('employee_pay_items','created_by','keep'),
 ('employee_requisitions','user_id','keep'),
 ('employee_template_assignments','assigned_by','keep'),
 ('employee_template_assignments','employee_user_id','keep'),
 ('employee_transfers','action_by','keep'),
 ('entries','deleted_by','keep'),
 ('entry_edit_attempts','user_id','log'),
 ('entry_edit_history','edited_by','keep'),
 ('entry_permanent_delete_log','permanently_deleted_by','keep'),
 ('esign_otps','user_id','clean'),
 ('exit_clearance_approvers','approver_user_id','keep'),
 ('exit_clearance_items','approver_user_id','keep'),
 ('exit_clearance_items','cleared_by','keep'),
 ('exit_requests','requested_by','keep'),
 ('exit_requests','user_id','keep'),
 ('feedback_prompts','user_id','clean'),
 ('final_settlements','approved_by','keep'),
 ('final_settlements','prepared_by','keep'),
 ('final_settlements','user_id','keep'),
 ('fingerprint_logins','user_id','clean'),
 ('grievances','against_user_id','keep'),
 ('grievances','assigned_to','keep'),
 ('grievances','raised_by','keep'),
 ('holiday_calendar','created_by','keep'),
 ('hr_actions','created_by','keep'),
 ('hr_info_requests','user_id','keep'),
 ('hr_letter_requests','user_id','keep'),
 ('hr_letters','issued_by','keep'),
 ('hr_reminder_log','user_id','log'),
 ('hr_saved_reports','owner_user_id','keep'),
 ('job_candidates','created_by','keep'),
 ('job_edit_requests','requested_by','keep'),
 ('job_edit_requests','reviewed_by','keep'),
 ('job_postings','posted_by','keep'),
 ('job_submissions','user_id','keep'),
 ('jobs','created_by','keep'),
 ('late_policy_settings','created_by','keep'),
 ('late_waivers','waived_by','keep'),
 ('leave_accrual_log','user_id','keep'),
 ('leave_application_department_access','user_id','clean'),
 ('leave_applications','approver_id','keep'),
 ('leave_applications','user_id','keep'),
 ('leave_balance_workflows','created_by','keep'),
 ('leave_balances','user_id','keep'),
 ('leave_categories','created_by','keep'),
 ('leave_category_balances','user_id','keep'),
 ('leave_category_policies','updated_by','keep'),
 ('leave_year_settings','updated_by','keep'),
 ('location_pings','user_id','keep'),
 ('login_attempts','user_id','log'),
 ('mail_accounts','user_id','keep'),
 ('mail_contacts','user_id','keep'),
 ('mail_events','user_id','keep'),
 ('mail_filters','user_id','keep'),
 ('mail_folders','user_id','keep'),
 ('mail_messages','user_id','keep'),
 ('mail_personal_groups','user_id','keep'),
 ('mail_settings','user_id','keep'),
 ('mail_signature_images','user_id','keep'),
 ('mail_tasks','user_id','keep'),
 ('mail_templates','user_id','keep'),
 ('mobile_limit_requests','user_id','keep'),
 ('mpr_fulfil_log','user_id','keep'),
 ('mpr_numbers','created_by','keep'),
 ('notice_animations','created_by','keep'),
 ('notice_dismissals','user_id','clean'),
 ('notice_files','uploaded_by','keep'),
 ('notice_reads','user_id','clean'),
 ('notice_targets','user_id','clean'),
 ('notices','created_by','keep'),
 ('onboarding_applications','user_id','keep'),
 ('ot_payroll_changes','user_id','keep'),
 ('password_reset_codes','user_id','clean'),
 ('password_reset_log','user_id','log'),
 ('password_reset_requests','user_id','clean'),
 ('pay_grades','created_by','keep'),
 ('payroll_access_log','user_id','log'),
 ('payroll_batch_events','user_id','keep'),
 ('payrolls','generated_by','keep'),
 ('payrolls','paid_by','keep'),
 ('pending_bonuses','created_by','keep'),
 ('performance_cycles','created_by','keep'),
 ('performance_goals','created_by','keep'),
 ('performance_goals','user_id','keep'),
 ('performance_reviews','reviewer_id','keep'),
 ('performance_reviews','user_id','keep'),
 ('platform_visits','user_id','log'),
 ('profile_photo_requests','user_id','clean'),
 ('projects','created_by','keep'),
 ('ride_saved_places','user_id','clean'),
 ('salary_adjustments','cancelled_by','keep'),
 ('salary_adjustments','created_by','keep'),
 ('salary_components','created_by','keep'),
 ('salary_structures','created_by','keep'),
 ('server_profiles','created_by','keep'),
 ('sso_login_logs','user_id','log'),
 ('sso_login_requests','user_id','log'),
 ('target_task_updates','user_id','keep'),
 ('targets','created_by','keep'),
 ('targets','user_id','keep'),
 ('task_assignees','user_id','keep'),
 ('task_comments','user_id','keep'),
 ('task_recurrences','created_by','keep'),
 ('tasks','created_by','keep'),
 ('tracking_department_access','user_id','clean'),
 ('tracking_device_state','user_id','clean'),
 ('tracking_employee_access','user_id','clean'),
 ('tracking_notice_recipients','user_id','clean'),
 ('tracking_schedules','user_id','clean'),
 ('user_access_log','user_id','log'),
 ('user_app_access','user_id','clean'),
 ('user_attendance_projects','user_id','clean'),
 ('user_company_access','user_id','clean'),
 ('user_device_requests','user_id','clean'),
 ('user_devices','user_id','clean'),
 ('user_profile_details','user_id','clean'),
 ('user_project_permissions','user_id','clean'),
 ('user_sessions','user_id','clean'),
 ('user_signatures','user_id','keep'),
 ('vehicle_requisitions','decided_by','keep'),
 ('vehicle_requisitions','driver_user_id','keep'),
 ('vehicle_requisitions','employee_user_id','keep'),
 ('vehicle_requisitions','time_extension_decided_by','keep'),
 ('vehicles','created_by','keep'),
 ('web_push_subscriptions','user_id','clean'),
 ('department_teams','supervisor_user_id','unlink');

INSERT INTO tmp_del_users (id) VALUES
 (16),(17),(18),(19),(20),(21),(22),(23),(24),(25),(26),(27),(28),(29),(30),(31),
 (32),(33),(34),(35),(36),(37),(38),(39),(40),(42),(43),(44),(45),(46),(47),(48),
 (49),(50),(51),(52),(53),(54),(55),(56),(62),(63),(64),(65),(69),(87);
-- Admin / Superadmin কখনো মুছবে না; database-এ নেই এমন id-ও বাদ
DELETE FROM tmp_del_users WHERE id NOT IN (SELECT id FROM users WHERE role = 'user');

-- (ক) তালিকা — sheet-এর সাথে মিলিয়ে নিন
SELECT u.id, u.username, u.name, u.role, u.is_blocked
  FROM users u JOIN tmp_del_users d ON d.id = u.id ORDER BY u.id;

-- (খ) কোথায় কতগুলো record আছে (database-এ যে table/কলাম আসলেই আছে, শুধু সেগুলো)
SET SESSION group_concat_max_len = 1000000;
SELECT GROUP_CONCAT(
         CONCAT('SELECT ''', r.t, '.', r.c, ''' AS where_found, ''', r.kind, ''' AS kind, COUNT(*) AS n FROM `', r.t,
                '` WHERE `', r.c, '` IN (SELECT id FROM tmp_del_users)')
         SEPARATOR ' UNION ALL ')
  INTO @chk
  FROM tmp_user_refs r
  JOIN information_schema.COLUMNS col
    ON col.TABLE_SCHEMA = DATABASE() AND col.TABLE_NAME = r.t AND col.COLUMN_NAME = r.c;
SET @chk = CONCAT('SELECT * FROM (', @chk, ') x WHERE n > 0 ORDER BY FIELD(kind, ''keep'', ''unlink'', ''clean'', ''log''), n DESC');
PREPARE s FROM @chk; EXECUTE s; DEALLOCATE PREPARE s;

-- (গ) "keep" record আছে এমন login আলাদা — এগুলো মুছবে না
SELECT GROUP_CONCAT(
         CONCAT('SELECT `', r.c, '` FROM `', r.t, '` WHERE `', r.c, '` IN (SELECT id FROM tmp_del_users)')
         SEPARATOR ' UNION ')
  INTO @keep
  FROM tmp_user_refs r
  JOIN information_schema.COLUMNS col
    ON col.TABLE_SCHEMA = DATABASE() AND col.TABLE_NAME = r.t AND col.COLUMN_NAME = r.c
 WHERE r.kind = 'keep';
SET @keep = CONCAT('INSERT IGNORE INTO tmp_keep_users (id) ', @keep);
PREPARE s FROM @keep; EXECUTE s; DEALLOCATE PREPARE s;
DELETE FROM tmp_del_users WHERE id IN (SELECT id FROM tmp_keep_users);

-- এগুলো থাকবে (record আছে) — দরকার হলে Users পাতা থেকে Block করুন
SELECT u.id, u.username, u.name FROM users u JOIN tmp_keep_users k ON k.id = u.id ORDER BY u.id;

-- (ঘ) ভাগ ২ এতগুলো login মুছবে:
SELECT COUNT(*) AS will_delete, GROUP_CONCAT(id ORDER BY id) AS ids FROM tmp_del_users;
