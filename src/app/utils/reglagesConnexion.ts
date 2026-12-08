/**
 * Réglages d'affichage de la PAGE DE CONNEXION, lus SANS session (avant toute
 * connexion) : mode festif, logos festifs et textes de la page.
 *
 * Ils sont enregistrés dans la table `app_data`, que la page de connexion n'a
 * pas le droit de lire. Sources, dans l'ordre :
 *  1. fonction SQL publique `mode_festif_public()` (ces réglages seulement) ;
 *  2. route publique `/mode-festif` de la fonction serveur (même contenu) ;
 *  3. ancien emplacement (KV store `app_data:<clé>`), pour les vieux projets.
 * fetch BRUT avec la clé anon EXPLICITE : supabase-js n'attache pas un éventuel
 * jeton de session périmé (401). Échec silencieux : l'appelant garde son cache.
 */
import { publicAnonKey } from '../../../utils/supabase/info';
import { kvRestUrl, modeFestifRpcUrl, SERVER_BASE } from './supabaseClient';

export const CLE_MODE_FESTIF = 'leclaire_mode_festif';
export const CLE_MODES_CUSTOM = 'leclaire_modes_custom';
export const CLE_REGLAGES_CONNEXION = 'leclaire_login_settings';

export interface ReglagesConnexion {
  mode: any[] | null;
  custom: any[] | null;
  login: any[] | null;
}

/** Liste depuis une valeur `app_data` : tableau, `{ value: [...] }` ou texte JSON. */
export function enListe<T = any>(v: unknown): T[] | null {
  let x: any = v;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return null; } }
  if (Array.isArray(x)) return x as T[];
  if (x && typeof x === 'object' && Array.isArray(x.value)) return x.value as T[];
  return null;
}

const ENTETES = () => ({ apikey: publicAnonKey, Authorization: `Bearer ${publicAnonKey}` });

async function lireKvAncien(cle: string): Promise<any[] | null> {
  try {
    const res = await fetch(kvRestUrl(cle), { headers: ENTETES() });
    if (!res.ok) return null;
    const rows = await res.json();
    return enListe(Array.isArray(rows) ? rows[0]?.value : null);
  } catch {
    return null;
  }
}

async function lireSources(): Promise<ReglagesConnexion | null> {
  try {
    const res = await fetch(modeFestifRpcUrl, { method: 'POST', headers: { ...ENTETES(), 'Content-Type': 'application/json' }, body: '{}' });
    if (res.ok) {
      const d = await res.json();
      if (d && typeof d === 'object' && !Array.isArray(d)) return { mode: enListe(d.mode), custom: enListe(d.custom), login: enListe(d.login) };
    }
  } catch { /* fonction SQL pas encore installée ou réseau : source suivante */ }
  try {
    const res = await fetch(`${SERVER_BASE}/mode-festif`, { headers: ENTETES() });
    if (res.ok) {
      const j = await res.json();
      if (j?.success && j.data) return { mode: enListe(j.data.mode), custom: enListe(j.data.custom), login: enListe(j.data.login) };
    }
  } catch { /* fonction serveur pas encore redéployée : source suivante */ }
  const [mode, custom, login] = await Promise.all([lireKvAncien(CLE_MODE_FESTIF), lireKvAncien(CLE_MODES_CUSTOM), lireKvAncien(CLE_REGLAGES_CONNEXION)]);
  return mode || custom || login ? { mode, custom, login } : null;
}

// Mode festif et textes sont relus en même temps par deux composants : une
// seule lecture réseau pour les deux (résultat partagé pendant 5 s).
let enCours: { quand: number; promesse: Promise<ReglagesConnexion | null> } | null = null;

export function lireReglagesConnexion(): Promise<ReglagesConnexion | null> {
  const maintenant = Date.now();
  if (enCours && maintenant - enCours.quand < 5000) return enCours.promesse;
  enCours = { quand: maintenant, promesse: lireSources() };
  return enCours.promesse;
}
