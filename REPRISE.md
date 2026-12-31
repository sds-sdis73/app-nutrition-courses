# Tribu : dossier de reprise

État au 11 décembre 2026. Version en ligne : **2026-12-07.1**. Rien n'est en attente d'envoi : le dépôt local et GitHub sont identiques.

Ce document permet de reprendre le travail ailleurs (projet claude.ai, autre séance Claude Code) sans rien perdre. Il décrit l'appli, son organisation, ses données, ses liaisons extérieures, les règles de travail, l'historique et ce qui reste à faire.

---

## 1. L'appli en bref

**Tribu** est l'appli web d'une famille. Elle s'installe sur l'écran d'accueil de l'iPhone (PWA) et marche aussi sur ordinateur. Anciens noms : « Nutri Semaine », puis « Miam & moi », puis « Tribu & Toutous ».

- **Foyer** : deux adultes (iPhone), un enfant et deux chiens.
- **Principes voulus** : gratuit, sans IA dans l'appli, tout faisable à la main. Clair uniquement, animations mesurées. Une seule appli pour remplacer Monsieur Cuisine, l'agenda de l'iPhone et les notes éparpillées.
- **Ouverte à d'autres foyers** : n'importe qui peut créer son compte et son foyer. La suppression du compte et le choix du magasin à la première connexion sont prévus.
- **Adresse** : https://sds-sdis73.github.io/app-nutrition-courses/
- **Dépôt GitHub** : `sds-sdis73/app-nutrition-courses`, branche `main`, publiée par GitHub Pages en une à deux minutes.
- **Dossier sur le Mac** : `~/Projets/nutri-semaine`
- **Base de données** : Supabase, projet `svugddkrptqpjmywhorb` (comptes e-mail et mot de passe, données rangées par foyer).

### Les 5 onglets

| Onglet | Contenu |
|---|---|
| **Accueil** | « Aujourd'hui » (famille) : écran d'ouverture, tuiles résumées fournies par chaque module, fil de la journée. « Moi » : la journée du membre choisi (repas, eau, activités, rappels), le compagnon animal. |
| **Famille** | Agenda · Tâches & listes · Messages · Photos |
| **Cuisine** | Repas (planning de la semaine venu de Monsieur Cuisine) · Courses (liste par rayon) · Recettes · Batch (masqué par défaut) · Scan (codes-barres, notation façon Yuka) |
| **Forme** | Course à pied (reprise trail), renfo à séances générées, planification, suivi, import de sorties montre (GPX/FIT) |
| **Plus** | Réglages, mon foyer, univers graphiques, notifications, Monsieur Cuisine, agendas reliés, carnet de la famille, énergie, sécurité (Face ID), sauvegarde, widget iPhone |

Les cinq univers graphiques au choix de chacun : Carnet de bord, Washi, Herbier, Cocon, Kermesse.

---

## 2. Organisation du code

L'appli est **un seul fichier `index.html`**, assemblé à partir de `src/` par `npm run build` (`tools/assemble.js`). On ne modifie jamais `index.html` à la main.

- `src/gabarit.html` : le squelette de la page.
- `src/css/NN-*.css` et `src/css/modules/<id>.css` : les styles.
- `src/js/NN-*.js` : le **cœur**, exécuté dans l'ordre des numéros. Tout est dans la même portée : les fonctions d'un fichier sont visibles des suivants.
- `src/js/modules/<id>.js` : un fichier par **module**. Chaque module est enveloppé dans sa propre fonction : ses noms restent privés. Il se branche uniquement par `Modules.register({...})`. Le mode d'emploi complet est dans `src/js/modules/LISEZMOI.md`.
- `src/actifs/icone.svg` : le logo (porte-manteau avec trois manteaux et deux laisses). `tools/icones.js` en tire les PNG.
- `forme-data.js` : bibliothèque d'exercices du module Forme (84 exercices aux noms classiques depuis le 2026-12, pictos).
- `aliments.json` (3 484 aliments, table Ciqual 2025 de l'Anses) et `plats.json` (566 plats, généré par `tools/build-plats.py`).
- `sw.js` : service worker (hors ligne, notifications). Constante `CACHE` actuelle : `tt-shell-v9`.
- `version.json` : version publiée, relue par l'appli pour se recharger toute seule.
- `widget/miam-et-moi.js` : widget iPhone pour l'appli Scriptable.
- `outils/capture-lidl/` : petite extension Chrome qui récupère la redirection de connexion Lidl (Chrome la jette sinon).
- `supabase/functions/` : fonctions serveur. `supabase/migrations/` : SQL des tables.
- `tests/` : tests unitaires (Node) et de bout en bout (Chrome piloté).

### Fichiers du cœur (`src/js/`)

| Fichier | Rôle |
|---|---|
| 03-forme-import.js | Import des sorties de montre (Garmin, Coros, Suunto : GPX, FIT) |
| 04-forme.js | Module Forme : course, renfo (`genSeance`), planification, suivi |
| 10-configuration.js | `APP_VERSION`, adresse et clé publique Supabase |
| 11-icones.js · 12-utilitaires.js · 13-etat.js | Icônes, utilitaires (`store` = stockage local), état global `state` |
| 14-donnees.js | Accès aux données Supabase (`Data`, `Sync`, file hors ligne) |
| 15-modules.js | Registre des modules, navigation à 5 onglets, points d'extension (Accueil, agenda, bouton « + ») |
| 20-notation-produits.js · 21-open-food-facts.js | Notation des produits façon Yuka, Open Food Facts |
| 22-nutrition.js | Ciqual, grammes, besoins de chaque membre |
| 25-feuilles.js | Feuilles modales (`openSheet`, `closeSheet`, `sheetHead`) |
| 26-scanner.js · 27-fiche-produit.js · 28-onglet-scan.js | Scanner de codes-barres et fiche produit |
| 30-ingredients.js | Analyse des ingrédients, rayons (`AISLES`), unités |
| 31-budget.js | Prix (Open Prices, tentative Courses U, saisie à la main) |
| 32-placards-restes.js | Placards (basiques toujours à la maison, stocks), aversions, restes |
| 33-recettes.js · 34-planning-courses-batch.js | Recettes, planning Miam, ancienne liste de courses, batch |
| **35-panier-u.js** | Panier Courses U : association produit, calcul des quantités au poids, favori « Remplir le panier », choix du magasin |
| **36-panier-eau-vive.js** | « Paniers drive » (répartition U / L'Eau Vive) et favori « Remplir L'Eau Vive » |
| 40-compagnon.js | Compagnon animal (SVG, humeurs, coquillages, boutique) |
| 41-aujourdhui.js · 42-rappels.js · 43-suivi.js | Fil « Moi », notifications Web Push, suivi nutritionnel |
| 50-foyer.js · 51-parametres.js | Membres et besoins, réglages |
| 60-rendu-navigation.js · 61-vues-coeur.js | Rendu, navigation, actions `data-act` |
| 70-comptes.js | Comptes (inscription, connexion, suppression du compte) |
| 80-hors-ligne-mises-a-jour.js | Hors ligne et rechargement à la nouvelle version |
| 90-demarrage.js | Démarrage une fois tous les modules enregistrés |

### Modules (`src/js/modules/`)

| Module | Rôle |
|---|---|
| accueil-famille | Fil de la journée commun à tous les modules, bascule moi / famille, tuiles |
| agenda | Agenda familial, vue semaine qui commence au jour actuel (jours passés repliés) |
| agenda-synchro | Agendas reliés : abonnement ICS, Google, Apple iCloud (CalDAV), Outlook |
| carnet | Carnet de la famille : contacts, rendez-vous, vaccins, échéances, dépenses, abonnements |
| **cuisine-mc** | Cuisine reliée à Monsieur Cuisine : repas de la semaine, recettes, **liste de courses** (rayons, modifications, vidage, envoi des repas, paniers) |
| energie | Consommation Linky : graphique, liste jour par jour avec le prix, fiche détaillée d'une journée |
| messages | Discussion de la famille en temps réel (texte, photo, réactions, lu / non lu) |
| notifications | Choix des notifications par personne |
| photos | Album privé du foyer, gazette |
| taches | Tâches et listes types (avant départ, avant nounou…) |
| univers-securite | Univers graphiques, Face ID, partage du sport, sauvegarde |

---

## 3. Données (Supabase)

Toutes les tables sont protégées par RLS et rangées par foyer (`foyer_id = mon_foyer()`).

- **Tables du cœur** : foyers, foyer_comptes, foyer_membres, recettes, planning_repas, restes, placards, historique_scans, liens_produits (association article ↔ produit Courses U, colonne `pid`), courses_coches, courses_ajouts, journal, activites, hydratation, compagnons, bilans, pesees, resume_jour, gains, aliments_favoris, produits_perso, reglages (dont `store_slug` et `store_name` du magasin Courses U), push_abonnements, rappels_envoyes, config_app.
- **Tables des modules** : evenements, agenda_* (abonnements, caldav, caldav_liens, caldav_secrets, couleurs, export), carnet_* (abonnements, categories, contacts, depenses, echeances, rdv, vaccins), compte_preferences, **courses_modifs** (modifications d'articles : nom, quantité, unité, précision, rayon, masque, coche…), **courses_vidages** (`vide_le`, `mc_ids text[]`, `envois jsonb`), energie_connexions, energie_courbe, energie_jours, energie_secrets, envies, envies_reservations, forme_* (exercices, lieux, objectifs, profil, seances, semaines), listes, liste_elements, taches, mc_connexions, mc_courses, mc_planning, mc_recettes, mc_secrets, mensurations, messages_famille, messages_lus, messages_reactions, notif_file, notif_prefs, photos_albums, photos_famille, photos_gazettes.
- **Tables de secrets** (`*_secrets`) : aucune règle d'accès. Seul le serveur les lit. Les jetons y sont chiffrés en AES-GCM avec une clé dérivée de la clé de service.

### Migrations (toutes appliquées en production)

`2026-10-28_pesees_resume_jour` → `2026-11-10_module_forme` → `2026-11-15_monsieur_cuisine` → `2026-11-16_TOUT` (regroupe les migrations du 16/11) → `2026-11-17_suppression-compte` → `2026-11-28_energie` → `2026-11-29_courses-vidage` → `2026-11-29_courses-envois`.

Les migrations sont écrites pour être **rejouables sans risque** (`if not exists`, `drop policy if exists`).

### Tâches planifiées (pg_cron)

- `send-reminders` : toutes les heures (rappels et briefing).
- `monsieur-cuisine-synchro` : à la 17e minute de chaque heure.
- `agenda-synchro` : à la 37e minute de chaque heure.
- `notif-file-menage` : chaque nuit à 3 h 41.

### Fonctions serveur (`supabase/functions/`)

| Fonction | Rôle | État |
|---|---|---|
| monsieur-cuisine | Liaison Lidl / Monsieur Cuisine en lecture : planning, liste de courses, recettes | En ligne, version du 2026-12-06 (identifiants uniques par ajout) |
| energie | Liaison au compteur Linky via conso.boris.sh | En ligne |
| send-reminders | Notifications dues, une seule fois | v6 |
| agenda-ics | Abonnement à l'agenda (sans JWT, jeton secret dans l'adresse) | v2 |
| agenda-synchro | Synchronisation des agendas reliés | En ligne |
| messages-notifier | Notification après un message | En ligne |
| supprimer-compte | Suppression du compte de l'appelant | En ligne |
| signup · join-foyer · reset-password | Inscription, rejoindre un foyer par code, nouveau mot de passe défini par un administrateur | En ligne |
| import-recipe | Import d'une recette depuis une adresse (JSON-LD) | En ligne |
| prix-coursesu | Tentative de prix Courses U (souvent bloquée) | En ligne |
| `_shared/` | Code partagé (ICS, etc.) | — |

---

## 4. Liaisons avec l'extérieur

### Monsieur Cuisine (Lidl)

- Liaison en lecture seule du planning, de la liste de courses et des recettes.
- Le propriétaire se connecte lui-même sur ordinateur, avec l'extension `outils/capture-lidl`.
- La fonction renouvelle ensuite le jeton toute seule et synchronise chaque heure.
- Les favoris Monsieur Cuisine sont inaccessibles. Le propriétaire n'a pas de recettes perso.

**Correctif du 2026-12-06** : chaque entrée de la liste Lidl a un identifiant propre.
- Forme `r:<recette>:<ingrédient>` ou `c:<id>`, avec un suffixe `#n` en cas de doublon.
- La fonction écrit d'abord, puis retire les entrées disparues.
- Avant ce correctif, une recette remise dans la liste pouvait rester invisible.

### Courses U (Super U Cognin)

- Drive Super U Cognin, slug `superu-cognin`. Le site refuse les robots.
- Le panier se remplit donc depuis la page coursesu.com elle-même, par un **favori** (bookmarklet `remplirPanierCoursesU`).
- Tribu ouvre le drive avec `#tribu-panier=pid*qté,…` et copie aussi ce code.
- Chaque article est associé **une fois** à un produit (bouton « Associer », table `liens_produits`).
- La quantité est calculée : besoin ÷ contenance du produit, arrondi au-dessus avec 5 % de marge.
- On peut changer de produit associé. Après une association, l'écran revient à la liste « sans produit associé ».

### L'Eau Vive (magasin bio de Saint-Alban-Leysse)

- API trouvée par capture le 2026-12-07 : `https://api.eau-vive.com/api/v2`.
  - `POST /search` avec le corps `{ search: { q, "variants.shop": <id magasin>, "variants.price__gt": 0 }, only: null, limit, page }`. Les produits sont dans `product[0]`.
  - `GET /product/<slug>` : fiche du produit, avec `weightInfos` (`perUnitWeight`, `variableWeight`, `unit`, `weight`) et `weightOptions` (`slugName` : "500", "1000", "2000").
  - `POST /orders/add_to_cart?tokenValue=<panier>` avec le corps `{ items: [{ product_id, quantity, from_recipe: null, weight_option }] }`.
  - Également : `GET /orders/current_cart`, `POST /orders/remove_item`, `POST /token/refresh`.
- **Identification** :
  - en-tête `Authorization: Bearer <auth_token>` et en-tête `ev-shop-id: <id magasin>` ;
  - les deux valeurs sont lues dans les cookies du site (`auth_token`, `refresh_token`, `current_shop_id`, `cart_token_value`) ;
  - magasin de Saint-Alban-Leysse : numéro 58.
- **Fonctionnement** : le favori « Remplir L'Eau Vive » tourne sur eau-vive.com, avec la session de l'utilisateur.
  - Il cherche chaque article par son nom.
  - Il garde le produit dont le nom commence par le premier mot cherché.
  - Il choisit le poids vendu avec le moins de surplus, puis le moins de sachets : pour 1,5 kg, ce sera 3 × 500 g (fonction `choixPoidsEauVive`).
  - Il ajoute au panier, puis affiche un compte rendu avec un bouton « Voir le panier ».
  - Il ne valide jamais de commande. Aucune association à faire.
- **Pas encore essayé en vrai** sur le site (seulement par les tests de l'appli).

### Électricité (Enedis via conso.boris.sh)

- Le propriétaire a obtenu un jeton sur conso.boris.sh. La fonction `energie` le garde chiffré.
- Elle récupère la consommation par jour (jusqu'à un an) et par demi-heure (7 jours, 60 jours gardés), au plus une fois par heure.
- Le prix du kWh est réglé par le foyer.

### Autres

- Open Food Facts (produits), Open Prices (prix moyens), table Ciqual 2025 (aliments).
- Agendas reliés : Google, iCloud par CalDAV, Outlook, et ICS.
- Notifications Web Push (clés VAPID dans `config_app`).

---

## 5. La liste de courses : fonctionnement voulu

**Le cycle de la semaine**
- Le propriétaire commande au drive **le dimanche vers 20 h**, sur ordinateur, pour toute la semaine.
- **Le dimanche à 18 h**, la liste se vide toute seule, une seule fois (`dernierDimanche18`, `vidageDu`). Le bouton « Vider la liste » fait la même chose à la demande.

**Ce que le vidage efface**
- Les articles de la semaine : les identifiants Lidl et repas sont mémorisés dans `courses_vidages.mc_ids`, puis masqués.
- Les ajouts faits à la main.
- **Toutes les modifications de la semaine** : quantités, noms, précisions, masqués, coches, « racheter quand même ».
- Les « j'en ai déjà » (placards de type `stock`).

**Ce qu'il garde**
- Les **produits de base toujours à la maison** (placards de type `basique` : sel, poivre, huile…).
- Les **corrections de rayon**.

**Après le vidage**
- Un article rajouté ensuite dans Monsieur Cuisine réapparaît.
- La rubrique « Retirés par le vidage du … » permet de remettre un article, ou tous.

**Les autres fonctions de la liste**
- **Envoyer vers les courses** (écran Repas) : met les ingrédients des repas de la semaine dans la liste, sans doublon. Ils sont gardés dans `courses_vidages.envois`.
- **Paniers drive** (bouton de la liste) :
  - chaque article va chez **Courses U** ou chez **L'Eau Vive**. Par défaut, les fruits et légumes vont chez L'Eau Vive et tout le reste chez U ;
  - on peut changer article par article (interrupteur U | Eau Vive) ou pour tout un rayon ;
  - le choix est gardé d'une semaine sur l'autre, **sur l'appareil** (clé locale `panier:magasin:<clé article>`) ;
  - deux cases en haut, avec les nombres d'articles, ouvrent le panier de chaque magasin.
- Les repas ne s'affichent que dans Cuisine : ni à l'accueil, ni dans le fil, ni dans l'agenda, ni dans le briefing.

---

## 6. Règles de travail (à respecter partout)

1. **Toujours en français**, y compris les récapitulatifs. Explications simples : quelques étapes, langage courant, vouvoiement, pas de jargon. Guides clic par clic : un geste par consigne.
2. **Publier une version** :
   - augmenter `APP_VERSION` dans `src/js/10-configuration.js` **et** la même valeur dans `version.json` (forme `AAAA-MM-JJ.n`) ;
   - augmenter `CACHE` dans `sw.js` (`tt-shell-vN`) ;
   - puis `npm run build`.
   Sans la version, les téléphones ne se rechargent pas.
3. **Le propriétaire pousse lui-même** avec GitHub Desktop (« Push origin »). Claude ne pousse jamais, ne publie jamais sans demande. Commits locaux possibles, signés `Co-Authored-By`.
4. **SQL de production** : Claude écrit la migration dans `supabase/migrations/`, le propriétaire la colle dans le tableau de bord Supabase (éditeur SQL). Le connecteur Supabase de Claude n'a plus les droits depuis fin novembre 2026.
5. **Fonctions serveur** : le propriétaire les déploie en collant `index.ts` (et ses fichiers voisins, comme `regles.js`) dans Supabase › Edge Functions. La vérification JWT reste activée, sauf pour `agenda-ics`.
6. **Jamais d'identifiants** : Claude ne demande ni ne reçoit aucun mot de passe ou jeton (Lidl, Apple, Courses U, L'Eau Vive, Enedis). Le propriétaire se connecte lui-même. On ne recopie jamais le contenu d'une capture (cookies, jetons).
7. **Tests** :
   - `node tests/run.js --unit` : 304 tests unitaires ;
   - `node tests/run.js --e2e --grep "<groupe>"` : scénarios dans Chrome, compte de test dédié, date figée, tables simulées par `tests/e2e/pg-mock.js` ;
   - certains scénarios dépendent des précédents de leur groupe, donc on lance le groupe entier ;
   - échec connu sans lien avec le reste : Carnet › vaccins.
8. **Modules** : on ne touche pas au cœur pour un module. Les actions sont préfixées par l'identifiant du module.

---

## 7. Historique récent

| Version | Contenu |
|---|---|
| 2026-11-16.1 | Grande mise en ligne « Tribu & Toutous » : 5 onglets, modules famille |
| 2026-11-17.x | Panier Courses U, appli ouverte à d'autres foyers, suppression de compte, choix du magasin, repas seulement dans Cuisine |
| fin novembre | Accueil moins arrondi, nom « Tribu » et nouveau logo, agenda au jour actuel, noms classiques des exercices de renfo |
| 2026-11-28 / 29 | Module Énergie (Linky), liste jour par jour avec prix, fiche du jour ; vidage de la liste (bouton et dimanche 18 h) |
| 2026-12-06.1 | Bouton « Envoyer vers les courses » ; correctif de la synchronisation Lidl ; articles retirés par le vidage remis d'une touche |
| 2026-12-06.2 | Le vidage efface aussi toutes les modifications de la semaine (rayons et basiques gardés) |
| **2026-12-07.1** | « Paniers drive » : répartition U / L'Eau Vive, favori « Remplir L'Eau Vive » |

---

## 8. Reste à faire ou à vérifier

1. **Essayer le favori « Remplir L'Eau Vive » en vrai**, sur Chrome ou Safari, connecté à eau-vive.com dans ce navigateur. Points à surveiller :
   - le cookie `auth_token` est-il lisible par la page (non `HttpOnly`) ?
   - le bon produit est-il choisi ?
   - le poids est-il juste ?
   - le panier du site s'affiche-t-il bien après l'ajout ?
   Corriger selon le compte rendu affiché par le favori.
2. **Effacer les fichiers de la capture L'Eau Vive** : `~/.reverse-api/runs/scripts/ef67183635de/` et la copie dans le dossier de travail temporaire. Ils contiennent en clair un jeton de connexion au compte. Conseil : se déconnecter puis se reconnecter sur eau-vive.com pour annuler ce jeton. Question posée au propriétaire, sans réponse pour l'instant.
3. Vérifier qu'aucun article de test (carotte) n'est resté dans le panier L'Eau Vive.
4. Après le correctif Lidl : les articles encore présents dans la liste Lidl sont réapparus une fois. Les nettoyer dans Monsieur Cuisine si besoin.
5. Sur iPhone, restent à essayer : CalDAV iCloud, Face ID, coches de courses en direct entre deux iPhone.
6. Idée possible : garder la répartition U / L'Eau Vive dans Supabase plutôt que sur l'appareil, si l'autre adulte commande aussi.
7. Rétablir les droits du connecteur Supabase de Claude, ce qui permettrait de vérifier les données et de déployer directement.

---

## 9. Continuer sur claude.ai : mode d'emploi

Dans un projet claude.ai, Claude **lit** le code mais **ne peut ni construire l'appli, ni lancer les tests, ni pousser**. Pour qu'une modification arrive dans l'appli :

1. Demander à Claude de rendre **chaque fichier modifié en entier** (ou un remplacement précis : texte à chercher, texte à mettre), avec son chemin exact (par exemple `src/js/36-panier-eau-vive.js`).
2. Remplacer le fichier dans `~/Projets/nutri-semaine` sur le Mac.
3. Augmenter la version (règle 6.2) et lancer `npm run build` dans le Terminal, depuis le dossier du projet.
4. Si possible, lancer `node tests/run.js --unit`.
5. Pousser avec GitHub Desktop.

Ou bien rapporter le résumé de la conversation dans une séance Claude Code, qui fera ces étapes et lancera les tests.

**Correspondance des fichiers du lot** : dans le dossier `fichiers/` du lot, le chemin est écrit dans le nom, avec `__` à la place de `/`. Par exemple, `src__js__36-panier-eau-vive.js` correspond à `src/js/36-panier-eau-vive.js`. Les fichiers `.ts` et `.webmanifest` portent en plus `.txt` à la fin, pour que claude.ai les accepte. Le zip `tribu-complet.zip` garde l'arborescence d'origine, avec tous les fichiers du dépôt.
