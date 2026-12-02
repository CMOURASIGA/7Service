-- CFiscal comercial / Access, desenvolvimento. NÃO aplicar em produção sem homologação.
-- Compra avulsa R$100 / 168h. Estes registros são metadados comerciais.
-- XMLs e simulações fiscais continuam exclusivamente no navegador.
create table if not exists public.cfiscal_checkout_orders (
  id uuid primary key default gen_random_uuid(),
  identity_id uuid not null references public.identities(id) on delete restrict,
  client_id uuid not null references public.clients(id) on delete restrict,
  plan_code text not null default 'CFISCAL-7D' check (plan_code = 'CFISCAL-7D'),
  amount_cents integer not null default 10000 check (amount_cents = 10000),
  currency text not null default 'BRL' check (currency = 'BRL'),
  status text not null default 'PENDING'
    check (status in ('PENDING','APPROVED','REJECTED','REFUNDED','CHARGED_BACK','CANCELLED')),
  mp_order_id text unique,
  checkout_url text,
  mp_order_status text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_cfiscal_orders_identity on public.cfiscal_checkout_orders(identity_id,created_at desc);
create index if not exists idx_cfiscal_orders_client on public.cfiscal_checkout_orders(client_id,created_at desc);

create table if not exists public.cfiscal_terms_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null unique,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  content_uri text not null,
  published_at timestamptz not null default now(),
  is_active boolean not null default false
);
create unique index if not exists idx_cfiscal_one_active_terms
  on public.cfiscal_terms_versions(is_active) where is_active = true;

create table if not exists public.cfiscal_terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.cfiscal_checkout_orders(id) on delete restrict,
  identity_id uuid not null references public.identities(id) on delete restrict,
  terms_version_id uuid not null references public.cfiscal_terms_versions(id) on delete restrict,
  accepted_at timestamptz not null default now(),
  receipt_sha256 text check (receipt_sha256 is null or receipt_sha256 ~ '^[0-9a-f]{64}$'),
  drive_file_id text,
  archive_status text not null default 'PENDING'
    check (archive_status in ('PENDING','ARCHIVED','FAILED')),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.cfiscal_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_provider_id text not null unique,
  mp_order_id text not null,
  event_type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  status text not null default 'RECEIVED'
    check (status in ('RECEIVED','PROCESSED','RETRY','REJECTED')),
  order_id uuid references public.cfiscal_checkout_orders(id) on delete set null,
  error_code text
);
create index if not exists idx_cfiscal_webhook_retry on public.cfiscal_webhook_events(status,received_at);

create table if not exists public.cfiscal_license_periods (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.cfiscal_checkout_orders(id) on delete restrict,
  identity_id uuid not null references public.identities(id) on delete restrict,
  client_id uuid not null references public.clients(id) on delete restrict,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE','SUSPENDED','REVOKED')),
  created_at timestamptz not null default now(),
  check (ends_at = starts_at + interval '168 hours')
);
create index if not exists idx_cfiscal_license_identity_vigencia on public.cfiscal_license_periods(identity_id,ends_at desc);

-- Proteção adicional: nenhuma pessoa externa consulta pedidos, registros de
-- pagamento ou aceites diretamente via PostgREST. O backend do Access utiliza
-- service_role para operações privilegiadas, validando a identidade com auth.getUser.
alter table public.cfiscal_checkout_orders enable row level security;
alter table public.cfiscal_terms_versions enable row level security;
alter table public.cfiscal_terms_acceptances enable row level security;
alter table public.cfiscal_webhook_events enable row level security;
alter table public.cfiscal_license_periods enable row level security;

revoke all on public.cfiscal_checkout_orders from anon,authenticated;
revoke all on public.cfiscal_terms_versions from anon,authenticated;
revoke all on public.cfiscal_terms_acceptances from anon,authenticated;
revoke all on public.cfiscal_webhook_events from anon,authenticated;
revoke all on public.cfiscal_license_periods from anon,authenticated;

grant select,insert,update on public.cfiscal_checkout_orders to service_role;
grant select,insert,update on public.cfiscal_terms_versions to service_role;
grant select,insert,update on public.cfiscal_terms_acceptances to service_role;
grant select,insert,update on public.cfiscal_webhook_events to service_role;
grant select,insert,update on public.cfiscal_license_periods to service_role;

comment on table public.cfiscal_checkout_orders is 'Somente metadados comerciais CFiscal. Nenhum XML ou conteúdo fiscal.';
comment on table public.cfiscal_terms_acceptances is 'Aceite autenticado de uma versão imutável dos termos por pedido.';
comment on table public.cfiscal_license_periods is 'Janelas UTC de acesso nominal de 168 horas. Independente do localStorage.';
