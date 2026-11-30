-- Rollback of 065 (cooler sticker). Store links created by a scan stay (created_by = 'cooler sticker'); they are normal links.
drop function if exists public.coolerco_cooler_tag_open(text);
drop function if exists public.coolerco_cooler_tags_for(text, text[], boolean);
drop table if exists public.coolerco_cooler_tags;
drop function if exists public.coolerco_register_label_set(text, text, boolean);
