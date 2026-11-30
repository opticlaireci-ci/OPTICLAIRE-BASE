# OPTICLAIRE + LECLAIRE — Sauvegarde complète et nouveau projet (mis à jour le 2026-11-29)

## Où sont les boutons

Pour les administrateurs, trois accès :

- menu de gauche : **Espace Administrateur → « Sauvegarde des données »**
  (première entrée du dossier) ;
- page d'accueil : accès rapide **« Sauvegarde des données »** ;
- page « Accès Magasins », en haut.

On y trouve deux boutons :

- **Télécharger la sauvegarde** : un seul fichier `.zip` avec TOUT ce que
  contiennent OPTICLAIRE et LECLAIRE ;
- **Importer une sauvegarde** : remet ces données dans un projet Supabase, par
  exemple un nouveau projet. L'application est alors retrouvée telle qu'au jour
  de la sauvegarde.

Les conseillères ne voient ni l'entrée ni les boutons. La page est refusée
même si elles tapent son adresse.

## Une seule fois : installer (ou relancer) le script

Supabase (projet actuel) → SQL Editor → coller tout
`supabase/SAUVEGARDE_RESTAURATION_2026-11-28.sql` → RUN.

Le résultat doit indiquer « Fonctions de sauvegarde et restauration :
installées ». Ce script ne modifie aucune donnée.

**Si vous l'aviez déjà exécuté, relancez-le une fois.** Sa mise à jour ajoute
à chaque sauvegarde la structure complète du projet (`NOUVEAU_PROJET.sql`).

## Ce que contient la sauvegarde

La fenêtre de fin détaille le contenu par application :

- **OPTICLAIRE** : ventes et devis, règlements, clients, stock et bons,
  inventaires, assurances, atelier, catalogues, mouvements de caisse, points,
  charges et salaires, réglages, historique ; ordonnances stockées.
- **LECLAIRE** : entrées et dépenses de la caisse, personnes, magasins,
  catégories, réglages, journal ; justificatifs (photos, PDF).
- **Ancienne base LECLAIRE** (projet séparé) : copie d'archive de son contenu.
  « LECLAIRE → Reprise des données » sait la relire (fichier de secours). Si
  cette base ne répond pas, la sauvegarde se fait quand même, avec une
  remarque.
- **Comptes utilisateurs** : adresses, mots de passe chiffrés, rôles et accès.
- **`NOUVEAU_PROJET.sql`** : toute la structure du projet, pour le recréer à
  l'identique sur un nouveau Supabase (voir plus bas), avec les comptes.
- Toute table ajoutée plus tard est sauvegardée aussi, automatiquement.

Le fichier s'appelle `OPTICLAIRE-LECLAIRE_sauvegarde_complete_AAAA-MM-JJ_HHhMM.zip`.

Une remarque apparaît si quelque chose n'a pas pu être lu, par exemple un
fichier introuvable : rien n'est ignoré en silence.

**Confidentiel** : ce fichier contient toutes les données, salaires et mots de
passe chiffrés compris. Gardez-le en lieu sûr, par exemple sur une clé USB et
dans un espace en ligne privé.

Le cadre affiche la date et l'auteur de la dernière sauvegarde. Il passe en
orange après 24 h. Un clic par jour suffit.

## Tout retrouver sur un NOUVEAU projet Supabase

1. **Créer le projet** sur supabase.com.
2. **Recréer la structure et les comptes en une fois.**
   - Ouvrez le fichier de sauvegarde (.zip) et prenez `NOUVEAU_PROJET.sql`.
   - Dans le nouveau projet : SQL Editor → New query → collez tout le fichier
     → RUN.
   - Première ligne du résultat : **« NOUVEAU PROJET PRÊT »**.

   Ce script recrée à l'identique :
   - les tables, les fonctions et les règles d'accès ;
   - les droits, les déclencheurs et le temps réel (synchronisation entre
     appareils) ;
   - les espaces de fichiers ;
   - les comptes, avec les mêmes adresses, mots de passe et rôles.

   Il ne contient aucune vente : les données reviennent à l'étape 4. Il peut
   être relancé sans risque.
3. **Relier l'application au nouveau projet.**
   - Vercel → Settings → Environment Variables : ajoutez
     `VITE_SUPABASE_PROJECT_ID` (identifiant du nouveau projet) et
     `VITE_SUPABASE_ANON_KEY` (clé « anon public », dans Project Settings →
     API), puis redéployez. Sans ces deux variables, l'application reste
     reliée au projet actuel.
   - Déployez la fonction serveur (`supabase/functions/server`) sur le nouveau
     projet, avec ses secrets (clé SMS, OWNER_EMAIL…). Ils ne sont pas dans la
     base : notez-les à part.
4. **Importer.** Connectez-vous avec votre compte administrateur habituel, puis
   Espace Administrateur → Sauvegarde des données → **Importer une
   sauvegarde** → choisissez le fichier. L'application vérifie le fichier et
   le projet avant d'écrire quoi que ce soit. Tapez **RESTAURER**, puis
   « Restaurer maintenant ».
5. **Recharger.** Cliquez sur « Recharger l'application », puis faites de même
   sur chaque appareil. Ventes, clients, stock, caisse LECLAIRE, fichiers,
   réglages… tout est revenu.

Si le script signale une erreur, la ligne indique laquelle. Tout le reste est
en place et le script peut être relancé.

## Garanties

- **Structure identique.** Le nouveau projet reçoit exactement :
  - les mêmes tables, colonnes, clés et index ;
  - les mêmes fonctions, déclencheurs, règles d'accès et droits ;
  - le même temps réel.
- **Données identiques.** Les valeurs sont écrites telles quelles :
  - dates d'origine, accents, données binaires ;
  - les compteurs reprennent après la dernière valeur.
- **Vérifications.** Avant d'écrire, l'application signale une table absente,
  et rien n'est modifié. Après l'import, elle vérifie le nombre de lignes de
  chaque table.
- **Import relancé.** Rien n'est créé en double.
- **Rien n'est supprimé.** Les lignes de même identifiant prennent la version
  de la sauvegarde ; les autres données du projet sont conservées.
- **Projet sauvegardé.** La sauvegarde le lit seulement, sans rien y changer.

## Vérifié

- **Nouveau projet recréé uniquement à partir de la sauvegarde** (40
  vérifications), sur deux projets :
  - un projet installé avec les vrais scripts de l'application (31 tables) ;
  - un projet de cas particuliers (colonne d'identité, colonne calculée, clé
    double, table sans clé, binaire, tableaux, liens entre tables).

  Sur un projet vierge, `NOUVEAU_PROJET.sql` affiche « NOUVEAU PROJET PRÊT »
  sans erreur. Ensuite :
  - structure **identique** au projet d'origine : tables, colonnes, clés,
    index, fonctions, déclencheurs, règles d'accès, droits, temps réel, espaces
    de fichiers ;
  - comptes identiques (mots de passe chiffrés, rôles) ; le compte
    administrateur peut se connecter et importer ;
  - après l'import, toutes les tables OPTICLAIRE et LECLAIRE sont identiques
    ligne à ligne, et les fichiers octet pour octet ;
  - le script relancé sur le projet rempli ne touche à rien ;
  - une erreur isolée est signalée sans bloquer le reste ;
  - les refus sont clairs : conseillère, visiteur, ancien script installé.
- **Aller-retour sur le projet actuel** (37 vérifications), y compris :
  - la répartition OPTICLAIRE / LECLAIRE ;
  - la copie de l'ancienne base LECLAIRE, relue par « Reprise des données » ;
  - la sauvegarde sans l'ancienne base, avec une remarque.
- **Test dans le navigateur** (25 vérifications), du menu « Espace
  Administrateur » jusqu'au rapport de restauration :
  - entrée de menu et accès rapide ;
  - téléchargement et détail OPTICLAIRE / LECLAIRE ;
  - nouveau projet vierge recréé avec le script du fichier téléchargé, puis
    import ;
  - aucune erreur de page.

## Correctif au passage

`supabase/PERFORMANCE_SUPABASE.sql` réécrivait par erreur la règle d'accès
LECLAIRE. Il confondait `leclaire_caisse_est_admin()` avec `est_admin()`, et le
script échouait s'il était lancé après LECLAIRE. Corrigé : il ne touche plus
qu'aux vraies fonctions visées.
