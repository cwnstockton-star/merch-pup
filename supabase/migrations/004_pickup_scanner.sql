-- ============================================================
-- 004 — Pickup scanner + offline check
-- Safe to run more than once.
-- ============================================================

-- When an order was handed over (shown as "Already picked up at 9:42 PM")
alter table public.orders add column if not exists picked_up_at timestamptz;

-- Signed QR contents (order code + event + items + server signature), so a
-- promoter's phone can confirm an order is real even with no signal
alter table public.orders add column if not exists pickup_token text;


-- ── mark_order_picked_up ─────────────────────────────────────
-- Marks an order picked up by its pickup code. Only the event's owner can do
-- this. Locks the row first, so two staff phones scanning the same code at
-- once can't both succeed — the second one gets 'already_picked_up'.
--
-- p_scanned_at: when the scan really happened (offline scans sync later).
-- Returns { result, order_id, picked_up_at } where result is one of
-- 'picked_up' | 'already_picked_up' | 'refunded' | 'not_ready' | 'not_found' | 'not_allowed'
create or replace function public.mark_order_picked_up(
  p_event_id   uuid,
  p_code       text,
  p_scanned_at timestamptz default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  if not exists (
    select 1 from public.events where id = p_event_id and owner_id = auth.uid()
  ) then
    return jsonb_build_object('result', 'not_allowed');
  end if;

  select * into v_order
    from public.orders
   where event_id = p_event_id
     and qr_code = upper(trim(p_code))
   for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.status = 'paid' then
    update public.orders
       set status = 'picked_up',
           picked_up_at = least(coalesce(p_scanned_at, now()), now())
     where id = v_order.id
     returning * into v_order;
    return jsonb_build_object(
      'result', 'picked_up', 'order_id', v_order.id, 'picked_up_at', v_order.picked_up_at
    );
  end if;

  return jsonb_build_object(
    'result', case v_order.status
                when 'picked_up' then 'already_picked_up'
                when 'refunded'  then 'refunded'
                else 'not_ready'
              end,
    'order_id', v_order.id,
    'picked_up_at', v_order.picked_up_at
  );
end;
$$;

revoke all on function public.mark_order_picked_up(uuid, text, timestamptz) from public, anon;
grant execute on function public.mark_order_picked_up(uuid, text, timestamptz) to authenticated;
