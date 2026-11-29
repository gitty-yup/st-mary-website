-- Hokihankist requests and the parish mailing list.
--  first_name / last_name: the person requesting, as the Master Mailing List stores names
--    (`name` stays as "First Last" for emails and the office list).
--  mailing_list: '' not tried yet | 'added' (new row on the People tab) | 'exists' (already
--    there; nothing changed) | 'failed' (will retry) | 'off' (not the live site).
--  mailing_list_row: the People row added or matched.
--  mailchimp: '' not tried yet | 'added' | 'exists' | 'not asked' (no newsletter / no email)
--    | 'failed' (will retry) | 'off' (not the live site).
alter table requiem_requests
  add column first_name text not null default '',
  add column last_name text not null default '',
  add column mailing_list text not null default '',
  add column mailing_list_row integer,
  add column mailchimp text not null default '',
  add column mailing_tries integer not null default 0,
  add column mailing_error text not null default '';

-- Earlier requests: split "First Last" at the last space.
update requiem_requests
   set first_name = case when position(' ' in name) > 0 then regexp_replace(name, '\s+\S+$', '') else name end,
       last_name = case when position(' ' in name) > 0 then regexp_replace(name, '^.*\s', '') else '' end
 where first_name = '' and last_name = '';

create index requiem_requests_mailing_idx on requiem_requests (created_at)
  where mailing_list in ('', 'failed') or mailchimp in ('', 'failed');
