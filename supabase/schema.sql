-- Collection Pokémon : schéma de la base Supabase
-- À coller une seule fois dans Supabase > SQL Editor > New query, puis "Run".

-- 1. Catalogue ---------------------------------------------------------------
create table if not exists public.items (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category       text not null check (category in ('carte', 'gradee', 'scelle')),
  name           text not null,
  tcgdex_id      text,                 -- identifiant TCGdex (ex. sv03.5-173), sert au relevé automatique des prix
  set_name       text,                 -- extension
  card_number    text,                 -- numéro de la carte (ex. 173/165)
  language       text not null default 'FR',
  variant        text,                 -- normal, reverse, holo, firstEdition
  condition      text,                 -- état d'une carte en loose (NM, EX, GD…)
  grader         text,                 -- PSA, CGC, PCA, Collect Aura…
  grade          text,                 -- note (10, 9.5…)
  product_type   text,                 -- type de produit scellé
  quantity       integer not null default 1 check (quantity > 0),
  purchase_price numeric(10, 2),       -- prix d'achat unitaire
  purchase_date  date,
  image_url      text,                 -- image officielle (TCGdex)
  photo_path     text,                 -- photo personnelle (Supabase Storage)
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists items_user_idx on public.items (user_id);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items
  for each row execute function public.touch_updated_at();

-- 2. Historique des valeurs ---------------------------------------------------
-- Une ligne = la valeur unitaire d'un élément à une date.
-- source 'tcgdex' : relevé automatique (prix de tendance Cardmarket)
-- source 'manuel' : valeur saisie à la main (scellé, gradé, japonais…)
-- Le relevé automatique n'écrit une ligne que si le prix a changé :
-- la valeur d'un jour donné est la dernière ligne connue à cette date.
create table if not exists public.price_history (
  id       bigint generated always as identity primary key,
  item_id  uuid not null references public.items(id) on delete cascade,
  user_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date     date not null default current_date,
  value    numeric(10, 2) not null check (value >= 0),
  low      numeric(10, 2),
  avg30    numeric(10, 2),
  source   text not null check (source in ('tcgdex', 'manuel')),
  unique (item_id, date, source)
);

create index if not exists price_history_item_date_idx on public.price_history (item_id, date desc);

-- Valeur actuelle de chaque élément (une valeur manuelle l'emporte le même jour)
create or replace view public.item_values with (security_invoker = true) as
select distinct on (item_id) item_id, value, low, avg30, date, source
from public.price_history
order by item_id, date desc, (source = 'manuel') desc;

-- Dernier prix automatique de chaque élément (utilisé par le relevé quotidien)
create or replace view public.latest_auto_price with (security_invoker = true) as
select distinct on (item_id) item_id, value, date
from public.price_history
where source = 'tcgdex'
order by item_id, date desc;

-- Valeur totale de la collection jour par jour (ou toutes les p_step journées)
create or replace function public.collection_history(p_from date, p_step integer default 1)
returns table (d date, total numeric)
language sql stable security invoker as $$
  select g::date as d, coalesce(sum(i.quantity * p.value), 0) as total
  from generate_series(p_from::timestamp, current_date::timestamp, make_interval(days => p_step)) g
  cross join public.items i
  cross join lateral (
    select ph.value
    from public.price_history ph
    where ph.item_id = i.id and ph.date <= g::date
    order by ph.date desc, (ph.source = 'manuel') desc
    limit 1
  ) p
  group by g
  order by g;
$$;

-- 3. Sécurité : chacun ne voit et ne modifie que ses propres données -----------
alter table public.items enable row level security;
alter table public.price_history enable row level security;

drop policy if exists "items: propriétaire" on public.items;
create policy "items: propriétaire" on public.items
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "prix: propriétaire" on public.price_history;
create policy "prix: propriétaire" on public.price_history
  for all using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.items i where i.id = item_id and i.user_id = auth.uid())
  );

-- 4. Photos personnelles (bucket privé, un dossier par utilisateur) -----------
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists "photos: propriétaire" on storage.objects;
create policy "photos: propriétaire" on storage.objects
  for all to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
