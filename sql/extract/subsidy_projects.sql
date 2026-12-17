-- Purpose: National DBT subsidy projects with their current OMS subsidy status (= "Subsidy Stage as per OMS" in the
-- New - Pending Subsidy Tracker_V1 sheet). Used by pipeline/jobs/subsidy.py (D-87). No customer fields.
-- D-140: a full refresh answers this file from projects_stack.sql. This file stays the definition and the
--        fallback: change it and make the same change in projects_stack.sql.
SELECT p._id               AS project_id,
       p.subsidy_type,
       p.subsidy_status,
       p.project_state,
       p.commissioning_date AS commissioned_at
FROM project p
WHERE p."isDelete" = '0'
  AND p.subsidy_type ILIKE '%National DBT%'
