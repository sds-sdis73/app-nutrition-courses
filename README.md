# app-nutrition-courses

Application web mobile « Tribu » (icône : porte-manteau avec trois manteaux et deux laisses, dessiné dans src/actifs/icone.svg, PNG produits par tools/icones.js) : l'appli de la maison et de la famille. Le dépôt garde son ancien nom.

Navigation en 5 onglets : **Accueil** (résumé : poêle, électricité d'hier, repas du jour, tâches à faire ; module `accueil`) · **Poêle** (l'appli du poêle à granulés Edilkamin, hébergée avec son relais sur Netlify et affichée dans un cadre : module `poele-edilkamin`) · **Cuisine** (Repas : planning midi et soir fait dans Tribu et inscrit dans Monsieur Cuisine ; Recettes : catalogue Monsieur Cuisine et sites ; Courses : liste, ajouts, Courses U, L'Eau Vive, paniers drive) · **Famille** (agenda, tâches et listes, envies) · **Plus** (Forme, Énergie (consommation Linky), réglages, univers, notifications, Monsieur Cuisine, sécurité, sauvegarde).

Sur **ordinateur** (fenêtre d'au moins 1024 px avec souris ou pavé tactile ; une tablette au doigt garde la version téléphone), la même appli change de mise en page : colonne de navigation à gauche avec les sous-écrans, saisies dans un panneau à droite, Accueil en grille avec « Les prochains jours » (événements et toutes les tâches), Repas et Courses côte à côte, agenda de la semaine avec les heures, tâches, listes et envies en colonnes, Poêle sur toute la largeur (l'appli du poêle, à partir de sa version 1.2.0, a sa propre mise en page grand écran). Clavier : 1 à 5 pour les onglets, N pour Ajouter, Échap pour fermer, Ctrl (ou Cmd) + Entrée pour enregistrer. Détection dans `src/js/16-ecran.js`, styles dans `src/css/90-ordinateur.css`.

En ligne : https://sds-sdis73.github.io/app-nutrition-courses/

## Contenu

- `src/` : les sources de l'application, découpées par domaine : `gabarit.html`, `css/*.css` (les `css/9x-*.css` sont assemblés après les modules), `js/NN-*.js` (le cœur, dans l'ordre d'exécution), `js/modules/<id>.js` et `css/modules/<id>.css` (un fichier par module, voir `src/js/modules/LISEZMOI.md`), `actifs/icone.svg`
- `index.html` : l'application assemblée (HTML, CSS et JavaScript en un fichier), **produite par `npm run build`** (`tools/assemble.js`) : ne pas la modifier à la main
- `forme-data.js` : bibliothèque d'exercices du module Forme (gros contenu gardé à part)
- `tools/icones.js` : génération des icônes PNG depuis `src/actifs/icone.svg`
- `sw.js` : service worker (ouverture hors ligne, cache des fichiers de l'app, réception des notifications)
- `version.json` : version publiée, relue par l'app pour se recharger après une mise à jour
- `tests/` : tests automatisés (voir ci-dessous)
- `outils/capture-lidl/` : extension Chrome pour relier Monsieur Cuisine
- `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` : installation sur l'écran d'accueil
- `supabase/functions/` : fonctions serveur déployées sur Supabase
  - `signup` : création d'un compte e-mail + mot de passe déjà validé
  - `join-foyer` : rattachement d'un compte à un foyer par code d'invitation
  - `reset-password` : nouveau mot de passe défini par un administrateur du foyer (pas d'e-mail)
  - `supprimer-compte` : suppression du compte de l'appelant
  - `send-reminders` : notifications push (appelée toutes les heures par `pg_cron`)
  - `monsieur-cuisine` : synchronisation du planning, de la liste et des recettes Monsieur Cuisine (cron horaire), inscription des repas de Tribu, envoi de recettes, lecture du catalogue public (cron toutes les 2 minutes tant qu'il reste des recettes à lire)
  - `energie` : relevés du compteur Linky
  - `prix-coursesu` : tentative de lecture d'un prix sur coursesu.com (le site bloque souvent ; repli sur Open Prices)

## Tests

`npm install` puis `npm test` : tests unitaires (fonctions chargées dans Node) et scénarios de bout en bout (Chrome piloté par playwright-core, compte Supabase dédié, date figée, réponses réseau fixes). Détails, variables et limites dans `tests/README.md`. Tests unitaires seuls, sans compte : `node --test tests/unit/*.test.js`.

## Publier une mise à jour

1. Incrémenter `APP_VERSION` dans `src/js/10-configuration.js` **et** la même valeur dans `version.json`, puis `npm run build` (et changer `CACHE` dans `sw.js` si la liste des fichiers change).
2. Pousser sur `main` : GitHub Pages publie en 1 à 2 minutes et les téléphones se rechargent automatiquement.

Les fonctions de `supabase/functions/` se déploient séparément sur le projet Supabase (`supabase functions deploy <nom>`).

## Données

Tables Supabase (toutes protégées par RLS, partagées par foyer) : `foyers`, `foyer_comptes`, `foyer_membres`, `reglages`, `placards`, `liens_produits`, `courses_ajouts`, `courses_modifs`, `courses_vidages`, `repas_prevus` (planning des repas), `mc_*` (Monsieur Cuisine), `evenements`, `agenda_couleurs`, `taches`, `listes`, `liste_elements`, `envies*`, `mensurations` et `forme_*` (Forme), `energie_*`, `compte_preferences`, `notif_prefs`, `notif_file`, `push_abonnements`, `rappels_envoyes`, `config_app` (clés VAPID, service role uniquement).

Le tri de décembre 2026 a supprimé la messagerie, les photos, les agendas reliés, le carnet, le widget, le suivi nutritionnel, le compagnon, le scan, les recettes maison, le planning Miam et le batch : migration `supabase/migrations/2026-12-11_tri.sql`.

Source externe : Open Prices (prix moyens par code-barres) pour les liens Courses U.
