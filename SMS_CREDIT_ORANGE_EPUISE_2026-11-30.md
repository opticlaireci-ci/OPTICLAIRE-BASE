# SMS : « You consumed all available units » (30/11/2026)

## Ce qui se passe

Depuis le 28/11, Orange refuse les SMS avec ce message :

> [POL0001] A policy error occurred. Error code is You consumed all available
> units. You can buy a new bundle on https://developer.orange.com…

**Le forfait SMS Orange de l'entreprise est épuisé.** Ce n'est pas une panne
de l'application : Orange n'envoie plus rien tant qu'un nouveau forfait n'est
pas acheté. L'application ne peut pas acheter de crédit à votre place.

## Ce qu'il faut faire (5 minutes)

1. Connectez-vous sur **developer.orange.com** avec le compte Orange qui a créé
   l'application SMS de l'entreprise.
2. Ouvrez votre application SMS (Côte d'Ivoire) et achetez un nouveau forfait
   (« Buy a bundle »).
3. Dans OPTICLAIRE : **Paramétrage → Configuration SMS** → « Actualiser »
   (le solde réel doit apparaître), puis **« Renvoyer les SMS en attente »**.

## Ce que l'application fait désormais

Dans **Configuration SMS** :

- **Alerte rouge** « Crédit SMS Orange épuisé : plus aucun SMS ne part », avec
  les 3 étapes ci-dessus.
- **Solde réel chez Orange** : le nombre de SMS restant sur le forfait et sa
  date de validité, lus chez Orange (bouton « Actualiser »). Le chiffre passe
  en orange sous 100 SMS et en rouge à 0. Il permet de recharger **avant**
  d'être bloqué.
- **SMS en attente de crédit** : un SMS refusé faute de crédit n'est plus un
  simple « Échec ». Il est gardé **en attente** (« Reporté »), avec la raison en
  français. Les échecs déjà enregistrés depuis le 28/11 sont repris aussi.
- **« Renvoyer les SMS en attente »**, une fois le forfait racheté :
  - les SMS partent un par un, avec le texte de la Configuration SMS ;
  - la même ligne du rapport passe à « Envoyé » ;
  - si Orange refuse encore (crédit pas encore rechargé, quota horaire),
    l'envoi s'arrête et rien n'est perdu ;
  - un SMS déjà reparti entre-temps (tournée quotidienne) n'est pas renvoyé
    une deuxième fois : chaque client reçoit un seul SMS ;
  - sont concernés les SMS des 30 derniers jours. Un vœu d'anniversaire d'un
    jour passé n'est pas renvoyé, car il arriverait en retard.
- Le compteur de SMS saisi à la main passe à 0 (rouge) dès qu'Orange signale
  le crédit épuisé.

## Déploiement

- **Application (Vercel)** : l'alerte, la liste d'attente et le renvoi
  fonctionnent dès le déploiement.
- **Fonction serveur** (`supabase/functions/server`) : à redéployer pour le
  **solde réel Orange** et pour le message en français renvoyé par le
  serveur. Sans ce redéploiement, le solde affiche « Fonction serveur à
  redéployer » ; le reste fonctionne.

## Vérifié

- **Service SMS** (18 vérifications) :
  - repérage des anciens échecs du 28/11 ;
  - nouveau SMS gardé en attente, avec la raison en français ;
  - alerte, et compteur passé à 0 ;
  - renvoi sans recharge : arrêt, rien de perdu ;
  - renvoi après recharge : les SMS partent aux bons numéros, avec le texte
    de la configuration, et les mêmes lignes du rapport passent à « Envoyé » ;
  - pas de doublon (tournée quotidienne, second clic) ;
  - quota horaire pendant un renvoi : les SMS restent en attente ;
  - lecture du solde, et réponse inattendue du serveur sans plantage.
- **Navigateur** (10 vérifications), avec 4 remerciements de vente en échec
  « units » comme le 28/11 :
  - alerte et solde à 0 ;
  - clic sans recharge : les SMS restent en attente ;
  - recharge simulée de 1 000 SMS : solde et date de validité affichés ;
  - renvoi des 4 SMS, un seul par client, et l'alerte disparaît ;
  - statistiques à jour aussitôt ;
  - aucune erreur de page.
- **Parcours de tous les écrans** : il a détecté un plantage de la page
  Configuration SMS quand le serveur renvoie une réponse inattendue pour le
  solde. C'est corrigé, et l'écran est revérifié.
- **Non-régression** : synchronisation 40/40, sauvegarde dans le navigateur
  26/26.
