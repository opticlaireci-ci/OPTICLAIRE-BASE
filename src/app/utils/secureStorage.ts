import { logger } from './logger';
import { clesCacheSecours } from './cacheSecours';

/**
 * PURGE DES DONNÉES MÉTIER DU NAVIGATEUR À LA DÉCONNEXION (audit — ÉLEVÉ 3).
 *
 * Les caches locaux (`leclaire_*`) contiennent des données personnelles et de
 * SANTÉ (clients, ventes, prescriptions optiques). Laissées en clair dans
 * localStorage après la déconnexion, elles restent lisibles par la personne
 * suivante sur un poste partagé, par une extension de navigateur ou en cas de
 * vol de l'appareil. On les efface donc à chaque fin de session.
 *
 * On balaie tout le préfixe `leclaire_` : c'est le seul moyen sûr de ne rien
 * oublier (nouveaux caches ajoutés au fil du temps). Ces données sont la copie
 * locale d'une source de vérité distante (Supabase) : elles sont ré-hydratées à
 * la prochaine connexion, aucune perte définitive.
 */
/**
 * Jamais purgé à la déconnexion : les écritures pas encore envoyées au serveur
 * (une vente saisie hors ligne serait perdue si la session expire), les
 * compteurs de numérotation (n° de reçu), la liste des magasins, l'identité
 * de l'enseigne et le mode festif.
 */
function aConserver(cle: string): boolean {
  return cle === 'leclaire_pending_cloud_writes_v2' || cle.startsWith('leclaire_counter_')
    // Liste des magasins et identité de l'enseigne : aucune donnée personnelle.
    // Effacées, l'application repartait sur les 9 magasins de départ.
    || cle === 'leclaire_magasins' || cle === 'leclaire_tenant_config'
    // Mode festif, logos festifs et textes de la page de connexion : réglages
    // d'affichage, montrés dès la page de connexion (avant même le réseau).
    || cle === 'leclaire_mode_festif' || cle === 'leclaire_modes_custom' || cle === 'leclaire_login_settings';
}

export function purgeBusinessCaches(): void {
  try {
    const aSupprimer: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const cle = localStorage.key(i);
      if (cle && cle.startsWith('leclaire_') && !aConserver(cle)) aSupprimer.push(cle);
    }
    // Copies conservées hors localStorage (localStorage plein) : purgées aussi.
    for (const cle of clesCacheSecours()) if (cle.startsWith('leclaire_') && !aConserver(cle)) aSupprimer.push(cle);
    aSupprimer.forEach((cle) => localStorage.removeItem(cle));
    logger.log(`🧹 ${aSupprimer.length} cache(s) métier purgé(s) à la déconnexion`);
  } catch (err) {
    logger.error('❌ Purge des caches métier impossible:', err);
  }
}
