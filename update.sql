-- Обновление: аватарка вишлиста. Выполните один раз в SQL Editor.
alter table public.wishlists
  add column if not exists avatar_url text not null default ''
  check (avatar_url = '' or avatar_url ~* '^https?://');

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

