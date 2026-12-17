-- =============================================================================
-- Extract: first / last completion time of selected task keys, one row per project
-- Grain     : project (parameters_projectId)
-- Template  : filled by pipeline/common/stage_model.py
--               {pivot_columns}  = for each key K:
--                   min(x.tc) filter (where x.key = 'K') as "first_K",
--                   max(x.tc) filter (where x.key = 'K') as "last_K"
--               {task_keys}      = the keys the jobs need: events in config/seed/events.csv (HOTO -> Installation,
--                                  loans) plus QHSE's fixed list (KEYS in pipeline/jobs/qhse.py)
--               {project_filter} = empty: every project, in one query (D-127, the normal case)
--                                  or  and t."parameters_projectId" in (...)  with up to 1,000 validated 24-hex ObjectIds
--                                  (the fallback if the one query fails)
-- Why       : until 26 Nov 2026 "parameters_projectId" lookups were indexed and 1,000-project chunks came back in 1-2 s.
--             Since 27 Nov every query here scans the whole task table (~6 s whatever the filter), so one query for all
--             projects replaced ~200 chunks per refresh (D-127); with every job's 30 keys it takes ~20 s (D-140).
-- Times     : epoch milliseconds (UTC) as numbers; converted to IST in Python.
-- Status    : only status = 'done' completions count (same as Q-517 for 039B, D-34).
-- D-140     : each completion time is converted to a number once (inner select), then picked per key with FILTER;
--             the same values as the old min(case when key = 'K' then ... end), in about half the time. A full
--             refresh asks for every job's keys in this one query (pipeline/run_all.py).
-- =============================================================================
select
  x.project_id,
{pivot_columns}
from (
  select t."parameters_projectId" as project_id, t.key, nullif(t."timeCompleted", '-1')::numeric as tc
  from usertasks t
  where t.status = 'done'
    and t.key in ({task_keys})
    {project_filter}
) x
group by x.project_id
