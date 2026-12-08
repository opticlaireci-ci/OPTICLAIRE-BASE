# Mode festif : page de connexion festive sur TOUS les navigateurs et téléphones (08/12/2026)

## Ce qui se passait

Une fois connecté, le mode festif s'affichait partout. Sur la **page de
connexion**, il ne s'affichait que sur certains navigateurs. Deux causes :

1. **Mauvais emplacement.** Le mode festif est enregistré dans la table
   `app_data`. Avant connexion, la page de connexion allait le lire dans un
   ancien emplacement (`kv_store`, clé `app_data:leclaire_mode_festif`), qui
   n'est plus mis à jour. Et Supabase interdit, à juste titre, de lire
   `app_data` sans être connecté. La page ne recevait donc rien.
2. **Mémoire effacée à la déconnexion.** À chaque déconnexion, l'application
   efface ses données locales, mode festif compris.

Résultat :
- les navigateurs qui avaient gardé une ancienne copie affichaient la fête ;
- les autres, et tout appareil neuf, affichaient le logo habituel.

Les textes de la page de connexion (titre, slogan…) avaient le même défaut.

## Ce qui change

- **Lecture sans connexion, réservée à ces réglages.** La nouvelle fonction
  `mode_festif_public()` donne à la page de connexion trois réglages
  d'affichage, et rien d'autre de `app_data` :
  - le mode festif actif ;
  - les logos festifs ajoutés ;
  - les textes de la page de connexion.
- **Solution de secours** : la route publique `/mode-festif` de la fonction
  serveur donne les mêmes réglages.
- **Déconnexion** : le mode festif, les logos et les textes de connexion ne
  sont plus effacés. Ce ne sont pas des données personnelles. La fête reste
  affichée tout de suite après la déconnexion, même sans réseau. Clients,
  ventes, SMS, etc. restent effacés comme avant.
- La page de connexion relit le mode toutes les minutes. Si vous changez de
  fête, les pages de connexion déjà ouvertes suivent d'elles-mêmes.

## À faire une fois

Supabase → SQL Editor → coller tout
`supabase/MODE_FESTIF_CONNEXION_2026-12-08.sql` → RUN.

Le résultat indique le mode festif tel que la page de connexion le lira. Le
script ne modifie aucune donnée et peut être relancé.

Si vous redéployez aussi la fonction serveur, la route `/mode-festif` sert de
secours. Un seul des deux suffit, le script SQL est le plus simple.

## Vérifié

- **Base de données** :
  - sans connexion, la fonction renvoie le mode festif, les logos et les
    textes ;
  - toute autre ligne de `app_data` reste invisible (une ligne de test
    « confidentielle » n'est pas lue) ;
  - le script peut être relancé.
- **Navigateur** (8 vérifications), sur un ordinateur et un téléphone jamais
  connectés, donc sans aucune copie en mémoire :
  - la page de connexion est festive (logo de fin d'année et feux
    d'artifice) ;
  - les textes sont à jour ;
  - mode désactivé : logo habituel ;
  - une page de connexion déjà ouverte devient festive d'elle-même ;
  - la route serveur suffit si la fonction SQL manque ;
  - si rien n'est installé, la page reste normale, sans erreur.

  Le même test sur l'ancienne version échoue : 5 vérifications sur 8,
  exactement le problème constaté.
- **Déconnexion** : mode festif, logos et textes gardés ; clients, ventes et
  SMS effacés.
