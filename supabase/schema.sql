-- Collection Pokémon : schéma de la base Supabase (relançable sans risque).
-- Supabase > SQL Editor > New query : coller, puis Run. Blocs exécutables ensemble ou séparément.

-- 1. Tables
create table if not exists public.items (id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users(id) on delete cascade, category text not null check (category in ('carte','gradee','scelle')), name text not null, tcgdex_id text, set_name text, card_number text, language text not null default 'FR', variant text, condition text, grader text, grade text, product_type text, quantity integer not null default 1 check (quantity > 0), purchase_price numeric(10,2), purchase_date date, image_url text, photo_path text, notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists items_user_idx on public.items (user_id);
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items for each row execute function public.touch_updated_at();
create table if not exists public.price_history (id bigint generated always as identity primary key, item_id uuid not null references public.items(id) on delete cascade, user_id uuid not null default auth.uid() references auth.users(id) on delete cascade, date date not null default current_date, value numeric(10,2) not null check (value >= 0), low numeric(10,2), avg30 numeric(10,2), source text not null check (source in ('tcgdex','manuel')), unique (item_id, date, source));
create index if not exists price_history_item_date_idx on public.price_history (item_id, date desc);

-- 2. Valeur actuelle, dernier prix automatique, historique de la valeur totale
create or replace view public.item_values with (security_invoker = true) as select distinct on (item_id) item_id, value, low, avg30, date, source from public.price_history order by item_id, date desc, (source = 'manuel') desc;
create or replace view public.latest_auto_price with (security_invoker = true) as select distinct on (item_id) item_id, value, date from public.price_history where source = 'tcgdex' order by item_id, date desc;
create or replace function public.collection_history(p_from date, p_step integer default 1) returns table (d date, total numeric) language sql stable security invoker as $$ select g::date as d, coalesce(sum(i.quantity * p.value), 0) as total from generate_series(p_from::timestamp, current_date::timestamp, make_interval(days => p_step)) g cross join public.items i cross join lateral (select ph.value from public.price_history ph where ph.item_id = i.id and ph.date <= g::date order by ph.date desc, (ph.source = 'manuel') desc limit 1) p group by g order by g; $$;

-- 3. Sécurité : chacun ne voit et ne modifie que ses propres données ; photos privées
alter table public.items enable row level security;
alter table public.price_history enable row level security;
drop policy if exists "items_proprietaire" on public.items;
create policy "items_proprietaire" on public.items for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "prix_proprietaire" on public.price_history;
create policy "prix_proprietaire" on public.price_history for all using (user_id = auth.uid()) with check (user_id = auth.uid() and exists (select 1 from public.items i where i.id = item_id and i.user_id = auth.uid()));
insert into storage.buckets (id, name, public) values ('photos', 'photos', false) on conflict (id) do nothing;
drop policy if exists "photos_proprietaire" on storage.objects;
create policy "photos_proprietaire" on storage.objects for all to authenticated using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text) with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- 4. Droits d'accès des rôles de l'API (les nouveaux projets Supabase ne les accordent plus automatiquement)
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.items, public.price_history to authenticated, service_role;
grant select on public.item_values, public.latest_auto_price to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
grant execute on function public.collection_history(date, integer) to authenticated, service_role;

-- 5. Produits scellés : identifiant Cardmarket et prix relevés depuis le guide de prix Cardmarket
alter table public.items add column if not exists cardmarket_id integer;
alter table public.price_history drop constraint if exists price_history_source_check;
alter table public.price_history add constraint price_history_source_check check (source in ('tcgdex', 'manuel', 'cardmarket'));
create or replace view public.latest_auto_price with (security_invoker = true) as select distinct on (item_id) item_id, value, date from public.price_history where source in ('tcgdex', 'cardmarket') order by item_id, date desc;
grant select on public.latest_auto_price to authenticated, service_role;

-- 6. Cartes gradées PSA : identifiant TCGplayer (fiche PokemonPriceTracker) et prix des ventes PSA
alter table public.items add column if not exists tcgplayer_id integer;
alter table public.price_history add column if not exists sales integer;
alter table public.price_history drop constraint if exists price_history_source_check;
alter table public.price_history add constraint price_history_source_check check (source in ('tcgdex', 'manuel', 'cardmarket', 'psa'));
create or replace view public.latest_auto_price with (security_invoker = true) as select distinct on (item_id) item_id, value, date from public.price_history where source in ('tcgdex', 'cardmarket', 'psa') order by item_id, date desc;
create or replace view public.item_values with (security_invoker = true) as select distinct on (item_id) item_id, value, low, avg30, date, source, sales from public.price_history order by item_id, date desc, (source = 'manuel') desc;
grant select on public.latest_auto_price, public.item_values to authenticated, service_role;

-- 7. Ajustement du prix automatique par élément (langue, état), en %.
--    Appliqué aux prix relevés (Cardmarket, PSA), jamais aux valeurs manuelles.
--    L'historique garde le prix brut : changer l'ajustement recalcule toute la courbe.
alter table public.items add column if not exists price_adjust numeric(6,2) check (price_adjust > -90 and price_adjust <= 500);
create or replace view public.item_values with (security_invoker = true) as select distinct on (ph.item_id) ph.item_id, case when ph.source <> 'manuel' and i.price_adjust is not null then round(ph.value * (1 + i.price_adjust / 100), 2)::numeric(10,2) else ph.value end as value, ph.low, ph.avg30, ph.date, ph.source, ph.sales, ph.value as raw_value from public.price_history ph join public.items i on i.id = ph.item_id order by ph.item_id, ph.date desc, (ph.source = 'manuel') desc;
create or replace function public.collection_history(p_from date, p_step integer default 1) returns table (d date, total numeric) language sql stable security invoker as $$ select g::date as d, coalesce(sum(i.quantity * case when p.source <> 'manuel' and i.price_adjust is not null then p.value * (1 + i.price_adjust / 100) else p.value end), 0) as total from generate_series(p_from::timestamp, current_date::timestamp, make_interval(days => p_step)) g cross join public.items i cross join lateral (select ph.value, ph.source from public.price_history ph where ph.item_id = i.id and ph.date <= g::date order by ph.date desc, (ph.source = 'manuel') desc limit 1) p group by g order by g; $$;
grant select on public.item_values to authenticated, service_role;

-- 8. Frais d'achat et ventes.
--    purchase_fees : frais de toute la ligne (port, commission), ajoutés au coût de revient.
--    sold_date, sold_price (unitaire), sold_fees : un objet vendu sort de la valeur de la collection
--    à partir de sa date de vente ; la courbe garde sa valeur avant la vente.
alter table public.items add column if not exists purchase_fees numeric(10,2) check (purchase_fees >= 0);
alter table public.items add column if not exists sold_date date;
alter table public.items add column if not exists sold_price numeric(10,2) check (sold_price >= 0);
alter table public.items add column if not exists sold_fees numeric(10,2) check (sold_fees >= 0);
create or replace function public.collection_history(p_from date, p_step integer default 1) returns table (d date, total numeric) language sql stable security invoker as $$ select g::date as d, coalesce(sum(i.quantity * case when p.source <> 'manuel' and i.price_adjust is not null then p.value * (1 + i.price_adjust / 100) else p.value end), 0) as total from generate_series(p_from::timestamp, current_date::timestamp, make_interval(days => p_step)) g cross join public.items i cross join lateral (select ph.value, ph.source from public.price_history ph where ph.item_id = i.id and ph.date <= g::date order by ph.date desc, (ph.source = 'manuel') desc limit 1) p where i.sold_date is null or i.sold_date > g::date group by g order by g; $$;

-- 9. Liste de souhaits : cartes et produits scellés voulus, avec prix cible.
create table if not exists public.wishlist (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('carte', 'scelle')),
  name text not null,
  tcgdex_id text,
  variant text,
  cardmarket_id integer,
  set_name text,
  card_number text,
  language text,
  target_price numeric(10,2) check (target_price >= 0),
  notes text,
  image_url text,
  created_at timestamptz not null default now()
);
alter table public.wishlist enable row level security;
drop policy if exists "wishlist_proprietaire" on public.wishlist;
create policy "wishlist_proprietaire" on public.wishlist for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.wishlist to authenticated, service_role;

-- 10. Notifications : un souhait déjà signalé à son prix cible n'est pas renotifié chaque jour.
alter table public.wishlist add column if not exists notified boolean not null default false;

-- 11. Scellés ouverts : opened_date. Un produit ouvert sort de la valeur de la collection à partir
--     de cette date, comme un objet vendu, mais sans montant de vente (son coût d'achat reste connu).
alter table public.items add column if not exists opened_date date;
create or replace function public.collection_history(p_from date, p_step integer default 1) returns table (d date, total numeric) language sql stable security invoker as $$ select g::date as d, coalesce(sum(i.quantity * case when p.source <> 'manuel' and i.price_adjust is not null then p.value * (1 + i.price_adjust / 100) else p.value end), 0) as total from generate_series(p_from::timestamp, current_date::timestamp, make_interval(days => p_step)) g cross join public.items i cross join lateral (select ph.value, ph.source from public.price_history ph where ph.item_id = i.id and ph.date <= g::date order by ph.date desc, (ph.source = 'manuel') desc limit 1) p where (i.sold_date is null or i.sold_date > g::date) and (i.opened_date is null or i.opened_date > g::date) group by g order by g; $$;

-- 12. Cartes tirées d'un produit ouvert : opened_from = identifiant de la ligne du produit ouvert.
--     Pas de clé étrangère : une restauration recrée les lignes dans n'importe quel ordre.
alter table public.items add column if not exists opened_from uuid;

-- Bloc 14 : catégorie « jumbo » (cartes géantes)
alter table public.items drop constraint if exists items_category_check;
alter table public.items add constraint items_category_check check (category in ('carte','gradee','scelle','jumbo'));

-- Bloc 15 : prix TCGplayer des cartes jumbo (source « tcgplayer »)
alter table public.price_history drop constraint if exists price_history_source_check;
alter table public.price_history add constraint price_history_source_check check (source in ('tcgdex', 'manuel', 'cardmarket', 'psa', 'tcgplayer'));
create or replace view public.latest_auto_price with (security_invoker = true) as select distinct on (item_id) item_id, value, date from public.price_history where source in ('tcgdex', 'cardmarket', 'psa', 'tcgplayer') order by item_id, date desc;
