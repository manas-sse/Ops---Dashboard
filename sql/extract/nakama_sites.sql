-- Nakama EWS (D-147): the sites behind the Nakama EWS tab, one row each. Same base as Metabase question 5886 (the Ops customer
-- flags sheet's feed): installed since 1 Jan 2025, not commissioned, not cancelled or on hold, no test-user chat. With each site its
-- cell, OMS stage, project state and the last WhatsApp update we sent (notifications, last 120 days).
-- {commissioned_since} is filled in by pipeline/jobs/nakama_ews.py: '2999-01-01' in a refresh (sites not yet commissioned only), a date
-- for the one-off trend backfill (then also sites commissioned since that date). No customer name, phone or address is read.
WITH s AS (
  SELECT p._id, p.sseid, p.cell_id,
         COALESCE(NULLIF(p.site_address_cluster, ''), '(blank)') AS cluster_raw,
         NULLIF(p.installation_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata' AS inst_ist,
         NULLIF(p.commissioning_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata' AS comm_ist,
         COALESCE(p.project_status, '') AS stage, COALESCE(p.project_state, '') AS state
  FROM public.project p
  WHERE COALESCE(p."isDelete"::text, '0') IN ('0', 'false')
    AND NULLIF(p.installation_date::text, '') IS NOT NULL
    AND (NULLIF(p.installation_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata') BETWEEN TIMESTAMP '2025-01-01' AND now() AT TIME ZONE 'Asia/Kolkata'
    AND (NULLIF(p.commissioning_date::text, '') IS NULL
         OR (NULLIF(p.commissioning_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata') >= TIMESTAMP '{commissioned_since}')
    AND COALESCE(p.project_state, '') NOT IN ('cancelled', 'on-hold')
    AND NOT EXISTS (SELECT 1 FROM public.conversations cv WHERE cv.sseid = p.sseid AND cv."isTestUser" IS TRUE)
),
n AS (   -- the last WhatsApp message we sent each site (the Ops sheet's "Last update we sent")
  SELECT DISTINCT ON (x."projectId") x."projectId" AS pid, x."eventName" AS ev, x."createdAt" AS at, x."deliveryStatus" AS ds
  FROM public.notifications x JOIN s ON s._id = x."projectId"
  WHERE lower(x.type) = 'whatsapp' AND x."createdAt" >= to_char(now() - INTERVAL '120 days', 'YYYY-MM-DD')
  ORDER BY x."projectId", x."createdAt" DESC
)
SELECT s.sseid, s.cluster_raw, COALESCE(c.name, '') AS cell,
       to_char(s.inst_ist, 'YYYY-MM-DD HH24:MI:SS') AS installed_at, to_char(s.comm_ist, 'YYYY-MM-DD') AS commissioned_on,
       s.stage, s.state, COALESCE(n.ev, '') AS last_update,
       to_char(n.at::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS last_update_at, COALESCE(n.ds, '') AS last_update_delivery
FROM s
LEFT JOIN public.cell c ON c._id = s.cell_id
LEFT JOIN n ON n.pid = s._id
ORDER BY s.sseid
