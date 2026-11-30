-- 065 Cooler sticker: one QR per cooler that opens the customer portal of the store the cooler stands at NOW,
-- with that cooler already chosen (Wanda 30 Nov). The barcode label stays as it is (reps' Magnum apps read it);
-- this is a SECOND sticker, printed on its own.
--  * The QR holds /k/<token>: a random token per cooler (never the barcode, so store links cannot be guessed).
--  * Scanning finds the cooler's store (Magnum: assets_live at a Location; self-managed: coolerco_assets at an
--    Outlet), creates the store's portal link if it has none (same link as Customers & portal links), and returns it.
--  * Cooler not at a store -> 'not_at_store'; store link switched off -> 'link_off'; unknown token -> 'unknown'.
-- Add-only. Rollback: coolerco_065_rollback.sql.  Plain ASCII.

create table if not exists public.coolerco_cooler_tags (
  token           text primary key,
  client_code     text not null default 'MAGNUM',
  asset           text not null,              -- Magnum: assets_live.name (AST-...); others: coolerco_assets.asset_number
  bar_code        text,
  created_at      timestamptz not null default now(),
  created_by      text default coalesce(auth.jwt() ->> 'email', 'user'),
  printed_at      timestamptz,
  print_count     int not null default 0,
  scans           int not null default 0,
  last_scanned_at timestamptz,
  last_pos        text,
  unique (client_code, asset)
);
alter table public.coolerco_cooler_tags enable row level security;
revoke all on public.coolerco_cooler_tags from public, anon, authenticated;   -- functions only

-- Staff: tokens for a list of coolers (made when missing). p_printed = true also counts a print.
create or replace function public.coolerco_cooler_tags_for(p_client text, p_assets text[], p_printed boolean default false)
returns table (asset text, token text, bar_code text, printed_at timestamptz, scans int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare a text; v_bar text; v_client text := coalesce(nullif(p_client, ''), 'MAGNUM');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if v_client = 'MAGNUM' then
    if public.coolerco_magnum_blocked() then raise exception 'Not allowed'; end if;
  elsif exists (select 1 from unnest(coalesce(p_assets, '{}')) u(a)
                  left join public.coolerco_assets x on x.client_code = v_client and x.asset_number = u.a
                 where x.id is null or not public.coolerco_can_see(v_client, x.warehouse_code)) then
    raise exception 'Not allowed (cooler not found or not yours)';
  end if;
  foreach a in array coalesce(p_assets, '{}') loop
    if not exists (select 1 from public.coolerco_cooler_tags t where t.client_code = v_client and t.asset = a) then
      if v_client = 'MAGNUM' then select l.bar_code into v_bar from public.assets_live l where l.name = a limit 1;
      else select x.asset_number into v_bar from public.coolerco_assets x where x.client_code = v_client and x.asset_number = a limit 1; end if;
      insert into public.coolerco_cooler_tags (token, client_code, asset, bar_code)
      values (substr(replace(gen_random_uuid()::text, '-', ''), 1, 16), v_client, a, v_bar)
      on conflict on constraint coolerco_cooler_tags_client_code_asset_key do nothing;
    end if;
  end loop;
  if p_printed then
    update public.coolerco_cooler_tags t set printed_at = now(), print_count = t.print_count + 1
     where t.client_code = v_client and t.asset = any(p_assets);
  end if;
  return query select t.asset, t.token, t.bar_code, t.printed_at, t.scans
                 from public.coolerco_cooler_tags t where t.client_code = v_client and t.asset = any(p_assets);
end $$;
revoke all on function public.coolerco_cooler_tags_for(text, text[], boolean) from public, anon;
grant execute on function public.coolerco_cooler_tags_for(text, text[], boolean) to authenticated;

-- Public (the phone that scans the sticker): which store link to open.
create or replace function public.coolerco_cooler_tag_open(p_token text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.coolerco_cooler_tags; v_pos text; v_name text; l public.coolerco_portal_links; o public.coolerco_outlets;
begin
  select * into t from public.coolerco_cooler_tags where token = p_token;
  if not found then return jsonb_build_object('status', 'unknown'); end if;

  if t.client_code = 'MAGNUM' then
    select a.assign_account_local_code into v_pos from public.assets_live a
     where a.name = t.asset and a.asset_location = 'Location' and a.assign_account_local_code like 'L%' limit 1;
  else
    select a.location_code into v_pos from public.coolerco_assets a
     where a.client_code = t.client_code and a.asset_number = t.asset and a.location_type = 'Outlet' limit 1;
  end if;

  update public.coolerco_cooler_tags set scans = scans + 1, last_scanned_at = now(), last_pos = v_pos where token = p_token;
  if v_pos is null then return jsonb_build_object('status', 'not_at_store', 'barcode', t.bar_code); end if;

  select * into l from public.coolerco_portal_links where pos_local_code = v_pos limit 1;
  if not found then
    if t.client_code = 'MAGNUM' then
      insert into public.coolerco_portal_links (pos_local_code, point_of_sale, contact_name, contact_number, mobile_number, client_code, created_by)
      select v_pos,
             coalesce((select point_of_sale from public.coolerco_pos_warehouse where pos_local_code = v_pos),
                      (select point_of_sale from public.cases where pos_local_code = v_pos order by created_on desc limit 1)),
             c.case_contact_name, c.case_contact_number, c.case_mobile_number, 'MAGNUM', 'cooler sticker'
        from (select 1) d
        left join lateral (select case_contact_name, case_contact_number, case_mobile_number from public.cases
                            where pos_local_code = v_pos and coalesce(case_contact_name, case_contact_number, case_mobile_number) is not null
                            order by created_on desc limit 1) c on true
      returning * into l;
    else
      select * into o from public.coolerco_outlets where client_code = t.client_code and outlet_code = v_pos;
      insert into public.coolerco_portal_links (pos_local_code, point_of_sale, contact_name, mobile_number, email, client_code, created_by)
      values (v_pos, coalesce(o.name, v_pos), o.contact_person, o.mobile_number, o.email, t.client_code, 'cooler sticker')
      returning * into l;
    end if;
  end if;
  if not l.active then return jsonb_build_object('status', 'link_off', 'store', l.point_of_sale); end if;
  return jsonb_build_object('status', 'ok', 'portal', l.token, 'asset', t.asset, 'store', l.point_of_sale);
end $$;
revoke all on function public.coolerco_cooler_tag_open(text) from public;
grant execute on function public.coolerco_cooler_tag_open(text) to anon, authenticated;

-- Every cooler leaves the warehouse with a barcode (Wanda 30 Nov). Register coolers (Tiger / Demo): picking shows
-- "print the barcode first" while has_label is not true; printing (or a camera scan of the label at picking) sets it.
create or replace function public.coolerco_register_label_set(p_client text, p_asset text, p_has boolean default true)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare w text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select warehouse_code into w from public.coolerco_assets where client_code = p_client and asset_number = p_asset;
  if not found then return false; end if;
  if not public.coolerco_can_see(p_client, w) then raise exception 'Not allowed'; end if;
  update public.coolerco_assets set has_label = p_has, updated_at = now(), updated_by = coalesce(auth.jwt() ->> 'email', 'user')
   where client_code = p_client and asset_number = p_asset;
  return true;
end $$;
revoke all on function public.coolerco_register_label_set(text, text, boolean) from public, anon;
grant execute on function public.coolerco_register_label_set(text, text, boolean) to authenticated;
