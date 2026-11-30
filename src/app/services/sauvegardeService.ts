/**
 * SAUVEGARDE COMPLÈTE ET RESTAURATION de toutes les données d'OPTICLAIRE.
 *
 * Sauvegarde : un fichier ZIP contenant
 *   • toutes les tables du schéma public (découvertes par la base elle-même :
 *     une table ajoutée plus tard est sauvegardée aussi), par morceaux JSON ;
 *   • tous les fichiers stockés (ordonnances, justificatifs…) ;
 *   • les comptes utilisateurs (mot de passe chiffré compris) et un script
 *     SQL qui les recrée à l'identique sur un nouveau projet ;
 *   • un manifeste (nombre de lignes de chaque table, fichiers…) et une notice.
 *
 * Restauration : sur un projet préparé (scripts d'installation + script de
 * sauvegarde), chaque table est réécrite à l'identique, dans l'ordre de leurs
 * dépendances, puis les fichiers, les comptes et les compteurs.
 *
 * Fonctions SQL : supabase/SAUVEGARDE_RESTAURATION_2026-11-28.sql
 * (administrateurs seulement).
 */
import { Zip, ZipDeflate, ZipPassThrough, unzipSync, strToU8, strFromU8 } from 'fflate';
import { supabase, serverFetch } from '../utils/supabaseClient';
import { TENANT } from '../config/tenant';
import { ANCIENNE_BASE_URL, ANCIENNE_BASE_CLE, ANCIENNE_TABLE } from '../leclaire/reprise';

export const FORMAT_SAUVEGARDE = 'opticlaire-sauvegarde';
export const VERSION_SAUVEGARDE = 1;
export const SCRIPT_SAUVEGARDE = 'supabase/SAUVEGARDE_RESTAURATION_2026-11-28.sql';
/** Dernière sauvegarde téléchargée (partagée entre les administrateurs). */
export const CLE_DERNIERE_SAUVEGARDE = 'leclaire_derniere_sauvegarde';

const LIGNES_PAR_PAGE = 500;
const LIGNES_PAR_MORCEAU = 2000;
const OCTETS_PAR_ENVOI = 900_000;

export interface Progression { etape: string; fait: number; total: number; detail?: string }
type SurProgres = (p: Progression) => void;

export interface ColonneInventaire { nom: string; type: string; genere: boolean; identite: string }
export interface TableInventaire { nom: string; lignes: number; cle: string[]; colonnes: ColonneInventaire[]; dependances: string[] }
export interface FichierSauvegarde { compartiment: string; nom: string; taille: number; type: string; chemin: string; sauvegarde: boolean; erreur?: string }

export interface ManifesteSauvegarde {
  format: string;
  version: number;
  date: string;
  application: string;
  projet: string;
  tables: Array<TableInventaire & { lignesSauvegardees: number; morceaux: string[] }>;
  stockage: { compartiments: any[]; fichiers: FichierSauvegarde[]; erreur?: string };
  comptes: { nombre: number; identites: number; motsDePasse: boolean; erreur?: string };
  totaux: { tables: number; lignes: number; fichiers: number; octetsFichiers: number };
  /** Répartition par application (même projet Supabase). */
  parties?: { opticlaire: PartieSauvegarde; leclaire: PartieSauvegarde };
  /** Structure complète du projet (script NOUVEAU_PROJET.sql pour un nouveau Supabase). */
  structure?: { fichier?: string; instructions: number; tables: number; fonctions: number; regles: number; erreur?: string };
  /** Copie d'archive de l'ancienne base LECLAIRE (projet Supabase séparé). */
  ancienneBaseLeclaire?: { projet: string; table: string; lignes: number; fichier?: string; erreur?: string };
  remarques: string[];
}
export interface PartieSauvegarde { tables: number; lignes: number; fichiers: number; nomsTables: string[] }

/** Table ou espace de fichiers appartenant à LECLAIRE (caisse des ouvertures et missions). */
export const estTableLeclaire = (nom: string) => /^leclaire_/i.test(nom);
export const estEspaceLeclaire = (compartiment: string) => /^leclaire/i.test(compartiment);

export class FonctionsSauvegardeAbsentes extends Error {
  constructor() {
    super(`Les fonctions de sauvegarde ne sont pas encore installées sur ce projet Supabase : exécutez le script ${SCRIPT_SAUVEGARDE} (Supabase → SQL Editor), puis réessayez.`);
    this.name = 'FonctionsSauvegardeAbsentes';
  }
}

function echec(err: any, action: string): never {
  const code = String(err?.code || '');
  const msg = String(err?.message || err || '');
  if (code === 'PGRST202' || code === '42883' || /could not find the function|function .* does not exist/i.test(msg)) throw new FonctionsSauvegardeAbsentes();
  if (code === '42501' || /accès refusé|permission denied/i.test(msg)) {
    throw new Error('Accès refusé : la sauvegarde et la restauration sont réservées aux administrateurs.');
  }
  throw new Error(`${action} : ${msg}`);
}

async function rpc<T>(fonction: string, args: Record<string, unknown> | undefined, action: string): Promise<T> {
  const { data, error } = await supabase.rpc(fonction, args as any);
  if (error) echec(error, action);
  return data as T;
}

/** Projet Supabase visé (nom d'hôte de son adresse). */
function projetActuel(): string {
  try { return new URL((supabase as any).supabaseUrl || (supabase as any).restUrl || '').host; } catch { return ''; }
}

const SANS_COMPRESSION = /\.(pdf|jpe?g|png|gif|webp|heic|zip|gz|mp4|mov|docx|xlsx)$/i;
const JSON_OCTETS = (v: unknown) => strToU8(JSON.stringify(v));
const pad = (n: number) => String(n).padStart(4, '0');
/** Nom de fichier sûr dans le ZIP (les « / » des dossiers sont gardés). */
const cheminSur = (s: string) => s.split('/').map(p => p.replace(/[\u0000-\u001f\\:*?"<>|]/g, '_')).join('/');

// ════════════════════════════════════════════════════════════════════════════
//  SAUVEGARDE
// ════════════════════════════════════════════════════════════════════════════

/** Échappement SQL d'un bloc JSON (balise dollar absente du contenu). */
function blocJson(v: unknown): string {
  const texte = JSON.stringify(v);
  let balise = 'sauvegarde';
  while (texte.includes(`$${balise}$`)) balise += 'x';
  return `$${balise}$${texte}$${balise}$::jsonb`;
}

/** Une instruction SQL du script NOUVEAU_PROJET.sql (étape et objet pour le rapport). */
export interface InstructionStructure { etape: string; objet: string; sql: string }

/** Instructions SQL qui recréent les comptes (même identifiant, même mot de passe) et leurs rôles. */
function instructionsComptes(comptes: any[], identites: any[], kvComptes: any[]): InstructionStructure[] {
  const preparer = comptes.map(u => ({
    ...u,
    confirmation_token: u.confirmation_token ?? '',
    recovery_token: u.recovery_token ?? '',
    email_change_token_new: u.email_change_token_new ?? '',
    email_change: u.email_change ?? '',
  }));
  const inserer = (table: string, donnees: unknown, filtre: string) => `do $$
declare
  donnees jsonb := ${blocJson(donnees)};
  cols text;
begin
  if jsonb_array_length(donnees) = 0 then return; end if;
  select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) into cols
    from information_schema.columns c
   where c.table_schema = '${table.split('.')[0]}' and c.table_name = '${table.split('.')[1]}'
     and c.is_generated = 'NEVER' and coalesce(c.identity_generation, '') <> 'ALWAYS'
     and exists (select 1 from jsonb_object_keys(donnees->0) k where k = c.column_name);
  execute format('insert into ${table} (%s) select %s from jsonb_populate_recordset(null::${table}, $1) x ${filtre} on conflict do nothing', cols, cols)
    using donnees;
end $$`;
  return [
    { etape: 'Comptes', objet: `${comptes.length} comptes`, sql: inserer('auth.users', preparer, `where not exists (select 1 from auth.users u where u.id = x.id or lower(u.email) = lower(x.email))`) },
    { etape: 'Comptes', objet: `${identites.length} identités`, sql: inserer('auth.identities', identites, `where exists (select 1 from auth.users u where u.id = x.user_id)`) },
    {
      etape: 'Comptes', objet: 'rôles, magasins et accès',
      sql: `insert into public.kv_store_10865fd7 as kv (key, value)
select r->>'key', r->'value' from jsonb_array_elements(${blocJson(kvComptes)}) r
on conflict (key) do update set value = excluded.value where kv.value is distinct from excluded.value`,
    },
  ];
}

/**
 * Script SQL autonome qui recrée les comptes (même identifiant, même mot de
 * passe) et leurs rôles (user_meta). Inclus aussi dans NOUVEAU_PROJET.sql.
 */
function scriptComptes(comptes: any[], identites: any[], kvComptes: any[]): string {
  return `-- ============================================================================
--  ${TENANT.nom} — RECRÉER LES COMPTES UTILISATEURS SUR UN NOUVEAU PROJET
--  (généré avec la sauvegarde du ${new Date().toLocaleString('fr-FR')})
--
--  Inutile si vous avez exécuté NOUVEAU_PROJET.sql : il contient déjà ces
--  comptes. À utiliser seulement sur un projet installé autrement.
--
--  Supabase (NOUVEAU projet) → SQL Editor → New query → coller TOUT ce
--  fichier → RUN. Recrée chaque compte avec le MÊME identifiant et le MÊME
--  mot de passe, ainsi que ses rôles et magasins.
--  Un compte dont l'identifiant ou l'adresse existe déjà n'est pas modifié.
--
--  CONFIDENTIEL : contient les mots de passe chiffrés. Ne le partagez pas.
-- ============================================================================
${instructionsComptes(comptes, identites, kvComptes).map(i => `\n-- ${i.objet}\n${i.sql};\n`).join('')}
select 'Comptes présents' as element, count(*)::text as nombre from auth.users
union all
select 'Rôles enregistrés', count(*)::text from public.kv_store_10865fd7 where key like 'user_meta:%';
`;
}

const litteral = (t: string) => `'${String(t ?? '').replace(/'/g, "''")}'`;

/**
 * Script UNIQUE pour un NOUVEAU projet Supabase : toute la structure (tables,
 * fonctions, règles d'accès, droits, déclencheurs, temps réel, espaces de
 * fichiers) puis les comptes. Chaque instruction est exécutée à part : une
 * erreur n'arrête pas les autres, elles sont retentées (ordre), puis listées.
 * Relançable : ce qui existe déjà est laissé tel quel.
 */
export function scriptNouveauProjet(structure: InstructionStructure[], comptes: InstructionStructure[], infos: { date: string; projet: string; tables: number; comptes: number }): string {
  const toutes = [...structure, ...comptes];
  let balise = 'np';
  while (toutes.some(i => i.sql.includes(`$${balise}$`))) balise += 'x';
  const valeurs = toutes.map((i, n) => `(${n + 1}, ${litteral(i.etape)}, ${litteral(i.objet)}, $${balise}$${i.sql}$${balise}$)`).join(',\n');
  return `-- ============================================================================
--  OPTICLAIRE + LECLAIRE (${TENANT.nomComplet || TENANT.nom}) — NOUVEAU PROJET SUPABASE
--  Structure complète + comptes, d'après la sauvegarde du ${new Date(infos.date).toLocaleString('fr-FR')}
--  (projet d'origine : ${infos.projet || 'inconnu'}).
--
--  1. Créez un nouveau projet sur supabase.com.
--  2. Dans ce projet : SQL Editor → New query → collez TOUT ce fichier → RUN.
--     Résultat attendu, première ligne : « NOUVEAU PROJET PRÊT ».
--  3. Déployez la fonction serveur et l'application reliées au nouveau projet
--     (voir LISEZ-MOI.txt).
--  4. Connectez-vous avec votre compte administrateur habituel, puis
--     Espace Administrateur → Sauvegarde des données → Importer une sauvegarde.
--
--  Recrée à l'identique : les ${infos.tables} tables, les fonctions, les règles d'accès,
--  les droits, les déclencheurs, le temps réel, les espaces de fichiers, et les
--  ${infos.comptes} comptes (mêmes adresses, mêmes mots de passe, mêmes rôles).
--  Ne contient aucune vente ni aucun client : les données reviennent à l'étape 4.
--  Relançable sans risque : ce qui existe déjà est laissé tel quel.
--
--  CONFIDENTIEL : contient les mots de passe chiffrés. Ne le partagez pas.
-- ============================================================================

set check_function_bodies = off;
create temp table if not exists nouveau_projet (n integer primary key, etape text not null, objet text, instruction text not null, etat text, erreur text);
truncate nouveau_projet;

insert into nouveau_projet (n, etape, objet, instruction) values
${valeurs};

do $execution$
declare
  r record;
  passe integer;
begin
  for passe in 1..3 loop
    for r in select n, etape, instruction from pg_temp.nouveau_projet where etat is null or etat = 'erreur' order by n loop
      begin
        execute r.instruction;
        update pg_temp.nouveau_projet set etat = 'fait', erreur = null where n = r.n;
      exception
        when duplicate_table or duplicate_object or duplicate_schema or duplicate_function or invalid_table_definition then
          update pg_temp.nouveau_projet set etat = 'déjà présent', erreur = null where n = r.n;
        when others then
          -- Extension proposée par l'ancien projet mais pas par celui-ci (version
          -- différente de Supabase) : signalée, sans bloquer le reste.
          update pg_temp.nouveau_projet set etat = case when r.etape = 'Extensions' then 'non disponible' else 'erreur' end, erreur = sqlerrm where n = r.n;
      end;
    end loop;
    exit when not exists (select 1 from pg_temp.nouveau_projet where etat = 'erreur');
  end loop;
end $execution$;

select ordre, etape, objet, detail from (
  select 0 as ordre, 'RÉSULTAT' as etape, '' as objet,
         case when count(*) filter (where etat = 'erreur') = 0
              then format('NOUVEAU PROJET PRÊT : %s éléments créés, %s déjà présents. Étape suivante : déployer l''application, se connecter, puis « Importer une sauvegarde ».',
                          count(*) filter (where etat = 'fait'), count(*) filter (where etat = 'déjà présent'))
              else format('%s ERREUR(S) sur %s éléments : voir les lignes « ERREUR » ci-dessous. Tout le reste est en place ; ce script peut être relancé.',
                          count(*) filter (where etat = 'erreur'), count(*))
         end as detail
    from pg_temp.nouveau_projet
  union all
  select 1000 + min(n), etape, '', format('%s faits, %s déjà présents, %s erreurs',
         count(*) filter (where etat = 'fait'), count(*) filter (where etat = 'déjà présent'), count(*) filter (where etat = 'erreur'))
    from pg_temp.nouveau_projet group by etape
  union all
  select 100000 + n, etape, objet, 'ERREUR : ' || erreur from pg_temp.nouveau_projet where etat = 'erreur'
  union all
  select 200000 + n, etape, objet, 'Remarque : extension non disponible sur ce projet (' || erreur || ')' from pg_temp.nouveau_projet where etat = 'non disponible'
) resultat
order by ordre;
`;
}

function notice(m: ManifesteSauvegarde): string {
  return `OPTICLAIRE + LECLAIRE (${TENANT.nomComplet || TENANT.nom}) — SAUVEGARDE COMPLÈTE DU ${new Date(m.date).toLocaleString('fr-FR')}
${'='.repeat(70)}

Contenu
  • ${m.totaux.tables} tables, ${m.totaux.lignes.toLocaleString('fr-FR')} lignes (dossier « tables ») ;${m.parties ? `
      – OPTICLAIRE : ${m.parties.opticlaire.tables} tables, ${m.parties.opticlaire.lignes.toLocaleString('fr-FR')} lignes, ${m.parties.opticlaire.fichiers} fichiers (ordonnances…) ;
      – LECLAIRE : ${m.parties.leclaire.tables} tables, ${m.parties.leclaire.lignes.toLocaleString('fr-FR')} lignes, ${m.parties.leclaire.fichiers} justificatifs ;` : ''}
  • ${m.totaux.fichiers} fichiers stockés : ordonnances, justificatifs… (dossier « stockage ») ;${m.ancienneBaseLeclaire?.fichier ? `
  • copie d'archive de l'ancienne base LECLAIRE (${m.ancienneBaseLeclaire.lignes} éléments, dossier
    « leclaire_ancienne_base ») : LECLAIRE → Reprise des données → fichier de secours ;` : ''}
  • ${m.comptes.nombre} comptes utilisateurs${m.comptes.motsDePasse ? ' avec leurs mots de passe chiffrés' : ''} (dossier « comptes ») ;${m.structure?.fichier ? `
  • NOUVEAU_PROJET.sql : la structure complète du projet (${m.structure.tables} tables, ${m.structure.fonctions} fonctions,
    ${m.structure.regles} règles d'accès, droits, déclencheurs, temps réel, espaces de fichiers)
    et les comptes, pour recréer le projet à l'identique sur un nouveau Supabase ;` : ''}
  • manifest.json : liste détaillée (nombre de lignes de chaque table).
${m.remarques.length ? `\nRemarques\n${m.remarques.map(r => `  • ${r}`).join('\n')}\n` : ''}
CONFIDENTIEL : ce fichier contient toutes les données de l'application
(ventes, clients, salaires, mots de passe chiffrés). Gardez-le en lieu sûr.

RESTAURER SUR UN NOUVEAU PROJET SUPABASE (tout retrouver comme le jour de la sauvegarde)
${m.structure?.fichier ? `  1. Créez un nouveau projet sur supabase.com.
  2. Dans ce projet : SQL Editor → New query → collez TOUT le fichier
     NOUVEAU_PROJET.sql de cette sauvegarde → RUN. Il recrée toute la structure
     et vos comptes (mêmes mots de passe). Résultat : « NOUVEAU PROJET PRÊT ».` : `  1. Créez le projet et exécutez dans son SQL Editor les scripts d'installation
     du dossier « supabase » de l'application (INSTALLATION_NOUVEAU_PROJET.sql,
     puis les autres scripts), puis ${SCRIPT_SAUVEGARDE.split('/').pop()}.
  2. Exécutez dans le SQL Editor le fichier comptes/RESTAURER_COMPTES.sql de
     cette sauvegarde : vos comptes et mots de passe sont recréés.`}
  3. Reliez l'application au nouveau projet :
     • Vercel → Settings → Environment Variables : VITE_SUPABASE_PROJECT_ID
       (identifiant du projet) et VITE_SUPABASE_ANON_KEY (clé « anon public »,
       Project Settings → API), puis redéployez ;
     • déployez la fonction serveur (supabase/functions/server) sur le nouveau
       projet, avec ses secrets (clé SMS, OWNER_EMAIL… : ils ne sont pas dans
       la base, notez-les à part).
  4. Connectez-vous avec votre compte administrateur habituel, puis
     Espace Administrateur → « Sauvegarde des données » → « Importer une
     sauvegarde » → choisissez ce fichier → tapez RESTAURER.
  5. À la fin, rechargez l'application (sur chaque appareil) : ventes, clients,
     stock, caisse LECLAIRE, fichiers, réglages… tout est revenu.

  Si Supabase refuse de recréer les comptes, créez votre compte administrateur
  avec l'écran d'installation, importez la sauvegarde, puis recréez les autres
  comptes dans « Gestion des utilisateurs ».
`;
}

/**
 * Construit la sauvegarde complète. Renvoie le fichier ZIP et son manifeste.
 */
export async function creerSauvegarde(onProgres: SurProgres = () => {}): Promise<{ blob: Blob; nomFichier: string; manifeste: ManifesteSauvegarde }> {
  const date = new Date();
  const morceauxZip: Uint8Array[] = [];
  let finZip: () => void = () => {};
  let erreurZip: unknown = null;
  const termine = new Promise<void>(resolve => { finZip = resolve; });
  const zip = new Zip((err, data, final) => {
    if (err) { erreurZip = err; finZip(); return; }
    morceauxZip.push(data);
    if (final) finZip();
  });
  const ajouter = (chemin: string, contenu: Uint8Array, compresser = true) => {
    const f = compresser ? new ZipDeflate(chemin, { level: 6 }) : new ZipPassThrough(chemin);
    zip.add(f);
    f.push(contenu, true);
  };

  // 1. Tables
  onProgres({ etape: 'Inventaire des tables', fait: 0, total: 1 });
  const inventaire = await rpc<TableInventaire[]>('sauvegarde_inventaire', undefined, 'Inventaire des tables');
  const totalLignes = inventaire.reduce((t, x) => t + (Number(x.lignes) || 0), 0);
  const remarques: string[] = [];
  const tables: ManifesteSauvegarde['tables'] = [];
  let luesTotal = 0;
  let kvComptes: any[] = [];
  for (const table of inventaire) {
    const morceaux: string[] = [];
    let tampon: any[] = [];
    let lues = 0;
    const vider = () => {
      if (!tampon.length) return;
      const chemin = `tables/${cheminSur(table.nom)}/${pad(morceaux.length + 1)}.json`;
      ajouter(chemin, JSON_OCTETS(tampon));
      morceaux.push(chemin);
      tampon = [];
    };
    for (let decalage = 0; ; decalage += LIGNES_PAR_PAGE) {
      const page = await rpc<any[]>('sauvegarde_lire', { p_table: table.nom, p_decalage: decalage, p_limite: LIGNES_PAR_PAGE }, `Lecture de la table ${table.nom}`);
      const lignes = Array.isArray(page) ? page : [];
      if (table.nom === 'kv_store_10865fd7') {
        kvComptes.push(...lignes.filter(l => /^user_meta:|^app_data:initialized$/.test(String(l?.key || ''))));
      }
      tampon.push(...lignes);
      lues += lignes.length;
      luesTotal += lignes.length;
      if (tampon.length >= LIGNES_PAR_MORCEAU) vider();
      onProgres({ etape: 'Tables', fait: luesTotal, total: Math.max(totalLignes, luesTotal), detail: table.nom });
      if (lignes.length < LIGNES_PAR_PAGE) break;
    }
    vider();
    if (lues !== Number(table.lignes)) remarques.push(`Table ${table.nom} : ${lues} lignes sauvegardées (${table.lignes} au début : l'application était utilisée pendant la sauvegarde).`);
    tables.push({ ...table, lignesSauvegardees: lues, morceaux });
  }

  // 2. Fichiers stockés
  onProgres({ etape: 'Fichiers', fait: 0, total: 1 });
  const stockage = await rpc<{ compartiments: any[]; fichiers: any[]; erreur?: string }>('sauvegarde_stockage', undefined, 'Liste des fichiers');
  const fichiers: FichierSauvegarde[] = [];
  let octetsFichiers = 0;
  if (stockage?.erreur) remarques.push(`Fichiers stockés non listés : ${stockage.erreur}`);
  const listeFichiers = Array.isArray(stockage?.fichiers) ? stockage.fichiers : [];
  for (let i = 0; i < listeFichiers.length; i++) {
    const f = listeFichiers[i];
    const chemin = `stockage/${cheminSur(f.compartiment)}/${cheminSur(f.nom)}`;
    const entree: FichierSauvegarde = { compartiment: f.compartiment, nom: f.nom, taille: Number(f.taille) || 0, type: f.type || '', chemin, sauvegarde: false };
    onProgres({ etape: 'Fichiers', fait: i, total: listeFichiers.length, detail: f.nom });
    try {
      const { data, error } = await supabase.storage.from(f.compartiment).download(f.nom);
      if (error || !data) throw error || new Error('fichier vide');
      const octets = new Uint8Array(await data.arrayBuffer());
      ajouter(chemin, octets, !SANS_COMPRESSION.test(f.nom));
      entree.sauvegarde = true;
      entree.taille = octets.length;
      entree.type = entree.type || data.type || '';
      octetsFichiers += octets.length;
    } catch (e: any) {
      entree.erreur = String(e?.message || e);
      remarques.push(`Fichier non sauvegardé : ${f.compartiment}/${f.nom} (${entree.erreur}).`);
    }
    fichiers.push(entree);
  }

  // 3. Comptes utilisateurs
  onProgres({ etape: 'Comptes utilisateurs', fait: 0, total: 1 });
  const comptes = await rpc<{ comptes?: any[]; identites?: any[]; erreur?: string }>('sauvegarde_comptes', undefined, 'Comptes utilisateurs');
  const listeComptes = Array.isArray(comptes?.comptes) ? comptes.comptes : [];
  const listeIdentites = Array.isArray(comptes?.identites) ? comptes.identites : [];
  if (comptes?.erreur) remarques.push(`Comptes (mots de passe) non lisibles : ${comptes.erreur}. La liste des utilisateurs et leurs rôles sont sauvegardés ; les comptes devront être recréés.`);
  ajouter('comptes/comptes.json', JSON_OCTETS({ comptes: listeComptes, identites: listeIdentites }));
  ajouter('comptes/RESTAURER_COMPTES.sql', strToU8(scriptComptes(listeComptes, listeIdentites, kvComptes)));
  // Liste lisible (nom, adresse, rôles) : utile même sans les mots de passe.
  try {
    const rep = await serverFetch('/admin/users');
    const corps = await rep.json();
    if (corps?.success && Array.isArray(corps.data)) ajouter('comptes/utilisateurs.json', JSON_OCTETS(corps.data));
  } catch { /* fonction serveur injoignable : la table des rôles est déjà sauvegardée */ }

  // 3 bis. Structure complète → NOUVEAU_PROJET.sql (nouveau projet Supabase
  //        recréé à l'identique en un seul script, comptes compris).
  onProgres({ etape: 'Structure du projet', fait: 0, total: 1 });
  let structure: ManifesteSauvegarde['structure'];
  try {
    const { data, error } = await supabase.rpc('sauvegarde_structure');
    if (error) throw new Error(/function|fonction|schema cache|does not exist|not find/i.test(error.message || '')
      ? `fonction absente : exécutez à nouveau ${SCRIPT_SAUVEGARDE} (version à jour) dans Supabase`
      : error.message);
    const instructions: InstructionStructure[] = Array.isArray((data as any)?.instructions) ? (data as any).instructions : [];
    if (!instructions.length) throw new Error('structure vide');
    for (const r of Array.isArray((data as any)?.remarques) ? (data as any).remarques : []) remarques.push(String(r));
    const fichier = 'NOUVEAU_PROJET.sql';
    ajouter(fichier, strToU8(scriptNouveauProjet(instructions, instructionsComptes(listeComptes, listeIdentites, kvComptes),
      { date: date.toISOString(), projet: projetActuel(), tables: inventaire.length, comptes: listeComptes.length })));
    const compter = (etape: string) => instructions.filter(x => x.etape === etape).length;
    structure = { fichier, instructions: instructions.length, tables: compter('Tables'), fonctions: compter('Fonctions'), regles: instructions.filter(x => x.etape === "Règles d'accès" && /^create policy/i.test(x.sql)).length };
  } catch (e: any) {
    structure = { instructions: 0, tables: 0, fonctions: 0, regles: 0, erreur: String(e?.message || e) };
    remarques.push(`Structure du projet non jointe (${structure.erreur}). Les données sont bien sauvegardées ; pour un nouveau projet, utilisez alors les scripts du dossier « supabase ».`);
  }

  // 4. Ancienne base LECLAIRE (projet séparé, lecture seule) : copie d'archive.
  //    Format { key, value } : l'outil « Reprise des données » de LECLAIRE sait
  //    la relire (fichier de secours) si un jour il fallait reprendre ce contenu.
  onProgres({ etape: 'Ancienne base LECLAIRE', fait: 0, total: 1 });
  let ancienneBaseLeclaire: ManifesteSauvegarde['ancienneBaseLeclaire'];
  {
    const projet = (() => { try { return new URL(ANCIENNE_BASE_URL).host; } catch { return ANCIENNE_BASE_URL; } })();
    try {
      const lignes: Array<{ key: string; value: unknown }> = [];
      for (let decalage = 0; decalage < 1_000_000; decalage += 200) {
        // 30 s au plus par page : un projet en pause ne bloque pas la sauvegarde.
        const arret = new AbortController();
        const minuterie = setTimeout(() => arret.abort(), 30_000);
        const rep = await fetch(`${ANCIENNE_BASE_URL}/rest/v1/${ANCIENNE_TABLE}?select=key,value&order=key.asc&offset=${decalage}&limit=200`, {
          headers: { apikey: ANCIENNE_BASE_CLE, Authorization: `Bearer ${ANCIENNE_BASE_CLE}`, Accept: 'application/json' },
          signal: arret.signal,
        }).catch((e: any) => { throw new Error(e?.name === 'AbortError' ? 'pas de réponse en 30 secondes' : 'projet injoignable'); })
          .finally(() => clearTimeout(minuterie));
        if (!rep.ok) throw new Error(`lecture refusée (${rep.status})`);
        const page = await rep.json();
        if (!Array.isArray(page)) throw new Error('réponse inattendue');
        lignes.push(...page);
        if (page.length < 200) break;
      }
      const fichier = `leclaire_ancienne_base/${ANCIENNE_TABLE}.json`;
      ajouter(fichier, JSON_OCTETS(lignes));
      ancienneBaseLeclaire = { projet, table: ANCIENNE_TABLE, lignes: lignes.length, fichier };
    } catch (e: any) {
      ancienneBaseLeclaire = { projet, table: ANCIENNE_TABLE, lignes: 0, erreur: String(e?.message || e) };
      remarques.push(`Ancienne base LECLAIRE (archive) non jointe : ${ancienneBaseLeclaire.erreur}. Les données LECLAIRE d'OPTICLAIRE sont, elles, bien sauvegardées.`);
    }
  }

  // Répartition OPTICLAIRE / LECLAIRE (affichage et vérification).
  const partie = (estLeclaire: boolean): PartieSauvegarde => {
    const t = tables.filter(x => estTableLeclaire(x.nom) === estLeclaire);
    return {
      tables: t.length,
      lignes: t.reduce((n, x) => n + x.lignesSauvegardees, 0),
      fichiers: fichiers.filter(f => f.sauvegarde && estEspaceLeclaire(f.compartiment) === estLeclaire).length,
      nomsTables: t.map(x => x.nom),
    };
  };

  // 5. Manifeste et notice
  const manifeste: ManifesteSauvegarde = {
    format: FORMAT_SAUVEGARDE,
    version: VERSION_SAUVEGARDE,
    date: date.toISOString(),
    application: `OPTICLAIRE + LECLAIRE (${TENANT.nomComplet || TENANT.nom})`,
    projet: projetActuel(),
    tables,
    stockage: { compartiments: Array.isArray(stockage?.compartiments) ? stockage.compartiments : [], fichiers, ...(stockage?.erreur ? { erreur: stockage.erreur } : {}) },
    comptes: { nombre: listeComptes.length, identites: listeIdentites.length, motsDePasse: listeComptes.some(u => !!u?.encrypted_password), ...(comptes?.erreur ? { erreur: comptes.erreur } : {}) },
    totaux: { tables: tables.length, lignes: luesTotal, fichiers: fichiers.filter(f => f.sauvegarde).length, octetsFichiers },
    parties: { opticlaire: partie(false), leclaire: partie(true) },
    structure,
    ancienneBaseLeclaire,
    remarques,
  };
  ajouter('LISEZ-MOI.txt', strToU8(notice(manifeste)));
  ajouter('manifest.json', strToU8(JSON.stringify(manifeste, null, 1)));
  zip.end();
  await termine;
  if (erreurZip) throw new Error(`Création du fichier de sauvegarde : ${String((erreurZip as any)?.message || erreurZip)}`);

  const horodatage = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}_${String(date.getHours()).padStart(2, '0')}h${String(date.getMinutes()).padStart(2, '0')}`;
  // Un seul fichier pour les deux applications (même projet Supabase).
  const nomFichier = `OPTICLAIRE-LECLAIRE_sauvegarde_complete_${horodatage}.zip`;
  onProgres({ etape: 'Terminé', fait: 1, total: 1 });
  return { blob: new Blob(morceauxZip as BlobPart[], { type: 'application/zip' }), nomFichier, manifeste };
}

/** Propose le fichier au téléchargement. */
export function telechargerFichier(blob: Blob, nomFichier: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nomFichier;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Note la sauvegarde (date, auteur, volume) : visible par tous les administrateurs. */
export function noterSauvegarde(manifeste: ManifesteSauvegarde, auteur: string): void {
  try {
    localStorage.setItem(CLE_DERNIERE_SAUVEGARDE, JSON.stringify({
      date: manifeste.date, par: auteur, lignes: manifeste.totaux.lignes, tables: manifeste.totaux.tables, fichiers: manifeste.totaux.fichiers,
    }));
  } catch { /* stockage local indisponible */ }
}

export function lireDerniereSauvegarde(): { date: string; par?: string; lignes?: number; tables?: number; fichiers?: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(CLE_DERNIERE_SAUVEGARDE) || 'null');
    return v && typeof v === 'object' && v.date ? v : null;
  } catch { return null; }
}

// ════════════════════════════════════════════════════════════════════════════
//  RESTAURATION
// ════════════════════════════════════════════════════════════════════════════

export interface AnalyseSauvegarde {
  manifeste: ManifesteSauvegarde;
  octets: Uint8Array;
  /** Tables de la sauvegarde absentes du projet : la restauration est impossible tant qu'elles manquent. */
  tablesAbsentes: string[];
  /** Colonnes de la sauvegarde absentes du projet (ignorées à la restauration). */
  colonnesAbsentes: string[];
  projetCible: string;
}

function lireEntree(octets: Uint8Array, chemin: string): Uint8Array | null {
  const r = unzipSync(octets, { filter: f => f.name === chemin });
  return r[chemin] || null;
}

/** Lit le fichier de sauvegarde et le compare au projet actuel (avant toute écriture). */
export async function analyserSauvegarde(fichier: Blob): Promise<AnalyseSauvegarde> {
  const octets = new Uint8Array(await fichier.arrayBuffer());
  let manifeste: ManifesteSauvegarde;
  try {
    const brut = lireEntree(octets, 'manifest.json');
    if (!brut) throw new Error('manifeste absent');
    manifeste = JSON.parse(strFromU8(brut));
  } catch {
    throw new Error("Ce fichier n'est pas une sauvegarde de l'application (choisissez le fichier .zip téléchargé avec « Télécharger la sauvegarde »).");
  }
  if (manifeste?.format !== FORMAT_SAUVEGARDE) throw new Error("Ce fichier n'est pas une sauvegarde de l'application.");
  if (Number(manifeste.version) > VERSION_SAUVEGARDE) throw new Error("Cette sauvegarde vient d'une version plus récente de l'application : mettez d'abord l'application à jour.");
  const cible = await rpc<TableInventaire[]>('sauvegarde_inventaire', undefined, 'Inventaire du projet');
  const parNom = new Map(cible.map(t => [t.nom, t]));
  const tablesAbsentes = manifeste.tables.filter(t => !parNom.has(t.nom)).map(t => t.nom);
  const colonnesAbsentes: string[] = [];
  for (const t of manifeste.tables) {
    const c = parNom.get(t.nom);
    if (!c) continue;
    const presentes = new Set(c.colonnes.map(x => x.nom));
    for (const col of t.colonnes) if (!col.genere && !presentes.has(col.nom)) colonnesAbsentes.push(`${t.nom}.${col.nom}`);
  }
  return { manifeste, octets, tablesAbsentes, colonnesAbsentes, projetCible: projetActuel() };
}

/** Tables triées : une table passe après celles dont elle dépend (clés étrangères). */
export function ordreDeRestauration(tables: TableInventaire[]): TableInventaire[] {
  const noms = new Set(tables.map(t => t.nom));
  const reste = [...tables];
  const ordre: TableInventaire[] = [];
  const places = new Set<string>();
  while (reste.length) {
    const i = reste.findIndex(t => (t.dependances || []).every(d => !noms.has(d) || places.has(d) || d === t.nom));
    const t = reste.splice(i >= 0 ? i : 0, 1)[0];   // dépendance circulaire : on avance quand même
    ordre.push(t);
    places.add(t.nom);
  }
  return ordre;
}

/** Lots d'au plus ~900 Ko (une ligne plus grosse part seule). */
function enLots(lignes: any[]): any[][] {
  const lots: any[][] = [];
  let lot: any[] = [];
  let taille = 0;
  for (const l of lignes) {
    const t = JSON.stringify(l).length;
    if (lot.length && taille + t > OCTETS_PAR_ENVOI) { lots.push(lot); lot = []; taille = 0; }
    lot.push(l);
    taille += t;
  }
  if (lot.length) lots.push(lot);
  return lots;
}

export interface RapportRestauration {
  tables: Array<{ nom: string; sauvegardees: number; ecrites: number; apres: number; erreur?: string }>;
  fichiers: { restaures: number; echecs: string[] };
  comptes: { crees: number; erreur?: string };
  compteurs: number;
  problemes: string[];
}

/**
 * Restaure la sauvegarde analysée sur le projet actuel. Les lignes de même
 * identifiant sont remplacées par celles de la sauvegarde ; les autres lignes
 * du projet ne sont pas touchées.
 */
export async function restaurerSauvegarde(analyse: AnalyseSauvegarde, onProgres: SurProgres = () => {}): Promise<RapportRestauration> {
  if (analyse.tablesAbsentes.length) {
    throw new Error(`Tables absentes de ce projet : ${analyse.tablesAbsentes.join(', ')}. Exécutez d'abord ${analyse.manifeste.structure?.fichier ? 'le fichier NOUVEAU_PROJET.sql de la sauvegarde' : 'tous les scripts d\'installation'} dans Supabase (SQL Editor), puis recommencez.`);
  }
  const { manifeste, octets } = analyse;
  const rapport: RapportRestauration = { tables: [], fichiers: { restaures: 0, echecs: [] }, comptes: { crees: 0 }, compteurs: 0, problemes: [] };
  const total = manifeste.tables.reduce((t, x) => t + (x.lignesSauvegardees || 0), 0);
  let fait = 0;

  // 0. Comptes d'abord (ceux qui n'existent pas encore) : des tables peuvent
  //    s'y rattacher (clés étrangères vers les comptes).
  onProgres({ etape: 'Comptes utilisateurs', fait: 0, total: 1 });
  try {
    const brut = lireEntree(octets, 'comptes/comptes.json');
    const c = brut ? JSON.parse(strFromU8(brut)) : { comptes: [], identites: [] };
    if (Array.isArray(c.comptes) && c.comptes.length) {
      const r = await rpc<{ comptes?: number; erreur?: string }>('restauration_comptes', { p_comptes: c.comptes, p_identites: c.identites || [] }, 'Comptes utilisateurs');
      rapport.comptes.crees = Number(r?.comptes) || 0;
      if (r?.erreur) rapport.comptes.erreur = r.erreur;
    }
  } catch (e: any) {
    rapport.comptes.erreur = String(e?.message || e);
  }

  // 1. Tables, dans l'ordre des dépendances. Une table refusée pour une
  //    dépendance manquante est retentée après les autres.
  let aFaire = ordreDeRestauration(manifeste.tables) as ManifesteSauvegarde['tables'];
  const ecrites = new Map<string, number>();
  const erreurs = new Map<string, string>();
  for (let passe = 0; passe < 4 && aFaire.length; passe++) {
    const differees: ManifesteSauvegarde['tables'] = [];
    for (const table of aFaire) {
      let n = ecrites.get(table.nom) || 0;
      try {
        for (const morceau of table.morceaux) {
          const brut = lireEntree(octets, morceau);
          if (!brut) throw new Error(`morceau absent du fichier : ${morceau}`);
          const lignes = JSON.parse(strFromU8(brut));
          for (const lot of enLots(lignes)) {
            const r = await rpc<number>('restauration_ecrire', { p_table: table.nom, p_lignes: lot }, `Restauration de la table ${table.nom}`);
            n += Number(r) || 0;
            fait += lot.length;
            onProgres({ etape: 'Tables', fait: Math.min(fait, total), total, detail: table.nom });
          }
        }
        ecrites.set(table.nom, n);
        erreurs.delete(table.nom);
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (/foreign key|clé étrangère|violates foreign key/i.test(msg) && passe < 3) differees.push(table);
        else erreurs.set(table.nom, msg);
        ecrites.set(table.nom, n);
      }
    }
    aFaire = differees;
  }

  // 2. Fichiers stockés
  const aDeposer = manifeste.stockage.fichiers.filter(f => f.sauvegarde);
  if (manifeste.stockage.compartiments.length) {
    try { await rpc<number>('restauration_compartiments', { p_compartiments: manifeste.stockage.compartiments }, 'Compartiments de fichiers'); }
    catch (e: any) { rapport.problemes.push(String(e?.message || e)); }
  }
  for (let i = 0; i < aDeposer.length; i++) {
    const f = aDeposer[i];
    onProgres({ etape: 'Fichiers', fait: i, total: aDeposer.length, detail: f.nom });
    try {
      const brut = lireEntree(octets, f.chemin);
      if (!brut) throw new Error('absent du fichier de sauvegarde');
      const { error } = await supabase.storage.from(f.compartiment).upload(f.nom, new Blob([brut as BlobPart], { type: f.type || 'application/octet-stream' }), { upsert: true, contentType: f.type || undefined });
      if (error) throw error;
      rapport.fichiers.restaures++;
    } catch (e: any) {
      rapport.fichiers.echecs.push(`${f.compartiment}/${f.nom} : ${String(e?.message || e)}`);
    }
  }

  // 4. Compteurs automatiques
  try { rapport.compteurs = await rpc<number>('restauration_compteurs', undefined, 'Compteurs'); }
  catch (e: any) { rapport.problemes.push(String(e?.message || e)); }

  // 5. Vérification : chaque table contient au moins les lignes sauvegardées
  onProgres({ etape: 'Vérification', fait: 0, total: 1 });
  const apres = new Map((await rpc<TableInventaire[]>('sauvegarde_inventaire', undefined, 'Vérification')).map(t => [t.nom, Number(t.lignes) || 0]));
  for (const t of manifeste.tables) {
    const ligne = { nom: t.nom, sauvegardees: t.lignesSauvegardees, ecrites: ecrites.get(t.nom) || 0, apres: apres.get(t.nom) ?? 0, ...(erreurs.has(t.nom) ? { erreur: erreurs.get(t.nom) } : {}) };
    rapport.tables.push(ligne);
    if (ligne.erreur) rapport.problemes.push(`Table ${t.nom} : ${ligne.erreur}`);
    else if (ligne.apres < ligne.sauvegardees) rapport.problemes.push(`Table ${t.nom} : ${ligne.apres} lignes après restauration pour ${ligne.sauvegardees} sauvegardées.`);
  }
  if (rapport.fichiers.echecs.length) rapport.problemes.push(`${rapport.fichiers.echecs.length} fichier(s) non restauré(s).`);
  onProgres({ etape: 'Terminé', fait: 1, total: 1 });
  return rapport;
}
