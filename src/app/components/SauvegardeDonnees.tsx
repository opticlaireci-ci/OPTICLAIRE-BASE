import { useEffect, useRef, useState } from 'react';
import { Download, Upload, X, Loader2, ShieldCheck, AlertTriangle, CheckCircle2, DatabaseBackup } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  creerSauvegarde, telechargerFichier, noterSauvegarde, lireDerniereSauvegarde, analyserSauvegarde, restaurerSauvegarde,
  CLE_DERNIERE_SAUVEGARDE,
  type Progression, type ManifesteSauvegarde, type AnalyseSauvegarde, type RapportRestauration,
} from '../services/sauvegardeService';
import { purgeBusinessCaches } from '../utils/secureStorage';

const MOT_RESTAURATION = 'RESTAURER';
const fmt = (n: number) => (Number(n) || 0).toLocaleString('fr-FR');
/** « 1 fichier », « 2 fichiers » (0 et 1 au singulier, comme en français). */
const nb = (n: number, mot: string) => `${fmt(n)} ${mot}${(Number(n) || 0) > 1 ? 's' : ''}`;
const fmtDate = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime()) ? `${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : '—';
};
const taille = (octets: number) => octets >= 1024 * 1024 ? `${(octets / 1024 / 1024).toFixed(1)} Mo` : `${Math.max(1, Math.round(octets / 1024))} Ko`;

/** Détail par application : OPTICLAIRE, LECLAIRE, ancienne base LECLAIRE (archive). */
function DetailParties({ m }: { m: ManifesteSauvegarde }) {
  const a = m.ancienneBaseLeclaire;
  return (
    <>
      {m.parties && (
        <>
          <li data-testid="sauvegarde-partie-opticlaire"><b>OPTICLAIRE</b> : {nb(m.parties.opticlaire.tables, 'table')}, {nb(m.parties.opticlaire.lignes, 'ligne')}, {nb(m.parties.opticlaire.fichiers, 'fichier')}</li>
          <li data-testid="sauvegarde-partie-leclaire"><b>LECLAIRE</b> : {nb(m.parties.leclaire.tables, 'table')}, {nb(m.parties.leclaire.lignes, 'ligne')}, {nb(m.parties.leclaire.fichiers, 'justificatif')}</li>
        </>
      )}
      {m.structure && (
        <li data-testid="sauvegarde-structure">
          <b>Structure du projet</b> (nouveau Supabase) : {m.structure.fichier
            ? `${nb(m.structure.tables, 'table')}, ${nb(m.structure.fonctions, 'fonction')}, ${nb(m.structure.regles, 'règle')} d’accès, droits, temps réel — NOUVEAU_PROJET.sql`
            : <span className="text-amber-800">non jointe ({m.structure.erreur})</span>}
        </li>
      )}
      {a && (
        <li data-testid="sauvegarde-ancienne-base">
          <b>Ancienne base LECLAIRE</b> (archive) : {a.fichier ? `${fmt(a.lignes)} éléments copiés` : <span className="text-amber-800">non jointe ({a.erreur})</span>}
        </li>
      )}
    </>
  );
}

function Barre({ p }: { p: Progression | null }) {
  if (!p) return null;
  const pct = p.total > 0 ? Math.min(100, Math.round((p.fait / p.total) * 100)) : 0;
  return (
    <div data-testid="sauvegarde-progression">
      <div className="flex justify-between text-xs text-gray-600 mb-1">
        <span>{p.etape}{p.detail ? ` — ${p.detail}` : ''}</span>
        <span>{p.total > 1 ? `${fmt(p.fait)} / ${fmt(p.total)}` : ''}</span>
      </div>
      <div className="h-2 rounded bg-gray-200 overflow-hidden"><div className="h-2 bg-teal-600 transition-all" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function Fenetre({ titre, icone, fermer, peutFermer = true, children, pied }: { titre: string; icone: React.ReactNode; fermer: () => void; peutFermer?: boolean; children: React.ReactNode; pied?: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}>
      <div className="bg-white rounded-lg shadow-2xl w-full max-w-lg flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200 bg-teal-50">
          <span className="font-semibold text-teal-800 flex items-center gap-2">{icone} {titre}</span>
          {peutFermer && <button onClick={fermer} className="text-gray-500 hover:text-gray-700" aria-label="Fermer"><X size={18} /></button>}
        </div>
        <div className="p-5 flex flex-col gap-4 overflow-y-auto text-sm text-gray-700">{children}</div>
        {pied && <div className="flex justify-end gap-2 px-5 py-4 border-t border-gray-200 flex-wrap">{pied}</div>}
      </div>
    </div>
  );
}

/**
 * Sauvegarde complète des données (téléchargement d'un fichier) et
 * restauration sur un nouveau projet Supabase. Administrateurs seulement.
 */
export function SauvegardeDonnees() {
  const { user } = useAuth();
  const auteur = [user?.prenom, (user as any)?.nom].filter(Boolean).join(' ') || user?.name || user?.email || 'Administrateur';
  const [derniere, setDerniere] = useState(() => lireDerniereSauvegarde());
  useEffect(() => {
    const maj = () => setDerniere(lireDerniereSauvegarde());
    const surStockage = (e: StorageEvent) => { if (!e.key || e.key === CLE_DERNIERE_SAUVEGARDE) maj(); };
    window.addEventListener('storage', surStockage);
    window.addEventListener('supabase-realtime-update', maj);
    return () => { window.removeEventListener('storage', surStockage); window.removeEventListener('supabase-realtime-update', maj); };
  }, []);

  // ── Sauvegarde ─────────────────────────────────────────────────────────────
  const [sauvOuverte, setSauvOuverte] = useState(false);
  const [sauvEnCours, setSauvEnCours] = useState(false);
  const [sauvProgres, setSauvProgres] = useState<Progression | null>(null);
  const [sauvResultat, setSauvResultat] = useState<{ blob: Blob; nomFichier: string; manifeste: ManifesteSauvegarde } | null>(null);
  const [sauvErreur, setSauvErreur] = useState('');

  const lancerSauvegarde = async () => {
    setSauvOuverte(true); setSauvEnCours(true); setSauvResultat(null); setSauvErreur(''); setSauvProgres(null);
    try {
      const r = await creerSauvegarde(setSauvProgres);
      setSauvResultat(r);
      telechargerFichier(r.blob, r.nomFichier);
      noterSauvegarde(r.manifeste, auteur);
      setDerniere(lireDerniereSauvegarde());
    } catch (e: any) {
      setSauvErreur(String(e?.message || e));
    } finally {
      setSauvEnCours(false);
    }
  };

  // ── Restauration ───────────────────────────────────────────────────────────
  const [restOuverte, setRestOuverte] = useState(false);
  const [analyse, setAnalyse] = useState<AnalyseSauvegarde | null>(null);
  const [analyseEnCours, setAnalyseEnCours] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [restEnCours, setRestEnCours] = useState(false);
  const [restProgres, setRestProgres] = useState<Progression | null>(null);
  const [rapport, setRapport] = useState<RapportRestauration | null>(null);
  const [restErreur, setRestErreur] = useState('');
  const champFichier = useRef<HTMLInputElement>(null);

  const ouvrirRestauration = () => {
    setRestOuverte(true); setAnalyse(null); setConfirmation(''); setRapport(null); setRestErreur(''); setRestProgres(null);
  };
  const choisirFichier = async (fichier?: File | null) => {
    if (!fichier) return;
    setAnalyseEnCours(true); setRestErreur(''); setAnalyse(null);
    try { setAnalyse(await analyserSauvegarde(fichier)); }
    catch (e: any) { setRestErreur(String(e?.message || e)); }
    finally { setAnalyseEnCours(false); if (champFichier.current) champFichier.current.value = ''; }
  };
  const lancerRestauration = async () => {
    if (!analyse || confirmation.trim().toUpperCase() !== MOT_RESTAURATION) return;
    setRestEnCours(true); setRestErreur('');
    try { setRapport(await restaurerSauvegarde(analyse, setRestProgres)); }
    catch (e: any) { setRestErreur(String(e?.message || e)); }
    finally { setRestEnCours(false); }
  };
  const recharger = () => {
    // Les copies locales de cet appareil datent d'avant la restauration.
    try { purgeBusinessCaches(); } catch { /* rien à purger */ }
    window.location.reload();
  };

  const ageJours = derniere ? (Date.now() - new Date(derniere.date).getTime()) / 86_400_000 : Infinity;
  const enRetard = ageJours >= 1;

  return (
    <>
      {/* Boutons (en-tête de l'Espace Administrateur) */}
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={lancerSauvegarde} disabled={sauvEnCours} data-testid="sauvegarde-telecharger"
          className="flex items-center gap-2 px-4 py-2 bg-teal-700 text-white rounded-lg font-medium hover:bg-teal-800 transition-colors disabled:opacity-60">
          {sauvEnCours ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
          Télécharger la sauvegarde
        </button>
        <button onClick={ouvrirRestauration} data-testid="sauvegarde-importer"
          className="flex items-center gap-2 px-4 py-2 bg-slate-600 text-white rounded-lg font-medium hover:bg-slate-700 transition-colors">
          <Upload size={18} />
          Importer une sauvegarde
        </button>
      </div>

      {/* Rappel : une sauvegarde par jour */}
      <div data-testid="sauvegarde-derniere"
        className={`mt-3 text-xs rounded-lg px-3 py-2 border flex items-center gap-2 ${enRetard ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-teal-50 border-teal-200 text-teal-900'}`}>
        {enRetard ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
        {derniere
          ? <span>Dernière sauvegarde : <b>{fmtDate(derniere.date)}</b>{derniere.par ? ` par ${derniere.par}` : ''}{derniere.lignes != null ? ` (${fmt(derniere.lignes)} lignes, ${fmt(derniere.fichiers || 0)} fichiers)` : ''}.{enRetard ? ' Pensez à télécharger la sauvegarde du jour.' : ''}</span>
          : <span>Aucune sauvegarde téléchargée pour l’instant : téléchargez-en une, puis une chaque jour.</span>}
      </div>

      {sauvOuverte && (
        <Fenetre titre="Sauvegarde complète des données" icone={<DatabaseBackup size={18} />} fermer={() => setSauvOuverte(false)} peutFermer={!sauvEnCours}
          pied={!sauvEnCours && (
            <>
              {sauvResultat && (
                <button onClick={() => telechargerFichier(sauvResultat.blob, sauvResultat.nomFichier)} data-testid="sauvegarde-enregistrer"
                  className="px-4 py-2 rounded text-sm text-white font-semibold bg-teal-700 hover:bg-teal-800 flex items-center gap-2"><Download size={14} /> Enregistrer le fichier</button>
              )}
              <button onClick={() => setSauvOuverte(false)} className="px-4 py-2 rounded text-sm border border-gray-300 text-gray-700">Fermer</button>
            </>
          )}>
          {sauvEnCours && (
            <>
              <p>Lecture de toutes les données : tables, fichiers stockés et comptes. Gardez cette page ouverte.</p>
              <Barre p={sauvProgres} />
            </>
          )}
          {sauvErreur && <p className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="sauvegarde-erreur">❌ {sauvErreur}</p>}
          {sauvResultat && (
            <div data-testid="sauvegarde-resultat" className="flex flex-col gap-2">
              <p className="flex items-center gap-2 text-teal-800 font-semibold"><CheckCircle2 size={16} /> Sauvegarde terminée : {sauvResultat.nomFichier}</p>
              <ul className="list-disc pl-5">
                <li>{fmt(sauvResultat.manifeste.totaux.tables)} tables, {fmt(sauvResultat.manifeste.totaux.lignes)} lignes</li>
                <li>{fmt(sauvResultat.manifeste.totaux.fichiers)} fichiers stockés (ordonnances, justificatifs…)</li>
                <DetailParties m={sauvResultat.manifeste} />
                <li>{fmt(sauvResultat.manifeste.comptes.nombre)} comptes utilisateurs{sauvResultat.manifeste.comptes.motsDePasse ? ' (mots de passe chiffrés compris)' : ''}</li>
                <li>Fichier : {taille(sauvResultat.blob.size)}</li>
              </ul>
              {sauvResultat.manifeste.remarques.length > 0 && (
                <div className="text-amber-900 bg-amber-50 border border-amber-300 rounded px-3 py-2">
                  <b>Remarques</b>
                  <ul className="list-disc pl-5">{sauvResultat.manifeste.remarques.map((r, i) => <li key={i}>{r}</li>)}</ul>
                </div>
              )}
              <p className="text-xs text-gray-600">Le téléchargement démarre automatiquement ; sinon, « Enregistrer le fichier ». <b>Confidentiel</b> : ce fichier contient toutes les données (ventes, clients, salaires, mots de passe chiffrés). Gardez-le en lieu sûr, par exemple sur une clé USB et dans un espace en ligne privé.</p>
            </div>
          )}
        </Fenetre>
      )}

      {restOuverte && (
        <Fenetre titre="Importer une sauvegarde" icone={<Upload size={18} />} fermer={() => setRestOuverte(false)} peutFermer={!restEnCours}
          pied={!restEnCours && (rapport
            ? <button onClick={recharger} data-testid="sauvegarde-recharger" className="px-4 py-2 rounded text-sm text-white font-semibold bg-teal-700 hover:bg-teal-800">Recharger l’application</button>
            : (
              <>
                <button onClick={() => setRestOuverte(false)} className="px-4 py-2 rounded text-sm border border-gray-300 text-gray-700">Annuler</button>
                {analyse && !analyse.tablesAbsentes.length && (
                  <button onClick={lancerRestauration} disabled={confirmation.trim().toUpperCase() !== MOT_RESTAURATION} data-testid="sauvegarde-restaurer"
                    className="px-4 py-2 rounded text-sm text-white font-semibold bg-red-600 hover:bg-red-700 disabled:opacity-50">Restaurer maintenant</button>
                )}
              </>
            ))}>
          {!analyse && !rapport && (
            <>
              <p>Pour retrouver l’application dans l’état d’une sauvegarde, par exemple sur un <b>nouveau projet Supabase</b>.</p>
              <ol className="list-decimal pl-5 text-xs text-gray-600 flex flex-col gap-1">
                <li>Nouveau projet Supabase → SQL Editor : collez le fichier <code>NOUVEAU_PROJET.sql</code> de la sauvegarde → RUN (toute la structure et vos comptes).</li>
                <li>Application et fonction serveur reliées au nouveau projet, puis connexion avec votre compte administrateur habituel.</li>
                <li>Ici : choisissez le fichier .zip de la sauvegarde.</li>
              </ol>
              <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 border-dashed border-teal-300 text-teal-800 cursor-pointer hover:bg-teal-50">
                {analyseEnCours ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                {analyseEnCours ? 'Lecture du fichier…' : 'Choisir le fichier de sauvegarde (.zip)'}
                <input ref={champFichier} type="file" accept=".zip,application/zip" className="hidden" data-testid="sauvegarde-fichier"
                  onChange={e => choisirFichier(e.target.files?.[0])} disabled={analyseEnCours} />
              </label>
            </>
          )}
          {analyse && !rapport && (
            <div data-testid="sauvegarde-analyse" className="flex flex-col gap-3">
              <div className="bg-gray-50 border border-gray-200 rounded px-3 py-2">
                <div>Sauvegarde du <b>{fmtDate(analyse.manifeste.date)}</b> — {analyse.manifeste.application}{analyse.manifeste.projet ? ` (projet ${analyse.manifeste.projet})` : ''}</div>
                <div>{fmt(analyse.manifeste.totaux.tables)} tables, {fmt(analyse.manifeste.totaux.lignes)} lignes, {fmt(analyse.manifeste.totaux.fichiers)} fichiers, {fmt(analyse.manifeste.comptes.nombre)} comptes</div>
                <ul className="list-disc pl-5 text-xs text-gray-700"><DetailParties m={analyse.manifeste} /></ul>
                {analyse.projetCible && <div className="text-xs text-gray-500">Restauration vers le projet {analyse.projetCible}</div>}
              </div>
              {analyse.tablesAbsentes.length > 0 ? (
                <p className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="sauvegarde-tables-absentes">
                  Tables absentes de ce projet : <b>{analyse.tablesAbsentes.join(', ')}</b>. Exécutez d’abord {analyse.manifeste.structure?.fichier ? <>le fichier <b>NOUVEAU_PROJET.sql</b> contenu dans la sauvegarde</> : 'tous les scripts d’installation'} dans Supabase (SQL Editor), puis recommencez. Rien n’a été modifié.
                </p>
              ) : (
                <>
                  <p className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-3 py-2">
                    ⚠️ Les données de la sauvegarde <b>remplacent</b> celles du projet qui portent le même identifiant (ventes, clients, réglages…), pour tous les utilisateurs. Les autres données du projet sont conservées.
                  </p>
                  {analyse.colonnesAbsentes.length > 0 && (
                    <p className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-3 py-2">Colonnes absentes de ce projet (ignorées) : {analyse.colonnesAbsentes.join(', ')}.</p>
                  )}
                  {!restEnCours && (
                    <div>
                      <label className="text-xs text-gray-600 mb-1 block">Tapez <b>{MOT_RESTAURATION}</b> pour confirmer</label>
                      <input className="border border-gray-300 rounded px-3 py-2 text-sm w-full outline-none focus:border-red-400" value={confirmation}
                        onChange={e => setConfirmation(e.target.value)} placeholder={MOT_RESTAURATION} data-testid="sauvegarde-confirmation" />
                    </div>
                  )}
                  {restEnCours && (<><p>Restauration en cours : gardez cette page ouverte.</p><Barre p={restProgres} /></>)}
                </>
              )}
            </div>
          )}
          {restErreur && <p className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="sauvegarde-erreur">❌ {restErreur}</p>}
          {rapport && (
            <div data-testid="sauvegarde-rapport" className="flex flex-col gap-2">
              <p className={`flex items-center gap-2 font-semibold ${rapport.problemes.length ? 'text-amber-800' : 'text-teal-800'}`}>
                {rapport.problemes.length ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
                {rapport.problemes.length ? 'Restauration terminée, avec des points à vérifier' : 'Restauration terminée : les données sont revenues à l’état de la sauvegarde'}
              </p>
              <ul className="list-disc pl-5">
                <li>{fmt(rapport.tables.length)} tables, {fmt(rapport.tables.reduce((t, x) => t + x.sauvegardees, 0))} lignes restaurées</li>
                <li>{fmt(rapport.fichiers.restaures)} fichiers stockés</li>
                <li>{rapport.comptes.erreur ? `Comptes : ${rapport.comptes.erreur} — exécutez comptes/RESTAURER_COMPTES.sql dans Supabase (SQL Editor).` : `${fmt(rapport.comptes.crees)} compte(s) recréé(s) (les comptes déjà présents sont gardés)`}</li>
              </ul>
              {rapport.problemes.length > 0 && (
                <div className="text-amber-900 bg-amber-50 border border-amber-300 rounded px-3 py-2">
                  <ul className="list-disc pl-5">{rapport.problemes.map((p, i) => <li key={i}>{p}</li>)}</ul>
                </div>
              )}
              <p className="text-xs text-gray-600">Rechargez l’application sur chaque appareil pour afficher les données restaurées.</p>
            </div>
          )}
        </Fenetre>
      )}
    </>
  );
}
