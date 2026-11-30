-- ============================================================================
--  OPTICLAIRE — SAUVEGARDE COMPLÈTE ET RESTAURATION (2026-11-28)
--  Supabase → SQL Editor → New query → coller TOUT ce fichier → RUN
--  ENTIÈREMENT IDEMPOTENT : peut être exécuté plusieurs fois sans risque.
--
--  À exécuter sur le projet ACTUEL : il active le bouton « Télécharger la
--  sauvegarde » (Espace Administrateur → Sauvegarde des données).
--  (Mise à jour du 29/11/2026 : à relancer une fois, elle ajoute la structure
--  complète du projet à chaque sauvegarde.)
--
--  Sur un NOUVEAU projet, inutile : le fichier NOUVEAU_PROJET.sql contenu dans
--  chaque sauvegarde recrée tout, ces fonctions comprises.
--
--  Ce script NE MODIFIE AUCUNE DONNÉE. Il ajoute des fonctions réservées aux
--  administrateurs (super_admin, admin, administrateur) :
--   • lecture de TOUTES les tables du schéma public — découvertes
--     automatiquement : une table ajoutée plus tard est sauvegardée aussi ;
--   • liste des fichiers stockés (ordonnances, justificatifs…) ;
--   • comptes utilisateurs (adresse, mot de passe chiffré) pour les recréer
--     à l'identique sur un nouveau projet ;
--   • restauration (écriture) table par table, compartiments de fichiers,
--     comptes, compteurs ;
--   • description complète de la structure (tables, fonctions, règles
--     d'accès, droits, déclencheurs, temps réel, espaces de fichiers), dont
--     l'application fait le script NOUVEAU_PROJET.sql de chaque sauvegarde.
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
-- #  C — STRUCTURE COMPLÈTE (pour recréer le projet sur un NOUVEAU Supabase)
-- ############################################################################
-- Décrit TOUT ce qui compose la base, dans l'ordre où il faut le recréer :
-- extensions, types, compteurs, tables, fonctions, valeurs par défaut, vues,
-- clés et contrôles, liens entre tables, index, déclencheurs, règles d'accès
-- (RLS), droits, temps réel, espaces de fichiers. L'application en fait le
-- script NOUVEAU_PROJET.sql joint à chaque sauvegarde. Lecture seule.
create or replace function public.sauvegarde_structure()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  g record;
  instr jsonb := '[]'::jsonb;
  remarques jsonb := '[]'::jsonb;
  texte text;
  acl aclitem[];
  objet text;
  colonnes text[];
  cible jsonb;
begin
  perform public.sauvegarde__verifier_admin();

  -- 1. Extensions (celles de Supabase sont déjà là : « if not exists »).
  for r in
    select distinct n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
     where e.extname <> 'plpgsql' and n.nspname not in ('public', 'pg_catalog')
  loop
    instr := instr || jsonb_build_object('etape', 'Extensions', 'objet', r.nspname,
      'sql', format('create schema if not exists %I', r.nspname));
  end loop;
  for r in
    select e.extname, n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
     where e.extname <> 'plpgsql' order by e.extname
  loop
    instr := instr || jsonb_build_object('etape', 'Extensions', 'objet', r.extname,
      'sql', format('create extension if not exists %I with schema %I', r.extname, r.nspname));
  end loop;

  -- 2. Types (listes de valeurs, types composés, domaines).
  for r in
    select t.oid, t.typname, t.typtype, t.typrelid, t.typbasetype, t.typtypmod, t.typdefault, t.typnotnull
      from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'public'
       and (t.typtype in ('e', 'd')
            or (t.typtype = 'c' and exists (select 1 from pg_class k where k.oid = t.typrelid and k.relkind = 'c')))
       and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e')
     order by t.oid
  loop
    if r.typtype = 'e' then
      select format('create type public.%I as enum (%s)', r.typname,
                    coalesce(string_agg(quote_literal(e.enumlabel), ', ' order by e.enumsortorder), ''))
        into texte from pg_enum e where e.enumtypid = r.oid;
    elsif r.typtype = 'c' then
      select format('create type public.%I as (%s)', r.typname,
                    string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ' order by a.attnum))
        into texte from pg_attribute a where a.attrelid = r.typrelid and a.attnum > 0 and not a.attisdropped;
    else
      texte := format('create domain public.%I as %s', r.typname, format_type(r.typbasetype, r.typtypmod))
        || coalesce(' default ' || r.typdefault, '')
        || case when r.typnotnull then ' not null' else '' end
        || coalesce((select string_agg(format(' constraint %I %s', c.conname, pg_get_constraintdef(c.oid)), '' order by c.oid)
                       from pg_constraint c where c.contypid = r.oid), '');
    end if;
    instr := instr || jsonb_build_object('etape', 'Types', 'objet', r.typname, 'sql', texte);
  end loop;

  -- 3. Compteurs (séquences hors colonnes d'identité).
  for r in
    select k.relname, s.* from pg_sequence s join pg_class k on k.oid = s.seqrelid
      join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public'
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype in ('i', 'e'))
     order by k.oid
  loop
    instr := instr || jsonb_build_object('etape', 'Compteurs', 'objet', r.relname,
      'sql', format('create sequence if not exists public.%I as %s increment by %s minvalue %s maxvalue %s start with %s cache %s%s',
                    r.relname, format_type(r.seqtypid, null), r.seqincrement, r.seqmin, r.seqmax, r.seqstart, r.seqcache,
                    case when r.seqcycle then ' cycle' else '' end));
  end loop;

  -- 4. Tables : colonnes, types, identité, colonnes calculées, NOT NULL.
  --    (Valeurs par défaut après les fonctions : elles peuvent en appeler.)
  for r in
    select k.oid, k.relname, k.relkind, k.relpersistence, k.relispartition
      from pg_class k join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p')
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by k.relispartition, k.oid
  loop
    if r.relispartition then
      select format('create table if not exists public.%I partition of %s %s', r.relname, h.inhparent::regclass,
                    pg_get_expr(k.relpartbound, k.oid))
        into texte from pg_class k join pg_inherits h on h.inhrelid = k.oid where k.oid = r.oid;
    else
      select format('create %stable if not exists public.%I (%s)%s',
               case when r.relpersistence = 'u' then 'unlogged ' else '' end, r.relname,
               coalesce(string_agg(
                 format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod))
                 || case when a.attcollation <> 0 and a.attcollation <> t.typcollation
                         then (select format(' collate %I.%I', cn.nspname, co.collname)
                                 from pg_collation co join pg_namespace cn on cn.oid = co.collnamespace
                                where co.oid = a.attcollation)
                         else '' end
                 || case a.attidentity when 'a' then ' generated always as identity'
                                       when 'd' then ' generated by default as identity' else '' end
                 || case when a.attgenerated = 's' then ' generated always as (' || pg_get_expr(ad.adbin, ad.adrelid) || ') stored' else '' end
                 || case when a.attnotnull then ' not null' else '' end,
                 ', ' order by a.attnum), ''),
               case when r.relkind = 'p' then ' partition by ' || pg_get_partkeydef(r.oid) else '' end)
        into texte
        from pg_attribute a join pg_type t on t.oid = a.atttypid
        left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
       where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped;
    end if;
    instr := instr || jsonb_build_object('etape', 'Tables', 'objet', r.relname, 'sql', texte);
  end loop;

  -- 5. Fonctions et procédures (sauf celles des extensions).
  for r in
    select p.oid, p.proname, p.prokind from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     order by p.oid
  loop
    if r.prokind in ('f', 'p') then
      instr := instr || jsonb_build_object('etape', 'Fonctions', 'objet', r.proname, 'sql', pg_get_functiondef(r.oid));
    else
      remarques := remarques || to_jsonb(format('Fonction d''agrégat %s non reprise : à recréer à la main.', r.proname));
    end if;
  end loop;

  -- 6. Valeurs par défaut des colonnes.
  for r in
    select k.relname, a.attname, pg_get_expr(ad.adbin, ad.adrelid) as expr
      from pg_attrdef ad
      join pg_attribute a on a.attrelid = ad.adrelid and a.attnum = ad.adnum
      join pg_class k on k.oid = ad.adrelid join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p') and a.attgenerated = '' and a.attidentity = ''
       and not a.attisdropped
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by k.oid, a.attnum
  loop
    instr := instr || jsonb_build_object('etape', 'Valeurs par défaut', 'objet', r.relname || '.' || r.attname,
      'sql', format('alter table public.%I alter column %I set default %s', r.relname, r.attname, r.expr));
  end loop;

  -- 7. Vues.
  for r in
    select k.oid, k.relname, k.relkind, k.reloptions from pg_class k join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('v', 'm')
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by k.oid
  loop
    texte := regexp_replace(pg_get_viewdef(r.oid), ';\s*$', '');
    if r.relkind = 'v' then
      texte := format('create or replace view public.%I%s as %s', r.relname,
                      coalesce(' with (' || array_to_string(r.reloptions, ', ') || ')', ''), texte);
    else
      texte := format('create materialized view if not exists public.%I as %s with no data', r.relname, texte);
      remarques := remarques || to_jsonb(format('Vue matérialisée %s : recréée vide (refresh materialized view après l''import).', r.relname));
    end if;
    instr := instr || jsonb_build_object('etape', 'Vues', 'objet', r.relname, 'sql', texte);
  end loop;

  -- 8. Clés primaires, unicité, contrôles ; puis liens entre tables.
  for r in
    select k.relname, co.conname, co.contype, pg_get_constraintdef(co.oid) as def
      from pg_constraint co join pg_class k on k.oid = co.conrelid
      join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p') and co.contype in ('p', 'u', 'x', 'c', 'f')
       and co.conislocal
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by case co.contype when 'p' then 1 when 'u' then 2 when 'x' then 3 when 'c' then 4 else 5 end, k.oid, co.oid
  loop
    instr := instr || jsonb_build_object(
      'etape', case when r.contype = 'f' then 'Liens entre tables' else 'Clés et contrôles' end,
      'objet', r.relname || '.' || r.conname,
      'sql', format('alter table public.%I add constraint %I %s', r.relname, r.conname, r.def));
  end loop;

  -- 9. Index (hors ceux des clés et contraintes d'unicité).
  for r in
    select ic.relname as idx, pg_get_indexdef(i.indexrelid) as def
      from pg_index i join pg_class ic on ic.oid = i.indexrelid
      join pg_class k on k.oid = i.indrelid join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p', 'm')
       and not exists (select 1 from pg_constraint co where co.conindid = i.indexrelid and co.contype in ('p', 'u', 'x'))
       and not exists (select 1 from pg_inherits h where h.inhrelid = i.indexrelid)
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by i.indexrelid
  loop
    instr := instr || jsonb_build_object('etape', 'Index', 'objet', r.idx,
      'sql', regexp_replace(r.def, '^CREATE (UNIQUE )?INDEX ', 'CREATE \1INDEX IF NOT EXISTS '));
  end loop;

  -- 10. Compteurs rattachés à leur colonne.
  for r in
    select k.relname as seq, t.relname as tab, a.attname as col
      from pg_depend d
      join pg_class k on k.oid = d.objid and k.relkind = 'S'
      join pg_namespace n on n.oid = k.relnamespace
      join pg_class t on t.oid = d.refobjid
      join pg_namespace tn on tn.oid = t.relnamespace
      join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
     where d.classid = 'pg_catalog.pg_class'::regclass and d.deptype = 'a'
       and n.nspname = 'public' and tn.nspname = 'public'
     order by k.oid
  loop
    instr := instr || jsonb_build_object('etape', 'Compteurs', 'objet', r.seq,
      'sql', format('alter sequence public.%I owned by public.%I.%I', r.seq, r.tab, r.col));
  end loop;

  -- 11. Déclencheurs (tables de l'application, et ceux posés sur les comptes
  --     ou les fichiers qui appellent une fonction de l'application).
  for r in
    select tg.tgname, tg.tgenabled, tg.tgconstraint, k.relname, n.nspname, pg_get_triggerdef(tg.oid) as def
      from pg_trigger tg
      join pg_class k on k.oid = tg.tgrelid join pg_namespace n on n.oid = k.relnamespace
      join pg_proc p on p.oid = tg.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
     where not tg.tgisinternal and tg.tgparentid = 0
       and (n.nspname = 'public' or (n.nspname in ('auth', 'storage') and pn.nspname = 'public'))
     order by tg.oid
  loop
    instr := instr || jsonb_build_object('etape', 'Déclencheurs', 'objet', r.relname || '.' || r.tgname,
      'sql', case when r.tgconstraint = 0 then regexp_replace(r.def, '^CREATE TRIGGER ', 'CREATE OR REPLACE TRIGGER ') else r.def end);
    if r.tgenabled = 'D' then
      instr := instr || jsonb_build_object('etape', 'Déclencheurs', 'objet', r.relname || '.' || r.tgname,
        'sql', format('alter table %I.%I disable trigger %I', r.nspname, r.relname, r.tgname));
    end if;
  end loop;

  -- 12. Règles d'accès ligne par ligne (RLS).
  for r in
    select k.relname, k.relrowsecurity, k.relforcerowsecurity from pg_class k join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p') and (k.relrowsecurity or k.relforcerowsecurity)
     order by k.oid
  loop
    if r.relrowsecurity then
      instr := instr || jsonb_build_object('etape', 'Règles d''accès', 'objet', r.relname,
        'sql', format('alter table public.%I enable row level security', r.relname));
    end if;
    if r.relforcerowsecurity then
      instr := instr || jsonb_build_object('etape', 'Règles d''accès', 'objet', r.relname,
        'sql', format('alter table public.%I force row level security', r.relname));
    end if;
  end loop;
  for r in
    select pl.polname, pl.polpermissive, pl.polcmd, pl.polroles, k.relname, n.nspname,
           pg_get_expr(pl.polqual, pl.polrelid) as qual, pg_get_expr(pl.polwithcheck, pl.polrelid) as chk
      from pg_policy pl join pg_class k on k.oid = pl.polrelid join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' or (n.nspname = 'storage' and k.relname in ('objects', 'buckets'))
     order by n.nspname desc, k.oid, pl.oid
  loop
    instr := instr || jsonb_build_object('etape', 'Règles d''accès', 'objet', r.nspname || '.' || r.relname || ' : ' || r.polname,
      'sql', format('drop policy if exists %I on %I.%I', r.polname, r.nspname, r.relname));
    instr := instr || jsonb_build_object('etape', 'Règles d''accès', 'objet', r.nspname || '.' || r.relname || ' : ' || r.polname,
      'sql', format('create policy %I on %I.%I as %s for %s to %s%s%s', r.polname, r.nspname, r.relname,
                    case when r.polpermissive then 'permissive' else 'restrictive' end,
                    case r.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'all' end,
                    (select string_agg(case when x = 0 then 'public' else quote_ident(ro.rolname) end, ', ')
                       from unnest(r.polroles) x left join pg_roles ro on ro.oid = x),
                    coalesce(' using (' || r.qual || ')', ''), coalesce(' with check (' || r.chk || ')', '')));
  end loop;

  -- 13. Droits : tables, vues, compteurs, fonctions (qui peut lire, écrire,
  --     exécuter). On repart de zéro pour les rôles de Supabase, puis on
  --     redonne exactement les droits du projet sauvegardé.
  for r in
    select k.relname, k.relkind, coalesce(k.relacl, acldefault(case when k.relkind = 'S' then 's'::"char" else 'r'::"char" end, k.relowner)) as acl, k.relowner as proprio
      from pg_class k join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p', 'v', 'm', 'S')
       and not exists (select 1 from pg_depend d where d.objid = k.oid and d.deptype = 'e')
     order by k.oid
  loop
    objet := format('%s public.%I', case when r.relkind = 'S' then 'sequence' else 'table' end, r.relname);
    instr := instr || jsonb_build_object('etape', 'Droits', 'objet', r.relname,
      'sql', format('revoke all on %s from public, anon, authenticated, service_role', objet));
    for g in
      select coalesce(ro.rolname, '-') as role, a.grantee, a.is_grantable, string_agg(a.privilege_type, ', ' order by a.privilege_type) as droits
        from aclexplode(r.acl) with ordinality as a(grantor, grantee, privilege_type, is_grantable, rang)
        left join pg_roles ro on ro.oid = a.grantee
       where a.grantee <> r.proprio
       group by 1, 2, 3
       order by min(a.rang)
    loop
      instr := instr || jsonb_build_object('etape', 'Droits', 'objet', r.relname,
        'sql', format('grant %s on %s to %s%s', g.droits, objet,
                      case when g.grantee = 0 then 'public' else quote_ident(g.role) end,
                      case when g.is_grantable then ' with grant option' else '' end));
    end loop;
  end loop;
  for r in
    select p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) as args,
           coalesce(p.proacl, acldefault('f', p.proowner)) as acl, p.proowner as proprio
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     order by p.oid
  loop
    objet := format('%s public.%I(%s)', case when r.prokind = 'p' then 'procedure' else 'function' end, r.proname, r.args);
    instr := instr || jsonb_build_object('etape', 'Droits', 'objet', r.proname,
      'sql', format('revoke all on %s from public, anon, authenticated, service_role', objet));
    for g in
      select coalesce(ro.rolname, '-') as role, a.grantee, a.is_grantable
        from aclexplode(r.acl) with ordinality as a(grantor, grantee, privilege_type, is_grantable, rang)
        left join pg_roles ro on ro.oid = a.grantee
       where a.grantee <> r.proprio and a.privilege_type = 'EXECUTE'
       order by a.rang
    loop
      instr := instr || jsonb_build_object('etape', 'Droits', 'objet', r.proname,
        'sql', format('grant execute on %s to %s%s', objet,
                      case when g.grantee = 0 then 'public' else quote_ident(g.role) end,
                      case when g.is_grantable then ' with grant option' else '' end));
    end loop;
  end loop;

  -- 13 bis. Commentaires (tables, vues, colonnes, fonctions).
  for r in
    select format('comment on %s public.%I%s is %L',
                  case when d.objsubid > 0 then 'column'
                       when k.relkind = 'v' then 'view' when k.relkind = 'm' then 'materialized view'
                       when k.relkind = 'S' then 'sequence' else 'table' end,
                  k.relname,
                  case when d.objsubid > 0 then '.' || quote_ident(a.attname) else '' end,
                  d.description) as sql, k.relname as objet
      from pg_description d join pg_class k on k.oid = d.objoid and d.classoid = 'pg_catalog.pg_class'::regclass
      join pg_namespace n on n.oid = k.relnamespace
      left join pg_attribute a on a.attrelid = k.oid and a.attnum = d.objsubid
     where n.nspname = 'public' and k.relkind in ('r', 'p', 'v', 'm', 'S')
       and (d.objsubid = 0 or a.attnum is not null)
     order by k.oid, d.objsubid
  loop
    instr := instr || jsonb_build_object('etape', 'Commentaires', 'objet', r.objet, 'sql', r.sql);
  end loop;
  for r in
    select format('comment on %s public.%I(%s) is %L', case when p.prokind = 'p' then 'procedure' else 'function' end,
                  p.proname, pg_get_function_identity_arguments(p.oid), d.description) as sql, p.proname as objet
      from pg_description d join pg_proc p on p.oid = d.objoid and d.classoid = 'pg_catalog.pg_proc'::regclass
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind in ('f', 'p')
     order by p.oid
  loop
    instr := instr || jsonb_build_object('etape', 'Commentaires', 'objet', r.objet, 'sql', r.sql);
  end loop;

  -- 14. Temps réel (synchronisation entre appareils).
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    instr := instr || jsonb_build_object('etape', 'Temps réel', 'objet', 'supabase_realtime',
      'sql', 'do $tr$ begin if not exists (select 1 from pg_publication where pubname = ''supabase_realtime'') then create publication supabase_realtime; end if; end $tr$');
    for r in
      select pt.tablename from pg_publication_tables pt
       where pt.pubname = 'supabase_realtime' and pt.schemaname = 'public' order by pt.tablename
    loop
      instr := instr || jsonb_build_object('etape', 'Temps réel', 'objet', r.tablename,
        'sql', format('alter publication supabase_realtime add table public.%I', r.tablename));
    end loop;
  end if;
  for r in
    select k.oid, k.relname, k.relreplident from pg_class k join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and k.relkind in ('r', 'p') and k.relreplident in ('f', 'i')
     order by k.oid
  loop
    if r.relreplident = 'f' then
      texte := format('alter table public.%I replica identity full', r.relname);
    else
      select format('alter table public.%I replica identity using index %I', r.relname, ic.relname) into texte
        from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = r.oid and i.indisreplident;
    end if;
    if texte is not null then
      instr := instr || jsonb_build_object('etape', 'Temps réel', 'objet', r.relname, 'sql', texte);
    end if;
  end loop;

  -- 15. Espaces de fichiers (ordonnances, justificatifs…).
  if to_regclass('storage.buckets') is not null then
    for r in execute 'select to_jsonb(b) as b from storage.buckets b order by b.id' loop
      select array_agg(k order by o) into colonnes
        from unnest(array['id', 'name', 'public', 'file_size_limit', 'allowed_mime_types']) with ordinality as x(k, o)
       where r.b ? k;
      select jsonb_object_agg(k, r.b -> k) into cible from unnest(colonnes) k;
      instr := instr || jsonb_build_object('etape', 'Espaces de fichiers', 'objet', r.b ->> 'id',
        'sql', format('insert into storage.buckets (%1$s) select %1$s from jsonb_populate_record(null::storage.buckets, %2$L::jsonb) on conflict (id) do update set %3$s',
                      (select string_agg(quote_ident(k), ', ') from unnest(colonnes) k),
                      cible::text,
                      (select string_agg(format('%1$I = excluded.%1$I', k), ', ') from unnest(colonnes) k where k <> 'id')));
    end loop;
  end if;

  instr := instr || jsonb_build_object('etape', 'Fin', 'objet', 'API', 'sql', 'notify pgrst, ''reload schema''');

  return jsonb_build_object('instructions', instr, 'remarques', remarques,
                            'postgres', current_setting('server_version'));
end;
$$;


-- ############################################################################
-- #  D — DROITS
-- ############################################################################
do $$
declare
  f text;
begin
  foreach f in array array[
    'sauvegarde__verifier_admin()', 'sauvegarde_inventaire()', 'sauvegarde_lire(text, integer, integer)',
    'sauvegarde_stockage()', 'sauvegarde_comptes()', 'restauration__inserer(text, text, jsonb, boolean)',
    'restauration_ecrire(text, jsonb)', 'restauration_compartiments(jsonb)', 'restauration_comptes(jsonb, jsonb)',
    'restauration_compteurs()', 'sauvegarde_structure()'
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
       case when count(*) = 11 then 'installées' else 'INCOMPLÈTES (' || count(*) || '/11)' end as etat
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in (
   'sauvegarde__verifier_admin', 'sauvegarde_inventaire', 'sauvegarde_lire', 'sauvegarde_stockage',
   'sauvegarde_comptes', 'restauration__inserer', 'restauration_ecrire', 'restauration_compartiments',
   'restauration_comptes', 'restauration_compteurs', 'sauvegarde_structure')
union all
select 'Tables sauvegardées (schéma public)',
       (select count(*)::text from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
         where ns.nspname = 'public' and c.relkind in ('r', 'p'));
