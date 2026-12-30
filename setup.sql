-- Выполните весь файл в Supabase: SQL Editor → New query → Run

create table if not exists public.wishlists (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  created_at timestamptz not null default now()
);

alter table public.wishlists
  add column if not exists avatar_url text not null default ''
  check (avatar_url = '' or avatar_url ~* '^https?://');

create table if not exists public.pickup_points (
  id uuid primary key default gen_random_uuid(),
  wishlist_id uuid not null references public.wishlists(id) on delete cascade,
  market text not null check (char_length(market) between 1 and 50),
  address text not null check (char_length(address) between 1 and 300),
  created_at timestamptz not null default now()
);

create table if not exists public.gifts (
  id uuid primary key default gen_random_uuid(),
  wishlist_id uuid not null references public.wishlists(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  url text not null default '' check (url = '' or url ~* '^https?://'),
  image_url text not null default '' check (image_url = '' or image_url ~* '^https?://'),
  price text not null default '' check (char_length(price) <= 50),
  note text not null default '' check (char_length(note) <= 500),
  created_at timestamptz not null default now()
);

-- gift_id — первичный ключ, поэтому на один подарок возможна только одна бронь
create table if not exists public.bookings (
  gift_id uuid primary key references public.gifts(id) on delete cascade,
  token uuid not null,
  created_at timestamptz not null default now()
);

alter table public.wishlists     enable row level security;
alter table public.pickup_points enable row level security;
alter table public.gifts         enable row level security;
alter table public.bookings      enable row level security; -- политик нет: напрямую брони не видит никто

revoke all on public.wishlists, public.pickup_points, public.gifts, public.bookings from anon, authenticated;
grant select, insert, update, delete on public.wishlists, public.pickup_points, public.gifts to authenticated;

drop policy if exists own_wishlists on public.wishlists;
create policy own_wishlists on public.wishlists for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists own_points on public.pickup_points;
create policy own_points on public.pickup_points for all to authenticated
  using (exists (select 1 from public.wishlists w where w.id = wishlist_id and w.owner = auth.uid()))
  with check (exists (select 1 from public.wishlists w where w.id = wishlist_id and w.owner = auth.uid()));

drop policy if exists own_gifts on public.gifts;
create policy own_gifts on public.gifts for all to authenticated
  using (exists (select 1 from public.wishlists w where w.id = wishlist_id and w.owner = auth.uid()))
  with check (exists (select 1 from public.wishlists w where w.id = wishlist_id and w.owner = auth.uid()));

-- То, что видят гости по ссылке. Владельцу брони не показываются (сюрприз).
create or replace function public.get_wishlist(p_id uuid, p_token uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare
  w public.wishlists;
  is_owner boolean;
  has_booking boolean;
begin
  select * into w from public.wishlists where id = p_id;
  if not found then return null; end if;
  is_owner := coalesce(w.owner = auth.uid(), false);
  has_booking := exists (
    select 1 from public.bookings b join public.gifts g on g.id = b.gift_id
    where g.wishlist_id = p_id and b.token = p_token);

  return json_build_object(
    'title', w.title,
    'avatar_url', w.avatar_url,
    'description', w.description,
    'is_owner', is_owner,
    'gifts', coalesce((
      select json_agg(json_build_object(
        'id', g.id, 'title', g.title, 'url', g.url, 'image_url', g.image_url,
        'price', g.price, 'note', g.note,
        'booked', (not is_owner and b.gift_id is not null),
        'mine', (not is_owner and coalesce(b.token = p_token, false))
      ) order by g.created_at)
      from public.gifts g left join public.bookings b on b.gift_id = g.id
      where g.wishlist_id = p_id), '[]'::json),
    'has_points', exists (select 1 from public.pickup_points where wishlist_id = p_id),
    -- адреса ПВЗ видны только тому, кто что-то забронировал
    'points', case when has_booking or is_owner then coalesce((
      select json_agg(json_build_object('market', market, 'address', address) order by created_at)
      from public.pickup_points where wishlist_id = p_id), '[]'::json)
      else '[]'::json end
  );
end $$;

create or replace function public.book_gift(p_gift uuid, p_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.bookings (gift_id, token)
  select g.id, p_token from public.gifts g
  join public.wishlists w on w.id = g.wishlist_id
  where g.id = p_gift and w.owner is distinct from auth.uid()
  on conflict (gift_id) do nothing;
  get diagnostics n = row_count;
  return n = 1;
end $$;

create or replace function public.cancel_booking(p_gift uuid, p_token uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.bookings where gift_id = p_gift and token = p_token;
$$;

grant execute on function public.get_wishlist(uuid, uuid),
  public.book_gift(uuid, uuid), public.cancel_booking(uuid, uuid) to anon, authenticated;

-- Хранилище фотографий: каждый загружает только в свою папку, до 5 МБ
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 5242880, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do nothing;

drop policy if exists photos_insert on storage.objects;
create policy photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists photos_select on storage.objects;
create policy photos_select on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
