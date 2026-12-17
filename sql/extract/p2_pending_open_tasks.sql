-- =============================================================================
-- Extract: open (todo) usertasks of P2-pending projects
-- Grain     : usertask. Used to find each pending project's current step and blocker (D-41).
-- Template  : {project_values} is filled by pipeline/jobs/p2_install_to_commissioning.py with the
--             project _ids from p2_installed_projects that are installed (039B), not commissioned,
--             and active / on-hold / seeking-cancellation (D-42). Sent as one query for every pending
--             project (D-140; 400-project chunks only if it fails); the IDs are validated as 24-hex
--             ObjectIds before they're inserted.
-- Why       : the same filter written as a usertasks scan took >120 s (Cloudflare timeout) before Nov 2026.
--             Since 27 Nov 2026 every query here reads the whole task table whatever the IN list, so one
--             query replaced the ~7 chunks. The list is joined as VALUES rows: a long IN list was slower
--             (79 s against 58 s for the 7 chunks, 15 Dec 2026); the joined list took 49 s, the chunks 48 s (16 Dec).
-- Timestamps: UTC; converted to IST in Python. No customer fields.
-- =============================================================================
select
  t."parameters_projectId"        as project_id,
  t.parameters_sseid              as sseid,
  t.key,
  t.summary                       as task_name,
  t."processDefinitionKey"        as process,
  t."createdAt"                   as task_created_at,
  t.assigned_at,
  t.dependency,
  t.sub_dependency,
  t.dependency_reason,
  t.dependency_on,
  t.dependency_updated_at,
  t.escalation_stage,
  t.tat                           as system_tat
from usertasks t
where t.status = 'todo'
  and (t."parameters_projectId" in (select v.id from (values {project_values}) as v(id))
       or t.key = '004')  -- D-143: open Manual Cell Allocation on any project (Yesterday's card), split off by the job
