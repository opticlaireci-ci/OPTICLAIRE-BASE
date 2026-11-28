# OPTICLAIRE — Sauvegarde complète et restauration (2026-11-28)

Deux boutons dans **Espace Administrateur → « Sauvegarde des données »**
(administrateurs seulement) :

- **Télécharger la sauvegarde** : un fichier `.zip` qui contient TOUTES les
  données de l'application ;
- **Importer une sauvegarde** : remet ces données dans un projet Supabase, par
  exemple un nouveau projet, pour retrouver l'application telle qu'au jour de
  la sauvegarde.

## Une seule fois : installer le script

Supabase → SQL Editor → coller tout
`supabase/SAUVEGARDE_RESTAURATION_2026-11-28.sql` → RUN.

Le résultat doit indiquer « Fonctions de sauvegarde et restauration :
installées ». Ce script ne modifie aucune donnée. Sans lui, le bouton indique
quel script exécuter.

## Ce que contient la sauvegarde

- **Toutes les tables** du projet, découvertes par la base elle-même (une
  table ajoutée plus tard est sauvegardée aussi) :
  - ventes et devis, règlements, clients ;
  - bons, mouvements de stock, inventaires ;
  - assurances, atelier, catalogues ;
  - réglages partagés (magasins, mouvements de caisse, points…) ;
  - charges et salaires, caisse LECLAIRE, journal, compteurs de factures…
- **Tous les fichiers stockés** : ordonnances, justificatifs LECLAIRE.
- **Les comptes utilisateurs**, avec leurs mots de passe chiffrés et leurs
  rôles, ainsi que le script `comptes/RESTAURER_COMPTES.sql` qui les recrée à
  l'identique.
- `manifest.json` (nombre de lignes de chaque table) et `LISEZ-MOI.txt` (marche
  à suivre).

À la fin, la fenêtre affiche le nombre de tables, de lignes, de fichiers et de
comptes. Une remarque apparaît si quelque chose n'a pas pu être lu (par exemple
un fichier introuvable) : rien n'est ignoré en silence.

**Confidentiel** : ce fichier contient toutes les données, salaires et mots de
passe chiffrés compris. Gardez-le en lieu sûr, par exemple sur une clé USB et
dans un espace en ligne privé.

### Chaque jour

Le cadre « Sauvegarde des données » affiche la date et l'auteur de la dernière
sauvegarde, visibles par tous les administrateurs. Il passe en orange après
24 h. Le navigateur ne peut pas enregistrer un fichier sans un clic : un clic
par jour suffit.

## Restaurer sur un nouveau projet Supabase

1. **Créer le projet.** Dans son SQL Editor, exécutez les scripts du dossier
   `supabase` : `INSTALLATION_NOUVEAU_PROJET.sql`, puis les autres scripts
   utilisés (LECLAIRE, ordonnances, charges et salaires…), puis
   `SAUVEGARDE_RESTAURATION_2026-11-28.sql`.
2. **Déployer.**
   - La fonction serveur (`supabase/functions/server`), avec ses secrets (clé
     SMS, OWNER_EMAIL…). Ils ne sont pas dans la base : notez-les à part.
   - L'application, reliée au nouveau projet (`utils/supabase/info.tsx` :
     identifiant et clé du projet).
3. **Recréer les comptes.** Exécutez dans le SQL Editor le fichier
   `comptes/RESTAURER_COMPTES.sql` contenu dans la sauvegarde. Chaque compte
   est recréé avec le même identifiant, le même mot de passe et les mêmes
   rôles.
4. **Importer.** Connectez-vous avec votre compte administrateur habituel :
   Espace Administrateur → **Importer une sauvegarde** → choisissez le fichier.
   L'application vérifie le fichier et le projet avant d'écrire quoi que ce
   soit. Tapez **RESTAURER**, puis « Restaurer maintenant ».
5. **Recharger.** À la fin, cliquez sur « Recharger l'application ». Faites de
   même sur chaque appareil.

Autre possibilité pour l'étape 3 : créez le compte propriétaire avec l'écran
d'installation, puis importez. L'import recrée lui-même les autres comptes.

Si Supabase refuse de recréer les comptes, le rapport le dit. Recréez-les
alors dans « Gestion des utilisateurs ».

## Garanties

- **Restauration à l'identique.** Les valeurs de la sauvegarde sont écrites
  telles quelles :
  - dates de création et de modification d'origine, accents, données binaires ;
  - les compteurs automatiques reprennent après la dernière valeur.
- **Ordre des tables.** Une table passe après celles dont elle dépend.
- **Vérifications.** Avant d'écrire, l'application signale une table absente
  du projet, et rien n'est modifié. Après l'import, elle vérifie le nombre de
  lignes de chaque table.
- **Import relancé.** Rien n'est créé en double : les lignes sont remplacées à
  l'identique.
- **Rien n'est supprimé.** Les lignes de même identifiant prennent la version
  de la sauvegarde ; les autres données du projet sont conservées.
- **Projet sauvegardé.** La sauvegarde le lit seulement, sans rien y changer.

## Vérifié

- **Aller-retour complet sur deux bases réelles** : sauvegarde du projet
  actuel, puis restauration sur un projet vierge, en 31 vérifications.
  - Les 22 tables sont **identiques ligne à ligne**, y compris les cas
    particuliers : compteurs, colonne d'identité, colonne calculée, clé double,
    table sans clé, binaire, tableaux, liens entre tables, horodatage.
  - Les fichiers, les comptes (mêmes identifiants et mots de passe chiffrés)
    et les rôles sont identiques.
  - Les compteurs repartent de la bonne valeur.
  - Un import relancé ne crée aucun doublon.
  - Les refus sont clairs : conseillère, fichier invalide, table absente,
    script non installé.
- **Test navigateur des deux boutons** (16 vérifications) : téléchargement,
  fenêtre de fin, rappel, import sur un nouveau projet avec confirmation,
  rapport, comparaison des deux bases, aucune erreur de page.
