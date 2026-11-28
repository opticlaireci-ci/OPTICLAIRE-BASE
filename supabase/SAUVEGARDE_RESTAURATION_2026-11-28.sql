-- ============================================================================
--  OPTICLAIRE — SAUVEGARDE COMPLÈTE ET RESTAURATION (2026-11-28)
--  Supabase → SQL Editor → New query → coller TOUT ce fichier → RUN
--  ENTIÈREMENT IDEMPOTENT : peut être exécuté plusieurs fois sans risque.
--
--  À exécuter :
--   • sur le projet ACTUEL : pour activer le bouton « Télécharger la
--     sauvegarde » (Espace Administrateur) ;
--   • sur un NOUVEAU projet (après INSTALLATION_NOUVEAU_PROJET.sql et les
--     autres scripts) : pour activer le bouton « Importer une sauvegarde ».
--
--  Ce script NE MODIFIE AUCUNE DONNÉE. Il ajoute des fonctions réservées aux
--  administrateurs (super_admin, admin, administrateur) :
--   • lecture de TOUTES les tables du schéma public — découvertes
--     automatiquement : une table ajoutée plus tard est sauvegardée aussi ;
--   • liste des fichiers stockés (ordonnances, justificatifs…) ;
--   • comptes utilisateurs (adresse, mot de passe chiffré) pour les recréer
--     à l'identique sur un nouveau projet ;
--   • restauration (écriture) table par table, compartiments de fichiers,
--     comptes, compteurs.
--  Et deux règles d'accès aux fichiers : un administrateur peut lire et
--  déposer tous les fichiers (nécessaire pour sauvegarder et restaurer).
-- ============================================================================


-- ############################################################################
-- #  A — LECTURE (SAUVEGARDE)
-- ############################################################################

-- Contrôle commun : administrateurs seulement.
create or replace function public.sauvegarde__verifier_admin()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.est_admin(), false) then
    raise exception 'Accès refusé : la sauvegarde et la restauration sont réservées aux administrateurs.'
      using errcode = '42501';
  end if;
end;
$$;

-- Liste de toutes les tables du schéma public : nombre de lignes, clé
-- primaire, colonnes, tables dont elle dépend (clés étrangères).
create or replace function public.sauvegarde_inventaire()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  resultat jsonb := '[]'::jsonb;
  n bigint;
  cle jsonb;
  colonnes jsonb;
  dependances jsonb;
begin
  perform public.sauvegarde__verifier_admin();
  for r in
    select c.oid, c.relname
      from pg_class c
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relkind in ('r', 'p')
     order by c.relname
  loop
    execute format('select count(*) from public.%I', r.relname) into n;
    select coalesce(jsonb_agg(a.attname order by array_position(i.indkey::int2[], a.attnum)), '[]'::jsonb)
      into cle
      from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = r.oid and i.indisprimary;
    select coalesce(jsonb_agg(jsonb_build_object(
             'nom', a.attname,
             'type', format_type(a.atttypid, a.atttypmod),
             'genere', a.attgenerated <> '',
             'identite', a.attidentity::text
           ) order by a.attnum), '[]'::jsonb)
      into colonnes
      from pg_attribute a
     where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped;
    select coalesce(jsonb_agg(distinct cf.relname), '[]'::jsonb)
      into dependances
      from pg_constraint k
      join pg_class cf on cf.oid = k.confrelid
      join pg_namespace nf on nf.oid = cf.relnamespace
     where k.conrelid = r.oid and k.contype = 'f' and cf.oid <> r.oid and nf.nspname = 'public';
    resultat := resultat || jsonb_build_array(jsonb_build_object(
      'nom', r.relname, 'lignes', n, 'cle', cle, 'colonnes', colonnes, 'dependances', dependances));
  end loop;
  return resultat;
end;
$$;

-- Une page de lignes d'une table (ordre stable : clé primaire).
create or replace function public.sauvegarde_lire(p_table text, p_decalage integer default 0, p_limite integer default 500)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rel oid;
  ordre text;
  resultat jsonb;
begin
  perform public.sauvegarde__verifier_admin();
  select c.oid into rel
    from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relkind in ('r', 'p') and c.relname = p_table;
  if rel is null then
    raise exception 'Table inconnue : %', p_table;
  end if;
  select string_agg(format('%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
    into ordre
    from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
   where i.indrelid = rel and i.indisprimary;
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (select * from public.%I order by %s offset %s limit %s) t',
    p_table, coalesce(ordre, 'ctid'), greatest(coalesce(p_decalage, 0), 0), least(greatest(coalesce(p_limite, 500), 1), 5000))
    into resultat;
  return resultat;
end;
$$;

-- Fichiers stockés (Supabase Storage) : compartiments et liste des fichiers.
create or replace function public.sauvegarde_stockage()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  compartiments jsonb;
  fichiers jsonb;
begin
  perform public.sauvegarde__verifier_admin();
  begin
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', b.id, 'name', b.name, 'public', b.public,
             'file_size_limit', b.file_size_limit, 'allowed_mime_types', b.allowed_mime_types)), '[]'::jsonb)
      into compartiments from storage.buckets b;
    select coalesce(jsonb_agg(jsonb_build_object(
             'compartiment', o.bucket_id, 'nom', o.name,
             'taille', (o.metadata->>'size'), 'type', (o.metadata->>'mimetype')) order by o.bucket_id, o.name), '[]'::jsonb)
      into fichiers from storage.objects o
     where o.name is not null and right(o.name, 1) <> '/' and o.name not like '%/.emptyFolderPlaceholder';
  exception when others then
    return jsonb_build_object('erreur', sqlerrm, 'compartiments', '[]'::jsonb, 'fichiers', '[]'::jsonb);
  end;
  return jsonb_build_object('compartiments', compartiments, 'fichiers', fichiers);
end;
$$;

-- Comptes utilisateurs (Supabase Auth), mot de passe CHIFFRÉ compris : ils
-- peuvent ainsi être recréés à l'identique (même identifiant, même mot de
-- passe) sur un nouveau projet.
create or replace function public.sauvegarde_comptes()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  comptes jsonb;
  identites jsonb;
begin
  perform public.sauvegarde__verifier_admin();
  begin
    select coalesce(jsonb_agg(to_jsonb(u)), '[]'::jsonb) into comptes from auth.users u;
  exception when others then
    return jsonb_build_object('erreur', sqlerrm);
  end;
  begin
    select coalesce(jsonb_agg(to_jsonb(i)), '[]'::jsonb) into identites from auth.identities i;
  exception when others then
    identites := '[]'::jsonb;
  end;
  return jsonb_build_object('comptes', comptes, 'identites', identites);
end;
$$;


-- ############################################################################
-- #  B — RESTAURATION (ÉCRITURE)
-- ############################################################################

-- Insertion générique : seules les colonnes présentes à la fois dans la
-- sauvegarde et dans la table cible ; clé primaire existante → remplacée par
-- la version de la sauvegarde (p_remplacer) ou laissée telle quelle.
create or replace function public.restauration__inserer(p_schema text, p_table text, p_lignes jsonb, p_remplacer boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  rel oid;
  cols text;
  cle text;
  maj text;
  identite boolean;
  conflit text;
  egal text;
  n integer := 0;
begin
  if p_lignes is null or jsonb_typeof(p_lignes) <> 'array' or jsonb_array_length(p_lignes) = 0 then
    return 0;
  end if;
  select c.oid into rel
    from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = p_schema and c.relkind in ('r', 'p') and c.relname = p_table;
  if rel is null then
    raise exception 'Table absente du projet : %.% (exécutez d''abord les scripts d''installation).', p_schema, p_table
      using errcode = '42P01';
  end if;
  select string_agg(format('%I', a.attname), ', ' order by a.attnum),
         bool_or(a.attidentity = 'a')
    into cols, identite
    from pg_attribute a
   where a.attrelid = rel and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     and exists (select 1 from jsonb_object_keys(p_lignes->0) k where k = a.attname);
  if cols is null then
    return 0;
  end if;
  select string_agg(format('%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
    into cle
    from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
   where i.indrelid = rel and i.indisprimary;
  if cle is not null and p_remplacer then
    select string_agg(format('%1$I = excluded.%1$I', a.attname), ', ' order by a.attnum)
      into maj
      from pg_attribute a
     where a.attrelid = rel and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and exists (select 1 from jsonb_object_keys(p_lignes->0) k where k = a.attname)
       and not exists (select 1 from pg_index i where i.indrelid = rel and i.indisprimary and a.attnum = any(i.indkey));
    conflit := format('on conflict (%s) do %s', cle, case when maj is null then 'nothing' else 'update set ' || maj end);
  else
    conflit := 'on conflict do nothing';
  end if;
  if cle is null then
    -- Table sans clé primaire : une ligne déjà présente à l'identique n'est
    -- pas recopiée (un import relancé ne crée pas de doublons).
    select string_agg(format('(e.%1$I)::text is not distinct from (x.%1$I)::text', a.attname), ' and ' order by a.attnum)
      into egal
      from pg_attribute a
     where a.attrelid = rel and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and exists (select 1 from jsonb_object_keys(p_lignes->0) k where k = a.attname);
    execute format('insert into %I.%I (%s) %s select %s from jsonb_populate_recordset(null::%I.%I, $1) x where not exists (select 1 from %I.%I e where %s) %s',
                   p_schema, p_table, cols,
                   case when identite then 'overriding system value' else '' end,
                   cols, p_schema, p_table, p_schema, p_table, egal, conflit)
      using p_lignes;
  else
    execute format('insert into %I.%I (%s) %s select %s from jsonb_populate_recordset(null::%I.%I, $1) %s',
                   p_schema, p_table, cols,
                   case when identite then 'overriding system value' else '' end,
                   cols, p_schema, p_table, conflit)
      using p_lignes;
  end if;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Restaure un lot de lignes d'une table du schéma public, à l'identique :
-- les déclencheurs de la table (horodatage, protections, journal…) sont
-- suspendus pendant l'écriture pour garder les valeurs de la sauvegarde.
create or replace function public.restauration_ecrire(p_table text, p_lignes jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
  suspendus boolean := false;
begin
  perform public.sauvegarde__verifier_admin();
  begin
    execute format('alter table public.%I disable trigger user', p_table);
    suspendus := true;
  exception when others then
    suspendus := false;  -- table appartenant à un autre rôle : écriture avec ses déclencheurs
  end;
  n := public.restauration__inserer('public', p_table, p_lignes, true);
  if suspendus then
    execute format('alter table public.%I enable trigger user', p_table);
  end if;
  return n;
end;
$$;

-- Recrée les compartiments de fichiers manquants (ordonnances, justificatifs…).
create or replace function public.restauration_compartiments(p_compartiments jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  b jsonb;
  n integer := 0;
begin
  perform public.sauvegarde__verifier_admin();
  for b in select * from jsonb_array_elements(coalesce(p_compartiments, '[]'::jsonb)) loop
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (b->>'id', coalesce(b->>'name', b->>'id'), coalesce((b->>'public')::boolean, false),
            nullif(b->>'file_size_limit', '')::bigint,
            case when jsonb_typeof(b->'allowed_mime_types') = 'array'
                 then array(select jsonb_array_elements_text(b->'allowed_mime_types')) end)
    on conflict (id) do nothing;
    if found then n := n + 1; end if;
  end loop;
  return n;
end;
$$;

-- Recrée les comptes absents (même identifiant, même mot de passe). Un compte
-- dont l'identifiant ou l'adresse existe déjà n'est pas touché.
create or replace function public.restauration_comptes(p_comptes jsonb, p_identites jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  comptes jsonb;
  n_comptes integer := 0;
  n_identites integer := 0;
begin
  perform public.sauvegarde__verifier_admin();
  -- Champs « jeton » vides et non NULL : sinon la connexion échoue sur
  -- certaines versions de Supabase Auth.
  select coalesce(jsonb_agg(u || jsonb_build_object(
           'confirmation_token', coalesce(u->>'confirmation_token', ''),
           'recovery_token', coalesce(u->>'recovery_token', ''),
           'email_change_token_new', coalesce(u->>'email_change_token_new', ''),
           'email_change', coalesce(u->>'email_change', ''))), '[]'::jsonb)
    into comptes
    from jsonb_array_elements(coalesce(p_comptes, '[]'::jsonb)) u
   where not exists (select 1 from auth.users x where x.id::text = u->>'id' or lower(x.email) = lower(u->>'email'));
  begin
    n_comptes := public.restauration__inserer('auth', 'users', comptes, false);
    n_identites := public.restauration__inserer('auth', 'identities',
      (select coalesce(jsonb_agg(i), '[]'::jsonb) from jsonb_array_elements(coalesce(p_identites, '[]'::jsonb)) i
        where exists (select 1 from auth.users x where x.id::text = i->>'user_id')), false);
  exception when others then
    return jsonb_build_object('erreur', sqlerrm, 'comptes', 0, 'identites', 0);
  end;
  return jsonb_build_object('comptes', n_comptes, 'identites', n_identites);
end;
$$;

-- Compteurs automatiques (séquences) remis au niveau des données restaurées.
create or replace function public.restauration_compteurs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  perform public.sauvegarde__verifier_admin();
  for r in
    select s.oid as seq, t.relname as tab, a.attname as col
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
      join pg_class t on t.oid = d.refobjid
      join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
      join pg_namespace ns on ns.oid = t.relnamespace
     where s.relkind = 'S' and ns.nspname = 'public'
  loop
    execute format('select setval(%s, greatest(coalesce((select max(%I)::bigint from public.%I), 0), 1))',
                   r.seq, r.col, r.tab);
    n := n + 1;
  end loop;
  return n;
end;
$$;


-- ############################################################################
-- #  C — DROITS
-- ############################################################################
do $$
declare
  f text;
begin
  foreach f in array array[
    'sauvegarde__verifier_admin()', 'sauvegarde_inventaire()', 'sauvegarde_lire(text, integer, integer)',
    'sauvegarde_stockage()', 'sauvegarde_comptes()', 'restauration__inserer(text, text, jsonb, boolean)',
    'restauration_ecrire(text, jsonb)', 'restauration_compartiments(jsonb)', 'restauration_comptes(jsonb, jsonb)',
    'restauration_compteurs()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
-- L'insertion générique ne s'appelle pas directement depuis l'application.
revoke execute on function public.restauration__inserer(text, text, jsonb, boolean) from authenticated;

-- Fichiers : un administrateur peut lire et déposer tous les fichiers stockés
-- (sauvegarde et restauration des ordonnances, justificatifs…).
do $$
begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists sauvegarde_admin_lecture on storage.objects';
    execute 'create policy sauvegarde_admin_lecture on storage.objects for select to authenticated using (public.est_admin())';
    execute 'drop policy if exists restauration_admin_depot on storage.objects';
    execute 'create policy restauration_admin_depot on storage.objects for insert to authenticated with check (public.est_admin())';
    execute 'drop policy if exists restauration_admin_remplacement on storage.objects';
    execute 'create policy restauration_admin_remplacement on storage.objects for update to authenticated using (public.est_admin()) with check (public.est_admin())';
  end if;
end $$;

notify pgrst, 'reload schema';


-- ############################################################################
-- #  VÉRIFICATION (seul ce résultat s'affiche)
-- ############################################################################
select 'Fonctions de sauvegarde et restauration' as element,
       case when count(*) = 10 then 'installées' else 'INCOMPLÈTES (' || count(*) || '/10)' end as etat
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in (
   'sauvegarde__verifier_admin', 'sauvegarde_inventaire', 'sauvegarde_lire', 'sauvegarde_stockage',
   'sauvegarde_comptes', 'restauration__inserer', 'restauration_ecrire', 'restauration_compartiments',
   'restauration_comptes', 'restauration_compteurs')
union all
select 'Tables sauvegardées (schéma public)',
       (select count(*)::text from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
         where ns.nspname = 'public' and c.relkind in ('r', 'p'));
