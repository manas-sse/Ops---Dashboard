-- =============================================================================
-- Extract: the project-level columns of three extract files, in ONE query (D-140)
-- Grain     : project, live rows (coalesce("isDelete", '0') = '0'), one row per project
-- Replaces  : project_dim.sql, hoto_mismatch.sql and subsidy_projects.sql in a full refresh. Those files stay as the
--             definitions: pipeline/extract/stacks.py rebuilds each one's rows from this result (same expressions,
--             same row filters). If this query fails, the Metabase client (pipeline/extract/metabase.py) runs the
--             three files one by one.
-- Not here  : p2_installed_projects.sql and qhse_project_extra.sql also read the task table (039B / 045). Adding them
--             made this one query pass Cloudflare's 120-second limit in front of Metabase (tested 15 Dec 2026), so
--             they stay separate.
-- Columns   : a column whose expression is the same in every file that has it keeps its name. A column whose
--             expression differs carries a prefix: pd_ project_dim, sub_ subsidy projects. k_* says which file a row
--             belongs to (project_dim takes every row). subsidy_status also carries sub_.
-- No customer fields.
-- =============================================================================
with cell_roles as (  -- as project_dim.sql
  select c._id as cell_id,
         string_agg(distinct case when ur.roles__val_ = 'COM' then trim(coalesce(u."firstName", '')) || ' ' || trim(coalesce(u."lastName", '')) end, ', ') as com,
         string_agg(distinct case when ur.roles__val_ = 'SPO' then trim(coalesce(u."firstName", '')) || ' ' || trim(coalesce(u."lastName", '')) end, ', ') as spo
  from cell c
  left join cell_users cu on c.users = cu.users__rid_
  left join users u on cu.users__val_ = u._id
  left join users_roles ur on u.roles = ur.roles__rid_
  where ur.roles__val_ in ('COM', 'SPO')
  group by c._id
)
select
  -- project_dim.sql
  trim(p.sseid)                                        as sseid,
  p._id                                                as project_id,
  p.project_state,
  p.project_status,
  trim(p.site_address_city)                            as city,
  trim(p.site_address_cluster)                         as cluster,
  nullif(trim(p.site_address_cluster_state), '')       as region,
  trim(p.site_address_state)                           as legal_state,
  p.cell_id,
  trim(c.name)                                         as cell_name,
  cr.com, cr.spo,
  nullif(trim(trim(coalesce(us."firstName", '')) || ' ' || trim(coalesce(us."lastName", ''))), '') as soh,
  nullif(trim(trim(coalesce(uz."firstName", '')) || ' ' || trim(coalesce(uz."lastName", ''))), '') as zoh,
  nullif(p.project_size_kw, '')                        as project_size_kw,
  case when p.finance_mode_payment_sched ilike '%Direct%' then 'DIRECT'
       when p.finance_mode_payment_sched ilike '%EMI%'
            and lower(p.emi_details_loan_partner) in ('pnb','canerabank','canera bank','otherpsu','canara','ubi','sbi','bob','other psu bank') then 'PSU'
       else 'NBFC' end                                 as payment_lane,
  case when p.bill_correction_load_change  ilike '%Yes%' then 'Yes' else 'No' end as lc,
  case when p.bill_correction_name_change  ilike '%Yes%' then 'Yes' else 'No' end as nc,
  case when p.bill_correction_phase_change ilike '%Yes%' then 'Yes' else 'No' end as pc,
  p.subsidy_type,
  p.project_type,
  nullif(p.order_closure_datetime, '')                 as pd_order_at,
  nullif(p.sales_handover_datetime, '')                as pd_hoto_at,
  nullif(p.commissioning_date, '')                     as pd_commissioned_at,
  nullif(p.cancellation_timestamp, '')                 as cancellation_ts,
  nullif(p.hold_timestamp, '')                         as hold_ts,
  -- hoto_mismatch.sql
  p.finance_mode_mismatch, p.project_timeline_mismatch, p.site_status_mismatch, p.payment_terms_mismatch,
  p.bill_correction_scope_mismatch, p.phase_change_mismatch, p.name_change_mismatch, p.load_change_mismatch,
  p.structure_table_mismatch, p.number_of_modules_mismatch, p.module_make_mismatch, p.address_mismatch,
  p.customer_first_name_mismatch, p.customer_last_name_mismatch, p.aadhar_card_front_mismatch, p.aadhar_card_back_mismatch,
  p.pan_card_mismatch, p.property_tax_mismatch, p.cancelled_cheque_mismatch, p.customer_photo_mismatch, p.property_document_mismatch,
  -- subsidy_projects.sql
  p.subsidy_status                                     as sub_subsidy_status,
  p.commissioning_date                                 as sub_commissioned_at,
  -- which file each row belongs to (each file's own WHERE)
  coalesce(p."isDelete" = '0' and p.sales_handover_datetime >= '2025-01-01', false)        as k_hoto,
  coalesce(p."isDelete" = '0' and p.subsidy_type ilike '%National DBT%', false)            as k_sub
from project p
left join cell c on c._id = p.cell_id
left join cell_roles cr on cr.cell_id = p.cell_id
left join users us on us._id = nullif(p.soh, '')
left join users uz on uz._id = nullif(p.zoh, '')
where coalesce(p."isDelete", '0') = '0'
