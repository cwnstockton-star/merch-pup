-- ============================================================
-- 005 — Let promoters see who placed each order
-- Safe to run more than once.
--
-- The promoter Orders tab and the pickup scanner show each order's fan name
-- and phone by following orders.fan_id → profiles. On the live database that
-- link was missing, so those order lists failed to load at all.
-- ============================================================

-- The link itself. NOT VALID = don't re-check old rows (some test orders may
-- belong to deleted accounts); every new order is still checked.
do $$ begin
  alter table public.orders
    add constraint orders_fan_id_profiles_fkey
    foreign key (fan_id) references public.profiles(id) not valid;
exception when duplicate_object then null; end $$;

-- Promoters can read the profile of a fan who ordered from one of THEIR
-- events (for name + phone at the merch table) — no one else's.
do $$ begin
  create policy "Promoters can view profiles of their customers"
    on public.profiles for select
    using (
      exists (
        select 1
          from public.orders o
          join public.events e on e.id = o.event_id
         where o.fan_id = profiles.id
           and e.owner_id = auth.uid()
      )
    );
exception when duplicate_object then null; end $$;

-- Tell the API to pick up the new link right away
notify pgrst, 'reload schema';
