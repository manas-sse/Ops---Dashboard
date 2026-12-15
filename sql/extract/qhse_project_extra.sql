-- Purpose: per-project QHSE context not in project_dim.sql: installation champion (IC = the user who completed the latest done
--          039B, as Q-5424 / the QHSE sheet, D-134; was project.installation_supervisor, D-49), first installation vendor (as Q-5424),
--          QHSE inspection type, and (D-139) the IC audit date, backend audit date and "quality audit required", as the QHSE
--          team's dashboard reads them from Q-5424. Used by pipeline/jobs/qhse.py. Staff and vendor names only; no customer fields.
WITH inst AS (  -- D-134: completer of the latest done 039B per project; D-139: latest done 045 (backend audit) in the same pass
  SELECT "parameters_projectId" AS project_id,
         (array_agg(nullif(trim("completedBy_userId"), '') ORDER BY nullif("timeCompleted", '-1')::numeric DESC NULLS LAST)
            FILTER (WHERE key = '039B'))[1] AS done_by,
         to_char(to_timestamp(max(nullif("timeCompleted", '-1')::numeric) FILTER (WHERE key = '045') / 1000) AT TIME ZONE 'Asia/Kolkata',
                 'YYYY-MM-DD') AS backend_audit_date
  FROM usertasks
  WHERE key IN ('039B', '045') AND status = 'done'
  GROUP BY "parameters_projectId"
),
ica AS (  -- D-139: latest IC audit end as an IST date (Q-5424 ic_audited_date; IC Audit type only)
  SELECT "parameters_projectId" AS project_id,
         to_char(max(nullif(end_time::text, '')::timestamptz) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS ic_audit_date
  FROM audit_instance
  WHERE audit_type = 'IC Audit' AND end_time IS NOT NULL
  GROUP BY "parameters_projectId"
),
vendors AS (
  SELECT p._id AS project_id, vd.installation_details_vendor_details_vendor AS vendor,
         row_number() OVER (PARTITION BY vd.installation_details_vendor_details__rid_ ORDER BY vd.installation_details_vendor_details__index_) AS rn  -- first vendor in the list (Q-5424 sorted on p."createdAt", i.e. no real order)
  FROM project_installation_details_vendor_details vd
  JOIN project p ON vd.installation_details_vendor_details__rid_ = p.installation_details_vendor_details
)
SELECT p._id AS project_id,
       NULLIF(trim(coalesce(ic."firstName", '') || ' ' || coalesce(ic."lastName", '')), '') AS ic_name,
       v.vendor AS vendor,
       q.installation_info_installation_type AS inspection_type,
       a.ic_audit_date,
       i.backend_audit_date,
       q."qualityAuditRequired" AS audit_required
FROM project p
LEFT JOIN inst i ON i.project_id = p._id
LEFT JOIN ica a ON a.project_id = p._id
LEFT JOIN users ic ON ic._id = i.done_by
LEFT JOIN vendors v ON v.project_id = p._id AND v.rn = 1
LEFT JOIN qhse q ON q.sseid = p.sseid
WHERE p."isDelete" = '0'
