import { DatabaseBackup, Lock } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { SauvegardeDonnees } from '../components/SauvegardeDonnees';

const ADMIN_ROLES = ['super_admin', 'admin', 'administrateur'];

/**
 * Espace Administrateur → « Sauvegarde des données » : sauvegarde complète
 * d'OPTICLAIRE et de LECLAIRE, et restauration (administrateurs seulement).
 */
export function SauvegardePage() {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  return (
    <div className="p-6 min-h-screen bg-gray-50">
      <div className="mb-6 pb-3 flex items-center gap-2" style={{ borderBottom: '1px solid #e5e7eb' }}>
        <DatabaseBackup size={22} className="text-teal-700" />
        <h1 className="text-xl font-semibold text-gray-800">Sauvegarde des données</h1>
      </div>
      {!isAdmin ? (
        <p className="flex items-center gap-2 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg p-4" data-testid="sauvegarde-reservee">
          <Lock size={16} /> La sauvegarde et la restauration sont réservées aux administrateurs.
        </p>
      ) : (
        <div className="max-w-3xl flex flex-col gap-4">
          <div className="p-4 bg-white rounded-lg border border-gray-200" data-testid="section-sauvegarde">
            <p className="text-sm text-gray-600 mb-3">
              Un seul fichier contient <b>toutes</b> les données de l’application, et permet de tout restituer,
              même sur un nouveau projet Supabase. Téléchargez-en un chaque jour.
            </p>
            <SauvegardeDonnees />
          </div>
          <div className="p-4 bg-white rounded-lg border border-gray-200 text-sm text-gray-700">
            <div className="font-semibold text-gray-800 mb-2">Ce que contient la sauvegarde</div>
            <ul className="list-disc pl-5 flex flex-col gap-1">
              <li><b>OPTICLAIRE</b> : ventes et devis, règlements, clients, stock et bons, inventaires, assurances, atelier, catalogues, mouvements de caisse et de comptabilité, points hebdomadaires, charges et salaires, réglages, historique ; ordonnances stockées.</li>
              <li><b>LECLAIRE</b> : entrées et dépenses de la caisse, personnes, magasins, catégories, réglages, journal ; justificatifs (photos, PDF).</li>
              <li><b>Ancienne base LECLAIRE</b> (projet séparé) : copie d’archive de son contenu, au cas où.</li>
              <li><b>Comptes utilisateurs</b> : adresses, mots de passe chiffrés, rôles et accès.</li>
              <li><b>Structure complète du projet</b> (fichier <code>NOUVEAU_PROJET.sql</code>) : tables, fonctions, règles d’accès, droits, temps réel, espaces de fichiers.</li>
              <li>Toute table ajoutée plus tard dans l’application est sauvegardée aussi, automatiquement.</li>
            </ul>
          </div>
          <div className="p-4 bg-white rounded-lg border border-gray-200 text-sm text-gray-700" data-testid="sauvegarde-nouveau-projet">
            <div className="font-semibold text-gray-800 mb-2">Tout retrouver sur un nouveau projet Supabase</div>
            <ol className="list-decimal pl-5 flex flex-col gap-1">
              <li>Créez le projet sur supabase.com.</li>
              <li>SQL Editor : collez le fichier <code>NOUVEAU_PROJET.sql</code> de la sauvegarde → RUN → « NOUVEAU PROJET PRÊT » (structure et comptes recréés).</li>
              <li>Vercel : variables <code>VITE_SUPABASE_PROJECT_ID</code> et <code>VITE_SUPABASE_ANON_KEY</code> du nouveau projet, puis redéployez ; déployez la fonction serveur.</li>
              <li>Connectez-vous avec votre compte habituel → ici → « Importer une sauvegarde » → RESTAURER.</li>
            </ol>
            <p className="text-xs text-gray-500 mt-2">Le détail est dans le fichier LISEZ-MOI.txt de chaque sauvegarde.</p>
          </div>
        </div>
      )}
    </div>
  );
}
