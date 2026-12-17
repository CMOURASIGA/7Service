begin;
create table public.cfiscal_pix_avulso (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email=lower(trim(email)) and length(email)<=254),
  cnpj text not null check (cnpj ~ '^[0-9]{14}$'),
  collector text not null check (collector ~ '^[0-9]+$'),
  payment text unique,
  identity_id uuid references public.identities(id) on delete restrict,
  status text not null default 'pending' check(status in ('pending','paid','void')),
  created_at timestamptz not null default now(),
  check(status <> 'paid' or (payment is not null and identity_id is not null))
);
create unique index cfiscal_pix_one_open on public.cfiscal_pix_avulso(email,cnpj)
  where status <> 'void';
create unique index cfiscal_pix_one_right on public.cfiscal_pix_avulso(identity_id,cnpj)
  where status='paid';
alter table public.cfiscal_pix_avulso enable row level security;
revoke all on public.cfiscal_pix_avulso from public, anon, authenticated;
grant select, insert, update on public.cfiscal_pix_avulso to service_role;
commit;
