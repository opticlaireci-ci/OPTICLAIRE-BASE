# Administrateurs : plus de déconnexion pour inactivité (09/12/2026)

## Ce qui change

**Super administrateur et administrateur** :

- **Plus de déconnexion après 10 minutes sans activité.** La session reste
  ouverte tant que la page de l'application est ouverte, même des heures sans
  y toucher.
- **Fermer la page termine la session.** À la prochaine ouverture, l'écran de
  connexion s'affiche et il faut se reconnecter. La session est effacée de ce
  navigateur seulement : les autres appareils de l'administrateur restent
  connectés.
- **Ce qui ne déconnecte pas :**
  - recharger la page (F5) ;
  - ouvrir un deuxième onglet de l'application, puis le fermer ;
  - le nettoyage automatique après un démarrage raté.

**Tous les autres profils** (manager, conseillère, opticien, comptable, Call
Center…) : rien ne change. Ils sont déconnectés après 10 minutes sans
activité, comme avant.

## Comment l'application sait que la page a été fermée

- Chaque onglet connecté garde une marque qui survit au rechargement, mais
  disparaît quand l'onglet est fermé.
- À l'ouverture, un onglet sans marque demande aux autres onglets de
  l'application s'ils sont ouverts :
  - si l'un répond, la session continue ;
  - si personne ne répond, la page avait été fermée : la session est terminée.
- Sur téléphone, un onglet rechargé par le navigateur après une longue pause
  garde sa marque : l'administrateur reste connecté. Fermer l'onglet ou
  l'application du navigateur termine la session.

## Fichiers modifiés

- `src/app/utils/ongletSession.ts` (nouveau) : marque de l'onglet et
  détection des autres onglets ouverts.
- `src/app/contexts/AuthContext.tsx` :
  - pas de déconnexion pour inactivité des administrateurs ;
  - vérification à l'ouverture de la page ;
  - marque posée à la connexion ;
  - déconnexion limitée à cet appareil quand la page a été fermée.
- `src/app/components/IdleTimeout.tsx` : pas de déconnexion pour inactivité
  des administrateurs.
- `public/boot-guard.js` : le nettoyage automatique après un démarrage raté
  garde la marque de l'onglet, comme il garde déjà la session.

## Vérifié dans le navigateur (21 vérifications)

- **Super administrateur** :
  - 3 h sans activité : toujours connecté ;
  - F5, réparation automatique, second onglet ouvert puis fermé : toujours
    connecté ;
  - page fermée puis rouverte : écran de connexion, session et profil effacés
    de ce navigateur, reconnexion possible aussitôt.
- **Administrateur** :
  - 45 min sans activité : toujours connecté ;
  - page fermée puis rouverte : écran de connexion.
- **Conseillère, inchangée** :
  - 5 min sans activité : connectée ;
  - 11 min sans activité : déconnectée ;
  - page fermée puis rouverte tout de suite : toujours connectée.
- Aucune erreur de page.

Le même test sur la version précédente échoue sur 6 points : les
administrateurs y étaient déconnectés pour inactivité. C'est le problème
signalé.
