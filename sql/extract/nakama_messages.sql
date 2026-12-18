-- Nakama EWS (D-147): Nakama chat messages of the sites in nakama_sites.sql, from a day before installation. One row per message:
-- c = customer, a = agent (typed), t = a WhatsApp template an agent sent (bot message whose dispatch trigger is proactive / manual,
-- as question 5886 v4), b = the site's latest other bot message only (for "last word from"). Agent internal notes are left out.
-- Chats are matched to projects with question 5886's link (nk / ids / val / link below, as Tech wrote it).
-- Customer text (txt) is read only to tag each message inside the refresh (harsh words, "ok / thanks", message type); it is never
-- saved or published (pipeline/jobs/nakama_ews.py drops it). No names, phones or agent names are read.
-- {commissioned_since}: as in nakama_sites.sql.
WITH proj AS (
  SELECT p._id AS id, NULLIF(p.lead_id, '') AS lead_id, p.sseid,
         NULLIF(p.installation_date::text, '')::timestamptz AS inst_at
  FROM public.project p
  WHERE COALESCE(p."isDelete"::text, '0') IN ('0', 'false')
    AND NULLIF(p.installation_date::text, '') IS NOT NULL
    AND (NULLIF(p.installation_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata') BETWEEN TIMESTAMP '2025-01-01' AND now() AT TIME ZONE 'Asia/Kolkata'
    AND (NULLIF(p.commissioning_date::text, '') IS NULL
         OR (NULLIF(p.commissioning_date::text, '')::timestamptz AT TIME ZONE 'Asia/Kolkata') >= TIMESTAMP '{commissioned_since}')
    AND COALESCE(p.project_state, '') NOT IN ('cancelled', 'on-hold')
    AND NOT EXISTS (SELECT 1 FROM public.conversations cv WHERE cv.sseid = p.sseid AND cv."isTestUser" IS TRUE)
),
nk AS (
  SELECT c.id AS conversation_id, x.key, x.value
  FROM nakama_conversations c
  CROSS JOIN LATERAL (
    SELECT key, value FROM jsonb_each_text(CASE WHEN jsonb_typeof(c.meta_data) = 'object' THEN c.meta_data ELSE '{}' END)
    UNION ALL
    SELECT key, value FROM jsonb_each_text(CASE WHEN jsonb_typeof(c.meta_data->'freshchatProperties') = 'object'
                                                THEN c.meta_data->'freshchatProperties' ELSE '{}' END)
  ) x
  UNION ALL
  SELECT cp.conversation_id, e.key, e.value
  FROM nakama_conversation_properties cp
  CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(cp.properties) = 'object' THEN cp.properties ELSE '{}' END) e
),
ids AS (
  SELECT conversation_id,
         CASE WHEN k IN ('sseid', 'seeid', 'orderid', 'plantsseid') THEN 'sse' WHEN k IN ('leadid', 'leedid') THEN 'lead' ELSE 'project' END AS kind,
         btrim(value) AS val
  FROM (SELECT conversation_id, regexp_replace(lower(key), '[^a-z0-9]', '', 'g') AS k, value FROM nk) z
  WHERE k IN ('sseid', 'seeid', 'orderid', 'plantsseid', 'leadid', 'leedid', 'projectid')
  UNION
  SELECT id, CASE meta_data->>'idKind' WHEN 'sseid' THEN 'sse' ELSE 'lead' END, meta_data->>'id'
  FROM nakama_conversations WHERE meta_data->>'idKind' IN ('sseid', 'lead')
),
val AS (   -- the three keys each project can be found by
  SELECT sseid, 'sse' AS kind, sseid AS val FROM proj WHERE sseid IS NOT NULL
  UNION ALL SELECT sseid, 'project', id::text FROM proj
  UNION ALL SELECT sseid, 'lead', lead_id FROM proj WHERE lead_id IS NOT NULL
),
link AS MATERIALIZED (   -- matched by grouping on the key, not by joining: an OR / CTE join here runs for minutes
  SELECT DISTINCT s.sseid, c.conversation_id
  FROM (
    SELECT array_agg(sseid) FILTER (WHERE sseid IS NOT NULL) AS sseids,
           array_agg(conversation_id) FILTER (WHERE conversation_id IS NOT NULL) AS chats
    FROM (SELECT kind, val, sseid, NULL::uuid AS conversation_id FROM val
          UNION ALL SELECT kind, val, NULL, conversation_id FROM ids) u
    GROUP BY kind, val
  ) g
  CROSS JOIN LATERAL unnest(g.sseids) s(sseid)
  CROSS JOIN LATERAL unnest(g.chats) c(conversation_id)
),
m AS (
  SELECT l.sseid, m.created_at, m.message_parts,
         CASE WHEN m.actor_type = 'user' THEN 'c'
              WHEN m.actor_type = 'agent' AND NOT (m.message_parts @> '[{"isPrivate": true}]') THEN 'a'
              WHEN m.actor_type = 'agent' THEN 'n'
              WHEN m.actor_type = 'bot' AND td.trigger IN ('proactive', 'manual') THEN 't'
              ELSE 'b' END AS role
  FROM link l
  JOIN proj p ON p.sseid = l.sseid
  JOIN nakama_messages m ON m.conversation_id = l.conversation_id
  LEFT JOIN nakama_template_dispatches td ON td.id = m.template_dispatch_id
  WHERE m.created_at >= (p.inst_at - interval '1 day') AT TIME ZONE 'UTC'   -- created_at is UTC with no time zone
),
z AS (
  SELECT sseid, created_at, role, message_parts FROM m WHERE role IN ('c', 'a', 't')
  UNION ALL
  SELECT * FROM (SELECT DISTINCT ON (sseid) sseid, created_at, role, message_parts FROM m WHERE role = 'b' ORDER BY sseid, created_at DESC) lb
)
SELECT sseid, to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS at, role,
       CASE WHEN role = 'c' THEN (SELECT string_agg(e->>'text', ' ') FROM jsonb_array_elements(message_parts) e WHERE jsonb_exists(e, 'text')) END AS txt
FROM z
ORDER BY sseid, created_at
