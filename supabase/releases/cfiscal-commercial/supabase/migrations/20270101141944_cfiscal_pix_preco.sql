begin;
alter table public.cfiscal_pix_avulso add column price_cents integer not null default 1500 check (price_cents in (1000,1500));
create function public.cfiscal_pix_immutable_price() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.price_cents is distinct from old.price_cents then
    raise exception 'order price is immutable';
  end if;
  return new;
end;
$$;
revoke all on function public.cfiscal_pix_immutable_price() from public, anon, authenticated;
create trigger cfiscal_pix_price_immutable before update on public.cfiscal_pix_avulso for each row execute function public.cfiscal_pix_immutable_price();
commit;
