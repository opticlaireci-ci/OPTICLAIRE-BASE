/**
 * Administrateurs : session gardée tant que la page reste ouverte, fermée
 * quand la page est fermée.
 *
 * Les administrateurs ne sont plus déconnectés après des minutes sans
 * activité. En échange, fermer la page termine leur session : à la prochaine
 * ouverture, il faut se reconnecter. Recharger la page ou ouvrir un second
 * onglet de l'application ne déconnecte pas.
 *
 * Comment on reconnaît une page fermée :
 *  • une marque dans sessionStorage : elle survit au rechargement de l'onglet
 *    (et à sa restauration par le navigateur), mais disparaît quand l'onglet
 *    est fermé ;
 *  • un nouvel onglet sans marque demande aux autres onglets de l'application
 *    s'ils sont ouverts (BroadcastChannel). Si l'un répond, ce n'est pas une
 *    réouverture : la session continue.
 */

const MARQUE = 'opticlaire_onglet_connecte';
const CANAL = 'opticlaire-onglets';
// Navigateurs sans BroadcastChannel (très anciens) : battement de présence.
const VU = 'opticlaire_onglet_vu';

/** Cet onglet a ouvert ou repris la session (connexion, rechargement). */
export function marquerOngletConnecte(): void {
  try { sessionStorage.setItem(MARQUE, '1'); } catch { /* stockage indisponible */ }
}

export function oublierOngletConnecte(): void {
  try { sessionStorage.removeItem(MARQUE); } catch { /* stockage indisponible */ }
}

/** Onglet déjà connecté (rechargement) ? Stockage indisponible : on ne déconnecte pas. */
export function ongletDejaConnecte(): boolean {
  try { return sessionStorage.getItem(MARQUE) === '1'; } catch { return true; }
}

function battementRecent(): boolean {
  try {
    const t = Number(localStorage.getItem(VU));
    return Number.isFinite(t) && Date.now() - t < 45_000;
  } catch {
    return false;
  }
}

/** Un autre onglet de l'application est-il ouvert en ce moment ? */
export function autreOngletOuvert(attenteMs = 700): Promise<boolean> {
  return new Promise(resolve => {
    let canal: BroadcastChannel | null = null;
    try {
      canal = new BroadcastChannel(CANAL);
    } catch {
      resolve(battementRecent());
      return;
    }
    let fini = false;
    const finir = (v: boolean) => {
      if (fini) return;
      fini = true;
      clearTimeout(minuterie);
      try { canal?.close(); } catch { /* déjà fermé */ }
      resolve(v);
    };
    canal.onmessage = (e: MessageEvent) => { if (e.data?.type === 'present') finir(true); };
    const minuterie = setTimeout(() => finir(false), attenteMs);
    try { canal.postMessage({ type: 'qui' }); } catch { finir(battementRecent()); }
  });
}

/** Onglet connecté : répond « présent » aux nouveaux onglets. Renvoie l'arrêt. */
export function repondrePresence(): () => void {
  let canal: BroadcastChannel | null = null;
  try {
    canal = new BroadcastChannel(CANAL);
    canal.onmessage = (e: MessageEvent) => {
      if (e.data?.type === 'qui') { try { canal?.postMessage({ type: 'present' }); } catch { /* fermé */ } }
    };
  } catch { /* BroadcastChannel absent : battement seul */ }
  const battre = () => { try { localStorage.setItem(VU, String(Date.now())); } catch { /* quota */ } };
  battre();
  const id = setInterval(battre, 20_000);
  document.addEventListener('visibilitychange', battre);
  return () => {
    clearInterval(id);
    document.removeEventListener('visibilitychange', battre);
    try { canal?.close(); } catch { /* déjà fermé */ }
  };
}
