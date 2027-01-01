begin;
-- Recovery mail requests are counted independently of whether an order or
-- Access account exists, so the response/cookie does not reveal either fact.
create table public.cfiscal_recovery_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  created_at timestamptz not null default now()
);
create index cfiscal_recovery_requests_email_created on public.cfiscal_recovery_requests(email,created_at);
alter table public.cfiscal_recovery_requests enable row level security;
revoke all on public.cfiscal_recovery_requests from public,anon,authenticated;
grant select,insert,delete on public.cfiscal_recovery_requests to service_role;

create or replace function public.cfiscal_begin_guest_recovery(p_email text,p_cnpj text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_email is null or p_email<>lower(trim(p_email)) or length(p_email)>254
 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 or p_cnpj !~ '^[0-9]{14}$' then return false; end if;
 perform pg_catalog.pg_advisory_xact_lock(778465220);
 delete from public.cfiscal_recovery_requests where created_at<=now()-interval '24 hours';
 if (select count(*) from public.cfiscal_recovery_requests where created_at>now()-interval '1 hour')>=100
 or (select count(*) from public.cfiscal_recovery_requests where email=p_email)>=3
 or exists(select 1 from public.cfiscal_recovery_requests where email=p_email and created_at>now()-interval '15 minutes')
 then return false; end if;
 insert into public.cfiscal_recovery_requests(email) values(p_email);
 return true;
end $$;
commit;
