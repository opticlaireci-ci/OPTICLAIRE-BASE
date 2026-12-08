-- ============================================================================
--  OPTICLAIRE — MODE FESTIF SUR LA PAGE DE CONNEXION (2026-12-08)
--  Supabase → SQL Editor → New query → coller TOUT ce fichier → RUN
--  Idempotent. Ne modifie aucune donnée.
--
--  Le mode festif est enregistré dans la table app_data (clés
--  leclaire_mode_festif et leclaire_modes_custom). Avant connexion, la page de
--  connexion n'a pas le droit de lire app_data : elle n'affichait le mode
--  festif que sur les navigateurs qui l'avaient gardé en mémoire.
--
--  Cette fonction donne, sans connexion, UNIQUEMENT ces réglages d'affichage :
--  mode festif actif, logos festifs, textes de la page de connexion
--  (leclaire_login_settings). Aucune autre donnée de app_data n'est exposée.
-- ============================================================================

create or replace function public.mode_festif_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mode', (select case jsonb_typeof(a.value) when 'array' then a.value else a.value -> 'value' end
               from public.app_data a where a.key = 'leclaire_mode_festif'),
    'custom', (select case jsonb_typeof(a.value) when 'array' then a.value else a.value -> 'value' end
                 from public.app_data a where a.key = 'leclaire_modes_custom'),
    'login', (select case jsonb_typeof(a.value) when 'array' then a.value else a.value -> 'value' end
                from public.app_data a where a.key = 'leclaire_login_settings')
  );
$$;

revoke all on function public.mode_festif_public() from public;
grant execute on function public.mode_festif_public() to anon, authenticated, service_role;

notify pgrst, 'reload schema';

-- Vérification (seul ce résultat s'affiche) : le mode festif tel que la page
-- de connexion le lira.
select 'Mode festif lu par la page de connexion' as element,
       coalesce(public.mode_festif_public() -> 'mode' ->> 0, 'aucun mode enregistré') as valeur;
