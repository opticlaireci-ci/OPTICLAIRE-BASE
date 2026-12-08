import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Send } from 'lucide-react';
import {
  creditSmsEpuise, lireSoldeOrange, loadRapportSms, renvoyerSmsEnAttente, smsEnAttenteDeCredit,
  SMS_RAPPORT_EVENT, type SoldeOrange,
} from '../services/smsService';

const fmt = (n: number) => (Number(n) || 0).toLocaleString('fr-FR');
const dateCourte = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('fr-FR');
};

/**
 * Configuration SMS : solde réel du forfait Orange, alerte « crédit épuisé »
 * et renvoi des SMS restés en attente une fois le forfait racheté.
 */
export function CreditOrangeSms() {
  const [solde, setSolde] = useState<SoldeOrange | null>(null);
  const [soldeErreur, setSoldeErreur] = useState('');
  const [soldeEnCours, setSoldeEnCours] = useState(false);
  const [attente, setAttente] = useState(() => smsEnAttenteDeCredit());
  const [epuise, setEpuise] = useState(() => creditSmsEpuise());
  const [renvoi, setRenvoi] = useState<{ fait: number; total: number } | null>(null);
  const [resultat, setResultat] = useState<{ envoyes: number; restants: number; erreur?: string } | null>(null);

  const actualiserAttente = useCallback(() => {
    const rapports = loadRapportSms();
    setAttente(smsEnAttenteDeCredit(rapports));
    setEpuise(creditSmsEpuise(rapports));
  }, []);

  const actualiserSolde = useCallback(async () => {
    setSoldeEnCours(true);
    const r = await lireSoldeOrange();
    setSolde(r.solde || null);
    setSoldeErreur(r.erreur || '');
    setSoldeEnCours(false);
  }, []);

  useEffect(() => {
    void actualiserSolde();
    window.addEventListener(SMS_RAPPORT_EVENT, actualiserAttente);
    window.addEventListener('storage', actualiserAttente);
    return () => {
      window.removeEventListener(SMS_RAPPORT_EVENT, actualiserAttente);
      window.removeEventListener('storage', actualiserAttente);
    };
  }, [actualiserAttente, actualiserSolde]);

  async function renvoyer() {
    setResultat(null);
    setRenvoi({ fait: 0, total: attente.length });
    const r = await renvoyerSmsEnAttente((fait, total) => setRenvoi({ fait, total }));
    setRenvoi(null);
    setResultat(r);
    actualiserAttente();
    void actualiserSolde();
  }

  const parNature = attente.reduce<Record<string, number>>((acc, r) => { acc[r.nature] = (acc[r.nature] || 0) + 1; return acc; }, {});
  const soldeVide = !!solde && solde.unites <= 0;
  const alerte = epuise || soldeVide;
  const contratActif = (solde?.contrats || []).find(c => c?.actif);

  return (
    <div className="mb-6 flex flex-col gap-3" data-testid="credit-orange">
      {alerte && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900" data-testid="credit-orange-epuise">
          <div className="flex items-center gap-2 font-semibold text-red-800 mb-1">
            <AlertTriangle size={18} /> Crédit SMS Orange épuisé : plus aucun SMS ne part
          </div>
          <p>
            Orange refuse les envois (« You consumed all available units ») : le forfait SMS de l’entreprise est terminé.
            Ce n’est pas une panne de l’application. Les SMS concernés ne sont pas perdus : ils sont gardés <b>en attente</b>.
          </p>
          <ol className="list-decimal pl-5 mt-2 flex flex-col gap-0.5">
            <li>Connectez-vous sur <b>developer.orange.com</b> avec le compte Orange de l’entreprise.</li>
            <li>Ouvrez votre application SMS (Côte d’Ivoire) et achetez un nouveau forfait (« Buy a bundle »).</li>
            <li>Revenez ici et cliquez sur « Renvoyer les SMS en attente ».</li>
          </ol>
        </div>
      )}

      <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm flex flex-wrap items-center gap-x-6 gap-y-2">
        <div data-testid="credit-orange-solde">
          <span className="text-gray-600">Solde réel chez Orange : </span>
          {soldeEnCours ? <span className="text-gray-500">lecture…</span>
            : solde ? (
              <b className={soldeVide ? 'text-red-700' : solde.unites < 100 ? 'text-amber-700' : 'text-green-700'}>
                {fmt(solde.unites)} SMS{contratActif?.expire ? ` (valable jusqu’au ${dateCourte(contratActif.expire)})` : ''}
              </b>
            ) : <span className="text-gray-500">{soldeErreur || 'indisponible'}</span>}
        </div>
        <button onClick={() => void actualiserSolde()} disabled={soldeEnCours}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <RefreshCw size={14} className={soldeEnCours ? 'animate-spin' : ''} /> Actualiser
        </button>
      </div>

      {(attente.length > 0 || resultat) && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-testid="sms-en-attente">
          {attente.length > 0 && (
            <>
              <div className="font-semibold mb-1">{fmt(attente.length)} SMS en attente de crédit</div>
              <div className="text-xs mb-3">
                {Object.entries(parNature).map(([n, c]) => `${c} ${n.toLowerCase()}`).join(' · ')}
                {' '}— les 30 derniers jours ; les vœux d’anniversaire d’un jour passé ne sont pas renvoyés.
              </div>
              <button onClick={() => void renvoyer()} disabled={!!renvoi} data-testid="sms-renvoyer"
                className="inline-flex items-center gap-2 px-4 py-2 rounded bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-60">
                {renvoi ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                {renvoi ? `Envoi ${renvoi.fait + 1 > renvoi.total ? renvoi.total : renvoi.fait + 1} / ${renvoi.total}…` : `Renvoyer les SMS en attente (${fmt(attente.length)})`}
              </button>
            </>
          )}
          {resultat && (
            <p className={`mt-2 flex items-start gap-2 ${resultat.erreur ? 'text-red-800' : 'text-green-800'}`} data-testid="sms-renvoi-resultat">
              {resultat.erreur ? <AlertTriangle size={16} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0" />}
              <span>
                {fmt(resultat.envoyes)} SMS renvoyé(s).
                {resultat.erreur ? ` Arrêt : ${resultat.erreur} (${fmt(resultat.restants)} toujours en attente).` : resultat.restants ? ` ${fmt(resultat.restants)} toujours en attente.` : ' Plus aucun SMS en attente.'}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
