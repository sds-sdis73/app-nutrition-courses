// Module « Cuisine reliée à Monsieur Cuisine » (onglet Cuisine).
// Le planning se fait dans Tribu (repas_prevus : jour, midi ou soir, portions) ; la fonction serveur « monsieur-cuisine »
// l'inscrit dans le planning Monsieur Cuisine. Elle copie aussi toutes les heures le planning, la liste de courses et les
// recettes du compte dans mc_planning, mc_courses et mc_recettes : un repas planifié depuis le robot apparaît donc ici.
// Ce module dessine les écrans du cœur « planning » (segment Repas) et « courses » (segment Courses), avec ou sans liaison.
//  - Repas : la semaine (midi et soir), la recette (ingrédients, étapes, portions), l'ajout d'un repas ou de la semaine aux courses.
//  - Courses : articles Monsieur Cuisine + ajouts à la main (courses_ajouts) + repas envoyés, rangés
//    dans l'ordre d'un supermarché, doublons fusionnés, matériel retiré, placard mis de côté ; chaque article est
//    modifiable (table courses_modifs, appliquée par-dessus chaque synchro) et le cochage est partagé en direct.
const cache = Modules.cache('cuisine-mc');
const JOUR = 864e5;

let liaison = null;          // ligne mc_connexions du foyer (ou null)
let planning = [];           // repas affichés : ceux de Tribu et ceux qui n'existent que dans Monsieur Cuisine (fusionner)
let planningMc = [];         // lignes mc_planning
let prevus = [];             // lignes repas_prevus
let prevusDispo = true;      // faux tant que la migration 2026-12-26_cuisine-planning.sql n'est pas appliquée
let catalogue = new Map();   // recettes du catalogue utilisées par le planning : id → recette (recetteCatalogue)
let recettes = new Map();    // mc_id → ligne mc_recettes
let coursesMc = [];          // lignes mc_courses
let ajouts = [];             // lignes courses_ajouts encore utiles (non cochées, ou de la semaine)
let modifs = {};             // cle → ligne courses_modifs (surcharges et coches)
let modifsDispo = true;      // faux tant que la migration 2026-11-16_cuisine-mc.sql n'est pas appliquée
// Vidage de la liste, toujours à la main (après le drive, « Terminer » ou « Vider la liste ») : les articles Monsieur Cuisine
// retirés sont masqués (mc_ids), puisque la liaison ne peut pas les effacer dans Monsieur Cuisine ;
// un article qui disparaît ensuite de Monsieur Cuisine sort de la liste masquée, et réapparaît s'il y est rajouté.
let vidage = { vide_le: null, mc_ids: [], envois: [] };
// envois : repas de la semaine envoyés vers la liste (bouton « Envoyer vers les courses »), copie de leurs ingrédients :
// [{ ref: 'mc:<id>', titre, date, lignes: [{ nom, quantite, unite }], achete }] ; achete : date où des ingrédients ont été
// commandés et retirés de la liste (un repas à venir garde cette trace, pour ne pas être racheté avec « toute la semaine »).
let envoisColonne = true;    // faux tant que la colonne envois (migration 2026-11-29_courses-envois.sql) manque
let vidageTable = true;      // faux tant que la migration 2026-11-29_courses-vidage.sql n'est pas appliquée (repli : cet appareil)
let vidageEnCours = false;
let canal = null;            // abonnement temps réel
let canalFoyer = null;

// ---------------------------------------------------------------------------
// Rayons, dans l'ordre d'un supermarché
// ---------------------------------------------------------------------------
const RAYONS = ['Fruits & légumes', 'Boulangerie', 'Boucherie', 'Poissonnerie', 'Crèmerie & œufs', 'Fromages', 'Épicerie salée', 'Herbes & épices',
  'Épicerie sucrée', 'Conserves', 'Surgelés', 'Boissons', 'Hygiène & beauté', 'Entretien & maison', 'Bébé', 'Animaux', 'Autres'];
const POISSON = /\b(poissons?|saumon|cabillaud|thon|crevettes?|moules?|colin|lieu|merlu|dorade|bar|sole|truite|sardines?|maquereau|calamars?|seiche|poulpe|crabe|homard|langoustines?|saint jacques|haddock|surimi|anchois)\b/;
const ANIMAUX = /\b(croquettes?|patee|litiere|chiens?|chats?|os a macher)\b/;
// Rayon d'un article d'après les mots de son nom (rayons du cœur, précisés).
function rayonDuNom(nom) {
  const aisle = guessAisle(nom);
  const s = sansAccents(nom);
  if (aisle === 'Boucherie & poissonnerie') return POISSON.test(s) ? 'Poissonnerie' : 'Boucherie';
  if (aisle === 'Bébé & animaux') return ANIMAUX.test(s) ? 'Animaux' : 'Bébé';
  if (aisle === 'Autres' && ANIMAUX.test(s)) return 'Animaux';
  return RAYONS.includes(aisle) ? aisle : 'Autres';
}
// Catégorie Monsieur Cuisine (« Légumes », « Bœuf », « Produits laitiers »…) → rayon.
function rayonMc(nom) {
  const s = sansAccents(nom);
  if (!s) return null;
  if (/legume|fruit/.test(s)) return 'Fruits & légumes';
  if (/poisson|mer\b|crustace/.test(s)) return 'Poissonnerie';
  if (/boeuf|porc|volaille|viande|agneau|veau|charcuterie|gibier/.test(s)) return 'Boucherie';
  if (/fromage/.test(s)) return 'Fromages';
  if (/laitier|cremerie|oeuf/.test(s)) return 'Crèmerie & œufs';
  if (/pain|boulang/.test(s)) return 'Boulangerie';
  if (/epice|herbe|aromate|condiment/.test(s)) return 'Herbes & épices';
  if (/sucre|patisserie|dessert|chocolat/.test(s)) return 'Épicerie sucrée';
  if (/conserve/.test(s)) return 'Conserves';
  if (/surgele/.test(s)) return 'Surgelés';
  if (/boisson/.test(s)) return 'Boissons';
  if (/riz|cereale|pate|epicerie|huile|farine|legumineuse/.test(s)) return 'Épicerie salée';
  return null;
}
// Rayon retenu : celui du nom quand il est reconnu, sinon celui de Monsieur Cuisine, sinon « Autres ».
// (Monsieur Cuisine range parfois toute une recette dans un seul rayon : persil et bouillon au rayon « Bœuf ».)
function rayonDe(nom, categorieMc) {
  const p = produitDe(nom);
  if (p?.rayon) return p.rayon;
  const parNom = rayonDuNom(nom);
  if (parNom !== 'Autres') return parNom;
  return rayonMc(categorieMc) || 'Autres';
}
const ordreRayon = (r) => { const i = RAYONS.indexOf(r); return i < 0 ? RAYONS.length : i; };

// ---------------------------------------------------------------------------
// Quantités et unités
// ---------------------------------------------------------------------------
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
// « 1 ½ » → 1,5 ; « 1/2 » → 0,5 ; « 2-3 » → 3 (on prend le haut de la fourchette) ; « 2,5 » → 2,5.
// Espace des milliers (« 1 200 », espace fine ou insécable) retirée avant lecture.
const sansMilliers = (s) => String(s ?? '').replace(/(\d)[\s  ](\d{3})(?!\d)/g, '$1$2');
function lireNombre(texte) {
  const s = sansMilliers(texte).trim().replace(/(\d),(\d)/g, '$1.$2');
  if (!s) return null;
  let m = s.match(/^(\d+(?:\.\d+)?)\s*(?:-|–|à)\s*(\d+(?:\.\d+)?)/);
  if (m) return Number(m[2]);
  m = s.match(/^(\d+)?\s*([½¼¾⅓⅔])/);
  if (m) return Number(m[1] || 0) + FRACTIONS[m[2]];
  m = s.match(/^(\d+)\s+(\d+)\/(\d+)/);
  if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = s.match(/^(\d+)\/(\d+)/);
  if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  m = s.match(/^\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}
// Sépare « 500 g » en { v: 500, unite: 'g' } (quantités saisies à la main).
function decouperQuantite(texte) {
  const s = sansMilliers(texte).trim();
  const v = lireNombre(s);
  if (v == null) return { v: null, unite: '' };
  const reste = s.replace(/(\d),(\d)/g, '$1.$2').replace(/^(\d+(?:\.\d+)?\s*(?:-|–|à)\s*)?(\d+\s+\d+\/\d+|\d+\/\d+|\d*\s*[½¼¾⅓⅔]|\d+(?:\.\d+)?)/, '').trim();
  return { v, unite: reste };
}
// Unité → unité de base pour additionner : g, ml, cc (cuillère à café ; 1 c. à s. = 3 c. à c.), pièce, ou unité comptée.
const UNITES_BASE = [
  [/^(g|gr|grs|grammes?)$/, 'g', 1], [/^(kg|kilos?|kilogrammes?)$/, 'g', 1000], [/^mg$/, 'g', 0.001],
  [/^ml$/, 'ml', 1], [/^cl$/, 'ml', 10], [/^dl$/, 'ml', 100], [/^(l|litres?)$/, 'ml', 1000],
  [/^(c ?c|cac|c a c|cc|cuill?(?:ere)?s? a (?:cafe|the))$/, 'cc', 1], [/^(c ?s|cas|c a s|cs|cuill?(?:ere)?s? a soupe)$/, 'cc', 3],
  [/^pince(?:e|es|r)?$/, 'pincée', 1], [/^gousses?$/, 'gousse', 1], [/^brins?$/, 'brin', 1], [/^feuilles?$/, 'feuille', 1],
  [/^cubes?$/, 'cube', 1], [/^morceaux?$/, 'morceau', 1], [/^tranches?$/, 'tranche', 1], [/^sachets?$/, 'sachet', 1],
  [/^boites?$/, 'boîte', 1], [/^pots?$/, 'pot', 1], [/^bottes?$/, 'botte', 1], [/^(pieces?|pcs?|x|unites?|)$/, 'pièce', 1],
];
function uniteBase(u) {
  const x = sansAccents(u).replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
  for (const [re, base, mult] of UNITES_BASE) if (re.test(x)) return { base, mult };
  return { base: x, mult: 1 };
}
const PLURIELS = { gousse: 'gousses', brin: 'brins', feuille: 'feuilles', cube: 'cubes', morceau: 'morceaux', tranche: 'tranches', sachet: 'sachets', 'boîte': 'boîtes', pot: 'pots', botte: 'bottes', 'pincée': 'pincées' };
const arrondi = (v, pas) => Math.round(v / pas) * pas;
// Une quantité de base → texte lisible (« 1,2 kg », « 2 c. à s. », « 3 gousses »).
function formatQuantite(base, v) {
  if (!(v > 0)) return '';
  if (base === 'g') return v >= 1000 ? `${fmtNum(v / 1000)} kg` : `${fmtNum(v < 10 ? v : arrondi(v, 1))} g`;
  if (base === 'ml') return v >= 1000 ? `${fmtNum(v / 1000)} l` : `${fmtNum(arrondi(v, 1))} ml`;
  if (base === 'cc') return v >= 3 ? `${fmtNum(arrondi(v / 3, 0.5))} c. à s.` : `${fmtNum(arrondi(v, 0.5) || 0.5)} c. à c.`;
  if (base === 'pièce') return String(Math.max(1, Math.ceil(v - 0.01)));
  const n = arrondi(v, 0.5) || 0.5;
  return `${fmtNum(n)} ${n > 1 ? PLURIELS[base] || base : base}`;
}
const ORDRE_BASES = ['g', 'ml', 'pièce', 'cc'];
// { g: 750, pièce: 2 } → « 750 g + 2 ».
function formatQuantites(qtes) {
  return Object.keys(qtes).sort((a, b) => ((ORDRE_BASES.indexOf(a) + 1 || 9) - (ORDRE_BASES.indexOf(b) + 1 || 9)) || a.localeCompare(b))
    .map((b) => formatQuantite(b, qtes[b])).filter(Boolean).join(' + ');
}
// Unité affichée dans une recette (« c.c. » → « c. à c. »).
function uniteLisible(u) {
  const { base, mult } = uniteBase(u);
  if (base === 'cc') return mult === 3 ? 'c. à s.' : 'c. à c.';
  if (base === 'pièce') return '';
  return String(u || '').trim();
}

// ---------------------------------------------------------------------------
// Noms d'articles : nettoyage, clé de fusion, matériel
// ---------------------------------------------------------------------------
const UNITE_EN_TETE = /^(brins?|gousses?|feuilles?|tranches?|pinc[ée]es?|cubes?|morceaux?|sachets?|bottes?|bo[iî]tes?|pots?)\s+(?:de\s+|d['’]\s*)(.+)$/i;
// « yaourt nature, grec (10 % M.G.) » → « yaourt nature » ; « Sucre à volonté » → « Sucre ».
function nettoyerNom(nom) {
  let s = String(nom ?? '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.split(',')[0].trim();
  s = s.replace(/\s+(?:à|a) volont[ée]$/i, '').replace(/\s+(?:\(?facultatif\)?|selon (?:le |votre )?go[uû]t)$/i, '')
    .replace(/\s+pour (?:le|la|les) (?:plat|moule|plaque|cuisson|service|d[ée]cor\w*|finition)$/i, '').trim();
  return s;
}
const majuscule = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const cleArticle = (nom) => analyserLigne({ nom }).cle;
// Ustensiles cités dans les listes de Monsieur Cuisine (« plat à gratin (20 x 35 cm) ») : rien à acheter.
const MATERIEL = /^(?:(?:plats?|moules?) (?:a|en|pour|rond|carre|rectangulaire|allant|demontable|silicone)\b|(?:cercles? a patisserie|cercle|ramequins?|poche a douille|douille|emporte[- ]pieces?|cocotte|casserole|poele|saladier|fouet|spatule|thermometre|planche a decouper|couteau|pinceau|rouleau a patisserie|tamis|grille du four|plaque (?:de cuisson|du four|a patisserie)|bol mixeur|gobelet doseur|panier (?:vapeur|de cuisson)|varoma|mixeur|robot|cul de poule|cuillere en bois|louche|film etirable)\b)/;
const estMateriel = (nom) => MATERIEL.test(sansAccents(String(nom ?? '').replace(/\([^)]*\)/g, ' ')).replace(/\s+/g, ' ').trim());

// ---------------------------------------------------------------------------
// Produits : un même produit écrit de dix façons par les recettes (« Gousses d’ail », « Gousse ail », « ail »,
// « huile d‘olive », « Huile olive »…) est ramené à un seul nom, un seul rayon et une seule unité d'achat.
// re : testé sur le nom aplati (minuscules, sans accents ni ponctuation, précisions comprises).
// piece : poids moyen d'une pièce en g (les grammes et les pièces s'additionnent : « 1,2 kg (≈ 12) ») ;
// unite + par : unité d'achat et contenance (bouillon : 1 cube pour 500 ml) ; basique : sel, poivre… mis de côté
// (« Déjà au placard », bouton « Le racheter ») ; ignorer : jamais acheté (eau du robinet).
// ---------------------------------------------------------------------------
const FL = 'Fruits & légumes', BO = 'Boucherie', CR = 'Crèmerie & œufs', FR = 'Fromages', ES = 'Épicerie salée', SU = 'Épicerie sucrée', HE = 'Herbes & épices', CO = 'Conserves', BL = 'Boulangerie', BS = 'Boissons';
const P = (re, nom, rayon, o = {}) => ({ re, nom, rayon, ...o });
const PRODUITS = [
  P(/^eau( (du robinet|froide|chaude|tiede|bouillante|tres chaude))?$|^eau (pour|a temperature)/, 'Eau', null, { ignorer: true }),
  P(/^sel aux herbes/, 'Sel aux herbes', HE),
  P(/^(gros |fin )?sel\b/, 'Sel', HE, { basique: true }),
  P(/^poivre\b/, 'Poivre', HE, { basique: true }),
  P(/^matiere grasse/, 'Matière grasse', CR, { basique: true }),
  P(/^ail\b|^tetes? d ail\b/, 'Ail', FL, { ail: true }),
  P(/^echalotes?\b/, 'Échalotes', FL, { piece: 30 }),
  P(/^oignons? (nouveaux?|verts?|cebettes?|botte)\b/, 'Oignons nouveaux', FL),
  P(/^oignons?\b/, 'Oignons', FL, { piece: 100 }),
  P(/^(grosses? |petites? )?carottes?\b/, 'Carottes', FL, { piece: 100 }),
  P(/^(grosses? |petites? )?pommes? de terre\b/, 'Pommes de terre', FL, { piece: 150 }),
  P(/^patates? douces?\b/, 'Patates douces', FL, { piece: 300 }),
  P(/^(courge )?butternut\b/, 'Butternut', FL),
  P(/^potimarrons?\b/, 'Potimarron', FL),
  P(/^(petits? )?champignons?\b/, 'Champignons de Paris', FL),
  P(/^poireaux?\b/, 'Poireaux', FL),
  P(/^poivrons?\b/, 'Poivrons', FL, { piece: 150 }),
  P(/^aubergines?\b/, 'Aubergines', FL, { piece: 250 }),
  P(/^courgettes?\b/, 'Courgettes', FL, { piece: 200 }),
  P(/^brocolis?\b/, 'Brocoli', FL),
  P(/^celeri\b/, 'Céleri', FL),
  P(/^concombres?\b/, 'Concombre', FL, { piece: 300 }),
  P(/^(jus de |zeste de )?citrons? verts?\b|^(jus|zeste) de citron vert/, 'Citrons verts', FL, { jus: 30 }),
  P(/^(jus de |zeste de )?citrons?\b/, 'Citrons', FL, { jus: 40 }),
  P(/^(jus d ?|jus de )?oranges?\b/, 'Oranges', FL, { jus: 80 }),
  P(/^gingembre\b/, 'Gingembre', FL, { morceau: 20 }),
  P(/^(chou )?pak ?cho/, 'Pak choï', FL),
  P(/^tomates?( |,)*(concassees|pelees|en des|en boite)|^tomates? concass/, 'Tomates concassées (boîte)', CO, { boite: 400 }),
  P(/^tomates?( |,)*coulis|^coulis de tomates?|^passata|^sauce tomate\b/, 'Coulis de tomates', CO, { boite: 500 }),
  P(/^concentre de tomates?/, 'Concentré de tomates', CO, { cs: 15 }),
  P(/^tomates?( cerises?)?\b/, 'Tomates', FL),
  P(/^(pois|haricots?) (kidney|rouges?)/, 'Haricots rouges (boîte)', CO, { boite: 400 }),
  P(/^mais\b/, 'Maïs (boîte)', CO, { boite: 285 }),
  P(/^(blancs?|escalopes?|filets?|aiguillettes?) de poulet/, 'Blancs de poulet', BO),
  P(/^(cuisses?|hauts? de cuisses?|pilons?) de poulet/, 'Cuisses de poulet', BO),
  P(/^viande hachee|^(steaks? )?hache/, 'Viande hachée', BO),
  P(/^boeuf a braiser|^paleron\b|^joue de boeuf|^macreuse/, 'Bœuf à braiser', BO),
  P(/^filets? mignons? de porc/, 'Filet mignon de porc', BO),
  P(/^lard(ons?)?\b|^lard de jambon/, 'Lardons', BO),
  P(/^chorizo/, 'Chorizo', BO),
  P(/^(bouillon|kub)\b.*\bboeuf\b|^fond de boeuf/, 'Bouillon de bœuf', ES, { unite: 'cube', par: 500 }),
  P(/^(bouillon|kub)\b.*\b(volaille|poulet)\b|^fond de volaille/, 'Bouillon de volaille', ES, { unite: 'cube', par: 500 }),
  P(/^(bouillon|kub)\b/, 'Bouillon de légumes', ES, { unite: 'cube', par: 500 }),
  P(/^huiles? (d ?)?olive/, 'Huile d\'olive', ES, { liquide: true }),
  P(/^huiles? (vegetale|de tournesol|neutre|de colza|de pepins de raisin)/, 'Huile végétale', ES, { liquide: true }),
  P(/^sauce soja/, 'Sauce soja', ES, { liquide: true }),
  P(/^moutarde\b/, 'Moutarde', ES),
  P(/^(feuilles? de |plaques? de )?lasagnes?\b/, 'Lasagnes (feuilles)', ES),
  P(/^beurre\b(?! de cacahu)/, 'Beurre', CR),
  P(/^creme (liquide|legere|fleurette|fouettee|entiere liquide|semi epaisse)/, 'Crème liquide', CR, { liquide: true }),
  P(/^creme (fraiche|epaisse)|^creme$/, 'Crème fraîche', CR),
  P(/^creme de coco/, 'Crème de coco', ES),
  P(/^lait de (noix de )?coco/, 'Lait de coco', ES, { liquide: true, boite: 400 }),
  P(/^lait\b(?! de)/, 'Lait', CR, { liquide: true }),
  P(/^(yaourts?|yogourts?)\b.*\bgrec/, 'Yaourt à la grecque', CR),
  P(/^(oeufs?)\b/, 'Œufs', CR),
  P(/^mozzarella/, 'Mozzarella', FR),
  P(/^parmesan/, 'Parmesan', FR),
  P(/^farine\b/, 'Farine', SU, { cs: 10 }),
  P(/^sucre\b(?! glace)/, 'Sucre', SU),
  P(/^(petits? )?pains? rassis/, 'Pain rassis', BL),
  P(/^vin rouge/, 'Vin rouge', BS, { liquide: true }),
  P(/^vin blanc/, 'Vin blanc', BS, { liquide: true }),
  P(/^cumin\b/, 'Cumin', HE), P(/^paprika\b/, 'Paprika', HE), P(/^curcuma\b/, 'Curcuma', HE), P(/^(noix de )?muscade\b/, 'Muscade', HE),
  P(/^cannelle\b/, 'Cannelle', HE), P(/^piment d espelette/, 'Piment d\'Espelette', HE), P(/^(piment|flocons de piment)\b.*(poudre|flocons|fort)|^flocons de piment/, 'Piment en poudre', HE),
  P(/^garam masala/, 'Garam masala', HE), P(/^laurier\b/, 'Laurier', HE), P(/^origan\b/, 'Origan', HE), P(/^marjolaine\b/, 'Marjolaine', HE),
  P(/^herbes?\b.*(italien|provence)/, 'Herbes de Provence', HE), P(/^thym\b/, 'Thym', HE), P(/^romarin\b/, 'Romarin', HE),
  // Rayon seul (le nom reste celui de la recette).
  P(/^huiles?\b/, null, ES, { liquide: true }), P(/^fond de (veau|volaille|boeuf)|^fumet/, null, ES), P(/^bouquet garni/, null, HE),
  P(/^(cacahuetes?|arachides?|noix de cajou|amandes?|noisettes?|pignons?|graines? de|sesame)\b/, null, ES),
  P(/^(nouilles?|vermicelles?|pates?\b|spaghettis?|tagliatelles?|riz\b|semoule|boulgour|quinoa|lentilles?|pois chiches?)/, null, ES),
  P(/^(sauce|tabasco|vinaigre|ketchup|mayonnaise|nuoc|pate (a curry|de curry))/, null, ES), P(/^croutons?\b|^chapelure/, null, ES),
  P(/^(cassonade|vergeoise|miel|sucre (glace|vanille|roux))\b/, null, SU),
  P(/^piments?\b/, null, FL),
  P(/^basilic\b/, 'Basilic', HE), P(/^menthe\b/, 'Menthe', HE), P(/^persil\b/, 'Persil', HE), P(/^coriandre\b/, 'Coriandre', HE), P(/^ciboulette\b/, 'Ciboulette', HE),
];
// Nom aplati pour la reconnaissance : sans parenthèses ni accents, apostrophes et virgules en espaces.
const aplatir = (s) => norm(String(s ?? '').replace(/\([^)]*\)/g, ' '));
const PAR_CLE = new Map(PRODUITS.filter((p) => p.nom).map((p) => [ingKey(p.nom), p]));
// Produit reconnu d'après le nom complet (« tomates, concassées en boîte » ≠ « tomates »), puis le nom nettoyé.
function produitDe(nomComplet, nomCourt = nomComplet) {
  for (const s of [aplatir(nomComplet), aplatir(nomCourt)]) { if (!s) continue; const p = PRODUITS.find((x) => x.re.test(s)); if (p) return p; }
  return null;
}
const produitParCle = (cle) => PAR_CLE.get(cle) || null;

// Unité écrite devant le nom : « c.s. de concentré de tomates », « cac curcuma », « Pincée de thym », « Gousse ail ».
const UNITE_DEVANT = /^(c\.\s?[sc]\.?|c\s[sc]|cac|cas|cuill[eè]res? [àa] (?:soupe|caf[ée])|pinc[ée]es?|gousses?|brins?|feuilles?|cubes?|morceaux?|tranches?|sachets?|bottes?|bo[iî]tes?|pots?)\s+(?:de\s+|d['’‘]\s*)?(.+)$/i;

// Une ligne brute (Monsieur Cuisine, ajout, repas envoyé) → nom affiché, clé, quantité de base.
function analyserLigne({ nom, quantite, unite }) {
  const brut = String(nom ?? '').replace(/[’‘`]/g, '\'').trim();
  let n = nettoyerNom(brut);
  let complet = brut;
  let u = String(unite ?? '').trim();
  let v = lireNombre(quantite);
  if (v != null && !u) { const d = decouperQuantite(quantite); u = d.unite; }
  const t = n.match(UNITE_EN_TETE) || n.match(UNITE_DEVANT);
  if (t) {
    if (!u) u = t[1];
    n = t[2].trim();
    const tc = complet.match(UNITE_DEVANT) || complet.match(UNITE_EN_TETE);
    if (tc) complet = tc[2];
  }
  const p = produitDe(complet, n);
  if (p?.nom) n = p.nom;
  const { base, mult } = uniteBase(u);
  return { nom: majuscule(n), cle: ingKey(n), base, v: v == null ? null : v * mult };
}

// Quantités d'un produit ramenées à son unité d'achat : pièces et grammes additionnés, liquides en ml,
// cuillères converties en grammes, bouillon en cubes, ail en gousses, jus en fruits entiers.
function quantitesProduit(qtes, p) {
  const q = { ...qtes };
  if (!p) return q;
  const prendre = (k) => { const v = q[k] || 0; delete q[k]; return v; };
  if (p.unite) {
    const n = prendre(p.unite) + prendre('pièce') + (prendre('g') + prendre('ml')) / p.par;
    const autres = Object.keys(q).length;
    for (const k of Object.keys(q)) delete q[k];
    if (n > 0 || autres) q[p.unite] = Math.max(1, Math.ceil(n - 0.01));
    return q;
  }
  if (p.ail) {
    const n = prendre('gousse') + prendre('pièce') + prendre('g') / 5;
    if (n > 0) q.gousse = Math.ceil(n - 0.01);
    return q;
  }
  if (p.jus) {
    const n = prendre('pièce') + Math.ceil((prendre('g') + prendre('ml') + prendre('cc') * 5) / p.jus - 0.01);
    const autres = Object.keys(q).length;
    for (const k of Object.keys(q)) delete q[k];
    if (n > 0 || autres) q['pièce'] = Math.max(1, n);
    return q;
  }
  if (p.liquide && (q.g || q.cc || q.ml)) { const ml = prendre('ml') + prendre('g') + prendre('cc') * 5; if (ml > 0) q.ml = ml; }
  if (p.cs && q.cc && q.g) q.g += prendre('cc') * p.cs / 3;
  if (p.morceau && q.morceau && q.g) q.g += prendre('morceau') * p.morceau;
  if (p.piece && q['pièce'] && q.g) q.g += prendre('pièce') * p.piece;
  return q;
}
function formatProduit(qtes, p) {
  const seul = Object.keys(qtes).length === 1;
  if (p?.ail && qtes.gousse >= 6) {
    const tetes = Math.ceil(qtes.gousse / 10);
    return `${formatQuantite('gousse', qtes.gousse)} (≈ ${tetes} tête${tetes > 1 ? 's' : ''})`;
  }
  if (p?.boite && seul && (qtes.g || qtes.ml)) {
    const n = Math.max(1, Math.round((qtes.g || qtes.ml) / p.boite));
    return `${formatQuantites(qtes)} (≈ ${n} boîte${n > 1 ? 's' : ''})`;
  }
  if (p?.boite && !qtes.g && !qtes.ml && Object.keys(qtes).length) return '1 boîte';
  if (p?.piece && seul && qtes.g) return `${formatQuantite('g', qtes.g)} (≈ ${Math.max(1, Math.round(qtes.g / p.piece))})`;
  return formatQuantites(qtes);
}

// ---------------------------------------------------------------------------
// Construction de la liste (fonction pure)
// ---------------------------------------------------------------------------
// Une coche est valable 7 jours : une liste oubliée ne reste pas cochée pour les courses suivantes.
const cocheActive = (m, maintenant = new Date()) => !!m?.coche && (!m.coche_le || maintenant - new Date(m.coche_le) < 7 * JOUR);

// lignes : [{ nom, quantite, unite, categorie?, recette?, source: 'mc'|'ajout'|'repas', ajoutId?, aisle? }]
// modifs : { cle: ligne courses_modifs } ; placard(cle) → ligne placard | null.
function construireListe(lignes, { modifs: mods = {}, placard = () => null, maintenant = new Date() } = {}) {
  const par = new Map();
  const materiel = [];
  for (const l of lignes) {
    if (!String(l.nom || '').trim()) continue;
    if (estMateriel(l.nom)) { if (!materiel.includes(nettoyerNom(l.nom))) materiel.push(nettoyerNom(l.nom)); continue; }
    const a = analyserLigne(l);
    if (!a.cle || produitParCle(a.cle)?.ignorer) continue;
    const art = par.get(a.cle) || { cle: a.cle, nom: a.nom, qtes: {}, sansQte: false, recettes: [], categories: [], sources: [], ajoutIds: [] };
    if (a.v != null && a.v > 0) art.qtes[a.base] = (art.qtes[a.base] || 0) + a.v; else art.sansQte = true;
    if (l.recette && !art.recettes.includes(l.recette)) art.recettes.push(l.recette);
    if (l.categorie) art.categories.push(l.categorie);
    if (!art.sources.includes(l.source)) art.sources.push(l.source);
    if (l.ajoutId) art.ajoutIds.push(l.ajoutId);
    par.set(a.cle, art);
  }
  const visibles = [];
  const auPlacard = [];
  const masques = [];
  for (const art of par.values()) {
    const m = mods[art.cle] || null;
    const prod = produitParCle(art.cle);
    art.qtes = quantitesProduit(art.qtes, prod);
    const origine = formatProduit(art.qtes, prod);
    const quantite = m?.quantite ? `${m.quantite}${m.unite ? ` ${m.unite}` : ''}` : origine;
    const x = {
      ...art, modif: m, origine, quantite, nom: m?.nom || art.nom, precision: m?.precision || '',
      rayon: m?.rayon && RAYONS.includes(m.rayon) ? m.rayon : rayonDe(art.nom, art.categories[0]),
      coche: cocheActive(m, maintenant), modifie: !!(m && (m.nom || m.quantite || m.precision || m.rayon)),
    };
    if (m?.masque) { masques.push(x); continue; }
    const pl = !m?.forcer && !art.sources.every((s) => s === 'ajout') ? (placard(art.cle) || (prod?.basique ? { type: 'basique' } : null)) : null;
    if (pl) { auPlacard.push({ ...x, placard: pl }); continue; }
    visibles.push(x);
  }
  const tri = (a, b) => a.nom.localeCompare(b.nom, 'fr');
  const groupes = new Map();
  for (const x of visibles.sort(tri)) { if (!groupes.has(x.rayon)) groupes.set(x.rayon, []); groupes.get(x.rayon).push(x); }
  const rayons = [...groupes.entries()].map(([nom, articles]) => ({ nom, articles, restants: articles.filter((a) => !a.coche).length }))
    .sort((a, b) => ordreRayon(a.nom) - ordreRayon(b.nom));
  // Rayon courant en haut : les rayons terminés passent à la fin.
  const enCours = rayons.filter((r) => r.restants);
  const finis = rayons.filter((r) => !r.restants);
  return {
    rayons: enCours, finis, placard: auPlacard.sort(tri), masques: masques.sort(tri), materiel,
    total: visibles.length, coches: visibles.filter((a) => a.coche).length, courant: enCours[0]?.nom || null,
  };
}
// Texte de la liste (copier, partager) : articles restants, rayon par rayon.
function texteListe(liste, titre = 'Liste de courses') {
  const lignes = [titre, ''];
  for (const r of liste.rayons) {
    const reste = r.articles.filter((a) => !a.coche);
    if (!reste.length) continue;
    lignes.push(r.nom.toUpperCase());
    for (const a of reste) lignes.push(`- ${a.nom}${a.quantite ? ` : ${a.quantite}` : ''}${a.precision ? ` (${a.precision})` : ''}`);
    lignes.push('');
  }
  return lignes.join('\n').trim();
}

// ---------------------------------------------------------------------------
// Recettes Monsieur Cuisine : ingrédients, étapes
// ---------------------------------------------------------------------------
// Monsieur Cuisine ne transmet pas toujours le nom des ingrédients dans le détail des recettes :
// on reprend alors les lignes de sa liste de courses pour cette recette.
function ingredientsRecette(r, courses = []) {
  const nommes = (r?.ingredients || []).filter((i) => String(i.nom || '').trim());
  if (nommes.length) return { source: 'recette', lignes: nommes.map((i) => ({ nom: i.nom, quantite: i.quantite, unite: i.unite, groupe: i.groupe || '' })) };
  const k = sansAccents(r?.titre).trim();
  const depuis = courses.filter((c) => c.recette && sansAccents(c.recette).trim() === k);
  if (depuis.length) return { source: 'courses', lignes: depuis.map((c) => ({ nom: c.nom, quantite: c.quantite, unite: c.unite, groupe: '' })) };
  return { source: null, lignes: [] };
}
// Étapes à afficher : le texte, sinon le titre s'il fait une phrase (les étapes « Mode » du robot n'ont pas de texte).
const etapesLisibles = (liste) => (liste || []).map((e) => String(e?.texte || '').trim() || (String(e?.titre || '').trim().split(/\s+/).length >= 3 ? String(e.titre).trim() : ''))
  .filter((t, i, a) => t && a.indexOf(t) === i);
// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------
const ordreRepas = (a, b) => a.date.localeCompare(b.date) || (Number(a.data?.order) || 0) - (Number(b.data?.order) || 0);
// Repas d'une semaine, par jour (0 = lundi).
function repasDeLaSemaine(liste, lundi) {
  const jours = Array.from({ length: 7 }, () => []);
  const debut = isoDate(lundi);
  const fin = isoDate(addDays(lundi, 6));
  for (const p of [...liste].sort(ordreRepas)) {
    if (p.date < debut || p.date > fin) continue;
    jours[Math.round((isoToDate(p.date) - lundi) / JOUR)]?.push(p);
  }
  return jours;
}
// Prochain repas à partir d'un instant : celui du jour (le premier avant 14 h, le dernier ensuite), sinon le suivant.
function prochainRepas(liste, maintenant = new Date()) {
  const iso = isoDate(maintenant);
  const tries = [...liste].sort(ordreRepas);
  const jour = tries.filter((p) => p.date === iso);
  if (jour.length) return { repas: maintenant.getHours() < 14 ? jour[0] : jour[jour.length - 1], aujourdhui: true };
  const suivant = tries.find((p) => p.date > iso);
  return suivant ? { repas: suivant, aujourdhui: false } : null;
}
// ---------------------------------------------------------------------------
// Portions et planning de Tribu (fonctions pures)
// ---------------------------------------------------------------------------
const PORTIONS = 4;          // nombre de portions proposé pour toutes les recettes
const MOMENTS = { midi: 'Midi', soir: 'Soir' };
const enPortions = (r) => /^(?:portions?|parts?|personnes?|)$/i.test(String(r?.unite_portion || '').trim());
// Portions de départ : 4, sauf pour une recette comptée autrement (« 20 biscuits », « 1 bouteille ») qui garde sa quantité.
const portionsDefaut = (r) => (enPortions(r) ? PORTIONS : Number(r?.portions) || 1);
const facteur = (r, portions) => (Number(portions) || portionsDefaut(r)) / (Number(r?.portions) || PORTIONS);
// Ingrédients ramenés à un nombre de portions, sans le matériel ; un ingrédient sans nom ne peut pas être acheté.
function lignesPourPortions(lignes, f) {
  return (lignes || []).filter((l) => String(l.nom || '').trim() && !estMateriel(l.nom)).map((l) => {
    const v = lireNombre(l.quantite);
    return { nom: nettoyerNom(l.nom) || l.nom, quantite: v == null ? String(l.quantite || '') : String(Math.round(v * f * 1e4) / 1e4), unite: l.unite || '' };
  });
}
// Ligne mc_catalogue → même forme qu'une recette du compte Monsieur Cuisine.
function recetteCatalogue(c) {
  return { catalogue_id: c.id, titre: c.titre, image: c.image, url: c.url, source: c.source, deduits: !!c.deduits, portions: Number(c.portions) || null, unite_portion: c.unite_portion || null,
    duree_min: c.total_min || null, preparation_min: c.prep_min || null, etapesRobot: c.etapes || [],
    ingredients: (c.ingredients || []).map((i) => ({ nom: i[0] || '', quantite: i[1] || '', unite: i[2] || '', groupe: '' })) };
}
const aRetirer = (r) => r.etat === 'a_retirer' || (r.etat === 'erreur' && /^Retrait/.test(r.erreur || ''));
// Repas affichés : ceux de Tribu, puis ceux du planning Monsieur Cuisine qui n'y sont pas encore (planifiés sur le robot).
function fusionner(lignes, mc) {
  const lies = new Set(lignes.map((r) => r.mc_planning_id).filter(Boolean).map(String));
  const deTribu = lignes.filter((r) => !aRetirer(r)).map((r) => ({
    mc_id: `t:${r.id}`, tribu: r.id, date: r.date, moment: r.moment, recette_id: r.recette_id, recette_mc_id: r.recette_mc_id, titre: r.titre, portions: Number(r.portions) || null,
    duree_min: r.duree_min, image: r.image, etat: r.etat, erreur: r.erreur, data: { order: r.moment === 'midi' ? -1 : 1e6 },
  }));
  return [...deTribu, ...mc.filter((p) => !lies.has(String(p.mc_id)))].sort(ordreRepas);
}
const refondre = () => { planning = fusionner(prevus, planningMc); };
const recetteDe = (p) => (p?.recette_id && catalogue.get(p.recette_id)) || recettes.get(Number(p?.recette_mc_id)) || null;

// Repas du jour pour l'Accueil : ceux d'aujourd'hui, sinon ceux du prochain jour prévu (null sans liaison).
function repasDuJour(maintenant = new Date()) {
  if (!lie() && !planning.length) return null;
  const iso = isoDate(maintenant);
  const tries = [...planning].sort(ordreRepas);
  const date = tries.some((p) => p.date === iso) ? iso : tries.find((p) => p.date > iso)?.date || null;
  const repas = date ? tries.filter((p) => p.date === date).map((p) => {
    const r = recetteDe(p);
    return { id: p.mc_id, moment: MOMENTS[p.moment] || '', titre: p.titre || r?.titre || 'Recette', duree: Number(p.duree_min || r?.duree_min) || null, image: imageRepas(p, r) };
  }) : [];
  return { aujourdhui: date === iso, date, repas };
}
// « il y a 12 min », « il y a 3 h », « hier », « le 3 nov. ».
function ilYa(date, maintenant = new Date()) {
  if (!date) return 'jamais';
  const d = new Date(date);
  const min = Math.round((maintenant - d) / 60000);
  if (min < 1) return 'à l\'instant';
  if (min < 60) return `il y a ${min} min`;
  if (min < 24 * 60 && isoDate(d) === isoDate(maintenant)) return `il y a ${Math.floor(min / 60)} h`;
  if (isoDate(d) === isoDate(addDays(maintenant, -1))) return 'hier';
  return `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}`;
}

// ---------------------------------------------------------------------------
// Données : chargement, cache, temps réel
// ---------------------------------------------------------------------------
const lie = () => !!liaison && ['ok', 'erreur'].includes(liaison.statut);
const absente = (e) => /does not exist|schema cache|PGRST205|42P01|relation/i.test(String(e?.message || e?.code || ''));
function sauverCache() {
  cache.set('donnees', { liaison, planningMc, prevus, prevusDispo, catalogue: [...catalogue], recettes: [...recettes.values()], coursesMc, ajouts, modifs, modifsDispo, vidage });
}
function lireCache() {
  const c = cache.get('donnees', null);
  if (!c) return false;
  liaison = c.liaison; planningMc = c.planningMc || c.planning || []; prevus = c.prevus || []; prevusDispo = c.prevusDispo !== false; catalogue = new Map(c.catalogue || []); recettes = new Map((c.recettes || []).map((r) => [Number(r.mc_id), r]));
  coursesMc = c.coursesMc || []; ajouts = c.ajouts || []; modifs = c.modifs || {}; modifsDispo = c.modifsDispo !== false;
  vidage = c.vidage || vidage;
  refondre();
  return true;
}
const lundiCourant = () => mondayOf(new Date());
async function charger(force, { horsLigne } = {}) {
  if (horsLigne) { lireCache(); return; }
  const f = foyer();
  if (!f) return;
  const q = (p) => Promise.resolve(p).then((r) => r, (error) => ({ error }));
  const [c, p, r, k, a, m, v, t] = await Promise.all([
    q(db.from(T.mc_connexions).select('*').eq('foyer_id', f).maybeSingle()),
    q(db.from(T.mc_planning).select('mc_id,date,recette_mc_id,titre,portions,duree_min,image,data').eq('foyer_id', f).order('date')),
    q(db.from(T.mc_recettes).select('mc_id,titre,perso,favori,portions,unite_portion,duree_min,preparation_min,image,ingredients,etapes,nutriments,updated_at').eq('foyer_id', f)),
    q(db.from(T.mc_courses).select('*').eq('foyer_id', f)),
    q(db.from(T.extras).select('*').eq('foyer_id', f).or(`checked.eq.false,week.gte.${isoDate(addDays(lundiCourant(), -7))}`).order('created_at')),
    q(db.from(T.courses_modifs).select('*').eq('foyer_id', f)),
    q(db.from('courses_vidages').select('*').eq('foyer_id', f).maybeSingle()),
    q(db.from(T.repas_prevus).select('*').eq('foyer_id', f).gte('date', isoDate(addDays(lundiCourant(), -28))).order('date')),
  ]);
  if ([c, p, r, k, a, m, t].some((x) => x.error && isNetworkError(x.error))) { lireCache(); return; }
  liaison = c.error ? null : c.data;
  planningMc = p.error ? [] : p.data || [];
  prevusDispo = !(t.error && absente(t.error));
  prevus = t.error ? [] : t.data || [];
  refondre();
  recettes = new Map((r.error ? [] : r.data || []).map((x) => [Number(x.mc_id), x]));
  coursesMc = k.error ? [] : k.data || [];
  ajouts = a.error ? [] : a.data || [];
  modifsDispo = !(m.error && absente(m.error));
  modifs = Object.fromEntries((m.error ? [] : m.data || []).map((x) => [x.cle, x]));
  vidageTable = !(v.error && absente(v.error));
  vidage = vidageTable ? (v.data ? { vide_le: v.data.vide_le, mc_ids: v.data.mc_ids || [], envois: v.data.envois } : { vide_le: null, mc_ids: [], envois: [] }) : store.get(`cmc:vidage:${f}`, { vide_le: null, mc_ids: [], envois: [] });
  envoisColonne = !vidageTable || !v.data || Array.isArray(v.data.envois);
  if (!Array.isArray(vidage.envois)) vidage.envois = store.get(`cmc:envois:${f}`, []);
  await chargerCatalogue().catch((e) => console.warn('recettes du planning', e));
  sauverCache();
  await entretenirVidage().catch((e) => console.warn('vidage des courses', e));
  ecouter();
}
// Recettes du catalogue utilisées par le planning (ingrédients pour les courses, étapes pour la fiche), par petits paquets.
async function chargerCatalogue() {
  const ids = [...new Set(prevus.map((x) => x.recette_id).filter(Boolean))].filter((id) => !catalogue.has(id));
  for (let i = 0; i < ids.length; i += 40) {
    const { data, error } = await db.from('mc_catalogue').select('*').in('id', ids.slice(i, i + 40));
    if (error) throw error;
    for (const x of data || []) catalogue.set(x.id, recetteCatalogue(x));
  }
}
// Changement reçu en direct (autre téléphone du foyer) : coche, modification ou ajout.
function recevoir(table, p) {
  const n = p?.new && Object.keys(p.new).length ? p.new : null;
  const o = p?.old || {};
  if (table === 'modifs') {
    if (p.eventType === 'DELETE') { for (const [cle, x] of Object.entries(modifs)) if (x.id === o.id) delete modifs[cle]; }
    else if (n?.cle) modifs[n.cle] = n;
  } else if (table === 'ajouts') {
    if (p.eventType === 'DELETE') ajouts = ajouts.filter((x) => x.id !== o.id);
    else if (n?.id) { const i = ajouts.findIndex((x) => x.id === n.id); if (i >= 0) ajouts[i] = n; else ajouts.push(n); }
    // state.extras (semaine affichée) reste tenu à jour pour la sauvegarde hors ligne.
    if (n?.week === isoDate(state.week) && !state.extras.some((x) => x.id === n.id)) state.extras.push(n);
    if (p.eventType === 'DELETE') state.extras = state.extras.filter((x) => x.id !== o.id);
  }
  if (table === 'prevus') {
    if (p.eventType === 'DELETE') prevus = prevus.filter((x) => x.id !== o.id);
    else if (n?.id) { const i = prevus.findIndex((x) => x.id === n.id); if (i >= 0) prevus[i] = n; else prevus.push(n); }
    refondre();
    chargerCatalogue().then(() => { sauverCache(); if (state.tab === 'planning' && !sheets.length) render(); }).catch(() => {});
  }
  sauverCache();
  if (state.tab === 'courses' && !sheets.length) render();
}
function ecouter() {
  if (!modifsDispo || !db.channel || canalFoyer === foyer()) return;
  try {
    if (canal) db.removeChannel?.(canal);
    const filtre = `foyer_id=eq.${foyer()}`;
    canal = db.channel(`cuisine-mc-${foyer()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: T.courses_modifs, filter: filtre }, (p) => recevoir('modifs', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: T.extras, filter: filtre }, (p) => recevoir('ajouts', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: T.repas_prevus, filter: filtre }, (p) => recevoir('prevus', p))
      .subscribe();
    canalFoyer = foyer();
  } catch (e) { console.warn('temps réel des courses', e); }
}
// ---------------------------------------------------------------------------
// Lignes de la liste et écritures
// ---------------------------------------------------------------------------
// Repère d'une ligne : ce qui est ajouté, ou changé de portions, après une commande au drive a un autre repère et reste
// donc dans la liste quand on retire la commande.
const idLigneEnvoi = (e, l) => `r:${e.envoye_le || ''}|${e.titre}|${e.portions ?? ''}|${l.nom}`;
function lignesCourses() {
  const masques = new Set(vidage.mc_ids || []);
  const lignes = coursesMc.filter((c) => !masques.has(c.mc_id)).map((c) => ({ nom: c.nom, quantite: c.quantite, unite: c.unite, categorie: c.rayon, recette: c.recette, source: 'mc', id: `mc:${c.mc_id}` }));
  for (const e of vidage.envois || []) for (const l of e.lignes || []) lignes.push({ nom: l.nom, quantite: l.quantite, unite: l.unite, recette: e.titre, source: 'repas', id: idLigneEnvoi(e, l) });
  for (const x of ajouts) {
    if (x.checked && !cocheActive(modifs[cleArticle(x.name)])) continue;
    lignes.push({ nom: x.name, quantite: x.qty || '', unite: '', source: 'ajout', ajoutId: x.id, id: `a:${x.id}` });
  }
  return lignes;
}
// Articles masqués encore présents dans Monsieur Cuisine (fonction pure) : un article retiré de Monsieur Cuisine sort
// de la liste masquée, pour réapparaître si la recette y est rajoutée plus tard.
const masquesRestants = (ids, courantes) => { const ici = new Set(courantes); return (ids || []).filter((id) => ici.has(id)); };
// Ce que la liste affiche en ce moment, repéré pour le vidage : articles Monsieur Cuisine (mc_id).
const idsAffiches = () => coursesMc.map((c) => c.mc_id);

// Lignes achetées retirées des recettes de la liste (fonction pure). Un repas encore à venir reste noté « acheté », même sans
// ligne ; une recette sans date, ou d'un jour passé, disparaît une fois toutes ses lignes achetées.
function retirerAchetes(envois, ids, auj) {
  return (envois || []).map((e) => {
    const lignes = (e.lignes || []).filter((l) => !ids.has(idLigneEnvoi(e, l)));
    return lignes.length === (e.lignes || []).length ? e : { ...e, lignes, achete: auj };
  }).filter((e) => (e.lignes || []).length || (e.achete && e.date && e.date >= auj));
}

// Liste commune : relue avant d'être modifiée, pour ne pas effacer ce qu'un autre téléphone vient d'y mettre.
async function relireEnvois() {
  if (!vidageTable || !envoisColonne) return;
  const { data, error } = await db.from('courses_vidages').select('*').eq('foyer_id', foyer()).maybeSingle();
  if (error) throw error;
  if (data) vidage = { vide_le: data.vide_le, mc_ids: data.mc_ids || [], envois: Array.isArray(data.envois) ? data.envois : [] };
}
async function modifierEnvois(changer) {
  await relireEnvois();
  await enregistrerVidage({ ...vidage, vide_le: vidage.vide_le || new Date().toISOString(), envois: changer(vidage.envois || []) });
}

async function enregistrerVidage(v) {
  vidage = v;
  sauverCache();
  if (!vidageTable) { store.set(`cmc:vidage:${foyer()}`, v); return; }
  const ligne = { foyer_id: foyer(), vide_le: v.vide_le, mc_ids: v.mc_ids, par: me(), updated_at: new Date().toISOString() };
  if (envoisColonne) ligne.envois = v.envois || [];
  let { error } = await db.from('courses_vidages').upsert(ligne, { onConflict: 'foyer_id' });
  if (error && envoisColonne && /envois/i.test(String(error.message || ''))) {
    envoisColonne = false;
    delete ligne.envois;
    ({ error } = await db.from('courses_vidages').upsert(ligne, { onConflict: 'foyer_id' }));
  }
  if (!envoisColonne) store.set(`cmc:envois:${foyer()}`, v.envois || []);
  if (error) { if (absente(error)) { vidageTable = false; store.set(`cmc:vidage:${foyer()}`, v); } else throw error; }
}
// Après chaque chargement : liste masquée tenue à jour, date de départ notée. La liste ne se vide jamais toute seule.
async function entretenirVidage() {
  if (!foyer() || vidageEnCours) return;
  if (!vidage.vide_le) { await enregistrerVidage({ vide_le: new Date().toISOString(), mc_ids: [], envois: vidage.envois || [] }); return; }
  const restants = masquesRestants(vidage.mc_ids || [], idsAffiches());
  if (restants.length !== (vidage.mc_ids || []).length) await enregistrerVidage({ ...vidage, mc_ids: restants });
}
// Copie d'une recette pour la liste de courses, au nombre de portions voulu. sansNom : ingrédients dont Monsieur Cuisine
// n'a pas donné le nom (à lire dans les étapes).
function envoiRecette({ ref, recette: r, titre, date = null, portions }) {
  const ing = ingredientsRecette(r || { titre }, coursesMc);
  const n = Number(portions) || portionsDefaut(r);
  const lignes = lignesPourPortions(ing.lignes, ing.source === 'courses' && !r ? 1 : facteur(r, n));
  const sansNom = (r?.ingredients || []).filter((i) => !String(i.nom || '').trim() && String(i.quantite || '').trim()).length;
  return lignes.length ? { ref, recette: r?.catalogue_id || (r?.mc_id ? `mc:${r.mc_id}` : null), titre, date, portions: n, unite: r?.unite_portion || null, lignes, sansNom } : null;
}
const envoiRepas = (p) => envoiRecette({ ref: `mc:${p.mc_id}`, recette: recetteDe(p), titre: p.titre, date: p.date, portions: p.portions });
// Repas d'une semaine avec la copie de leurs ingrédients, aux portions prévues.
// sansDetail : recettes dont Monsieur Cuisine n'a pas transmis les ingrédients.
function repasAEnvoyer(lundi) {
  const debut = isoDate(lundi), fin = isoDate(addDays(lundi, 6));
  const out = [], sansDetail = [];
  for (const p of planning.filter((x) => x.date >= debut && x.date <= fin).sort(ordreRepas)) {
    const e = envoiRepas(p);
    if (e) out.push(e); else sansDetail.push(p.titre);
  }
  return { repas: out, sansDetail };
}
// Repas encore à cuisiner : les jours passés ne sont plus ajoutés aux courses.
const aVenir = (e, auj = isoDate(new Date())) => e.date >= auj;
// Ajouter des recettes à la liste (fonction pure) : une recette déjà là est remplacée (pas de double), et un repas du planning
// prend la place de la même recette ajoutée seule.
function fusionnerEnvois(actuels, nouveaux, quand) {
  const refs = new Set(nouveaux.map((e) => e.ref));
  const planifiees = new Set(nouveaux.filter((e) => e.date && e.recette).map((e) => `rec:${e.recette}`));
  // Même recette, mêmes portions : la date d'ajout est gardée, pour rester reconnue comme déjà commandée au drive.
  const date = (e) => (actuels || []).find((a) => !a.achete && a.envoye_le && Number(a.portions) === Number(e.portions) && (a.ref === e.ref || (e.date && e.recette && a.ref === `rec:${e.recette}`)))?.envoye_le || quand;
  return [...(actuels || []).filter((e) => !refs.has(e.ref) && !planifiees.has(e.ref)), ...nouveaux.map((e) => ({ ...e, envoye_le: date(e) }))];
}
const ajouterEnvois = (nouveaux) => modifierEnvois((l) => fusionnerEnvois(l, nouveaux, new Date().toISOString()));
const avisSansNom = (n) => (n ? ` · ${n} ingrédient${n > 1 ? 's' : ''} sans nom, à lire dans les étapes` : '');
// Recette du catalogue ajoutée directement aux courses, sans passer par le planning.
async function ajouterRecetteAuxCourses(c, portions) {
  const r = recetteCatalogue(c);
  const e = envoiRecette({ ref: `rec:${c.id}`, recette: r, titre: c.titre, portions });
  if (!e) { toast('Les ingrédients de cette recette ne sont pas connus'); return false; }
  const deja = (vidage.envois || []).some((x) => x.ref === e.ref);
  await ajouterEnvois([e]);
  toast(`${deja ? 'Courses mises à jour' : 'Ajoutée aux courses'} pour ${fmtNum(e.portions)} ${e.unite || 'portions'}${avisSansNom(e.sansNom)}`);
  return true;
}
// Toute la semaine affichée vers la liste.
async function envoyerSemaine(lundi) {
  const { repas: tous, sansDetail } = repasAEnvoyer(lundi);
  await relireEnvois();
  const achetes = new Set((vidage.envois || []).filter((e) => e.achete).map((e) => e.ref));
  const avenir = tous.filter((e) => aVenir(e));
  const repas = avenir.filter((e) => !achetes.has(e.ref));
  if (avenir.length && !repas.length) { toast('Ces repas sont déjà commandés'); return; }
  if (!repas.length) { toast(sansDetail.length ? 'Les ingrédients de ces recettes ne sont pas connus' : 'Aucun repas à venir cette semaine'); return; }
  await ajouterEnvois(repas);
  toast(`${repas.length} repas ajouté${repas.length > 1 ? 's' : ''} aux courses${sansDetail.length ? ` (${sansDetail.length} sans ingrédients)` : ''}${avisSansNom(repas.reduce((n, e) => n + e.sansNom, 0))}`);
}
// Portions d'une recette déjà dans la liste (fonction pure) : ses quantités suivent. 0 : retirée.
function changerPortionsEnvoi(envois, ref, portions) {
  if (!(portions > 0)) return envois.filter((e) => e.ref !== ref);
  return envois.map((e) => (e.ref !== ref ? e : { ...e, portions, lignes: lignesPourPortions(e.lignes, portions / (Number(e.portions) || PORTIONS)) }));
}

// ---------------------------------------------------------------------------
// Planning : ajouter, modifier, retirer un repas ; Tribu l'inscrit ensuite dans Monsieur Cuisine
// ---------------------------------------------------------------------------
let minuteurPousser = null, essaisPousser = 0;
// Inscription dans Monsieur Cuisine en arrière-plan (les changements rapprochés partent ensemble).
function pousser(delai = 900) {
  clearTimeout(minuteurPousser);
  if (!lie() || state.offline) return;
  minuteurPousser = setTimeout(async () => {
    let r = null;
    try { r = await Foyer.invoke('monsieur-cuisine', { action: 'planning' }); } catch (e) { console.warn('planning Monsieur Cuisine', e); toast('Repas enregistré dans Tribu ; Monsieur Cuisine sera mis à jour plus tard'); }
    await relirePrevus().catch(() => {});
    if (r?.erreurs) toast('Monsieur Cuisine a refusé un changement : le détail est dans la fiche du repas');
    if (r?.reste && essaisPousser++ < 6) pousser(6000); else essaisPousser = 0;
    if (state.tab === 'planning' && !sheets.length) render();
  }, delai);
}
async function relirePrevus() {
  const { data, error } = await db.from(T.repas_prevus).select('*').eq('foyer_id', foyer()).gte('date', isoDate(addDays(lundiCourant(), -28))).order('date');
  if (error) throw error;
  prevus = data || [];
  await chargerCatalogue();
  refondre();
  sauverCache();
}
function exigerReseau() { if (state.offline || !navigator.onLine) throw new Error('Hors ligne : réessaie quand le réseau revient'); }
async function ecrireRepas(id, patch) {
  exigerReseau();
  const ligne = { ...patch, updated_at: new Date().toISOString() };
  const { data, error } = id ? await db.from(T.repas_prevus).update(ligne).eq('id', id).select('*').single() : await db.from(T.repas_prevus).insert(ligne).select('*').single();
  if (error) throw error;
  prevus = [...prevus.filter((x) => x.id !== data.id), data];
  refondre();
  sauverCache();
  return data;
}
// Recette du catalogue (ligne mc_catalogue) → repas du planning.
async function planifier(c, { date, moment, portions }) {
  catalogue.set(c.id, recetteCatalogue(c));
  await ecrireRepas(null, { recette_id: c.id, recette_mc_id: c.mc_id || null, titre: c.titre, image: c.image || null, duree_min: c.total_min || null, date, moment, portions });
  pousser();
}
// Modifie un repas (jour, moment, portions). Un repas venu du robot est d'abord repris dans Tribu, relié à son entrée d'origine.
async function modifierRepas(p, patch) {
  const inscrire = patch.date && patch.date !== p.date ? { etat: 'a_inscrire', erreur: null, essais: 0 } : {};
  let ligne;
  if (p.tribu) ligne = await ecrireRepas(p.tribu, { ...patch, ...inscrire });
  else {
    const r = recettes.get(Number(p.recette_mc_id));
    let recetteId = null;
    if (p.recette_mc_id) {
      const { data } = await db.from('mc_catalogue').select('*').eq('id', `mc:${p.recette_mc_id}`).maybeSingle();
      if (data) { recetteId = data.id; catalogue.set(data.id, recetteCatalogue(data)); }
    }
    ligne = await ecrireRepas(null, { recette_id: recetteId, recette_mc_id: p.recette_mc_id || null, titre: p.titre, image: imageRepas(p, r) || null, duree_min: p.duree_min || null, date: p.date, moment: 'soir',
      portions: portionsDefaut(r), mc_planning_id: String(p.mc_id), etat: 'inscrit', ...patch, ...inscrire });
  }
  if (ligne.etat === 'a_inscrire') pousser();
  const nouveau = planning.find((x) => x.tribu === ligne.id);
  // Déjà dans les courses : les quantités (et la date) suivent.
  const ancienne = `mc:${p.mc_id}`;
  if (nouveau && (vidage.envois || []).some((e) => e.ref === ancienne)) {
    const e = envoiRepas(nouveau);
    if (e) await modifierEnvois((l) => {
      const a = l.find((x) => x.ref === ancienne);
      const autres = l.filter((x) => x.ref !== ancienne);
      // Déjà commandé : on suit la date et les portions sans remettre dans la liste ce qui est acheté.
      if (a?.achete) return [...autres, { ...changerPortionsEnvoi([a], ancienne, e.portions)[0], ref: e.ref, date: e.date }];
      const garde = a && Number(a.portions) === Number(e.portions) ? a.envoye_le : null;
      return fusionnerEnvois(autres, [e], garde || new Date().toISOString());
    });
  }
  return nouveau;
}
async function retirerRepas(p) {
  if (p.tribu) {
    const l = prevus.find((x) => x.id === p.tribu);
    if (l && !l.mc_planning_id && !lie()) {
      exigerReseau();
      const { error } = await db.from(T.repas_prevus).delete().eq('id', l.id);
      if (error) throw error;
      prevus = prevus.filter((x) => x.id !== l.id);
      refondre();
    } else await ecrireRepas(p.tribu, { etat: 'a_retirer', erreur: null, essais: 0 });
  } else await ecrireRepas(null, { recette_mc_id: p.recette_mc_id || null, titre: p.titre, date: p.date, moment: 'soir', mc_planning_id: String(p.mc_id), etat: 'a_retirer' });
  pousser();
  const ref = `mc:${p.mc_id}`;
  const dansCourses = (vidage.envois || []).some((e) => e.ref === ref);
  if (dansCourses) await modifierEnvois((l) => l.filter((e) => e.ref !== ref));
  toast(dansCourses ? 'Repas retiré du planning et des courses' : 'Repas retiré du planning');
}
// État de la semaine affichée : combien de repas à venir, combien déjà dans les courses aux bonnes portions.
function etatEnvoi(lundi) {
  const repas = repasAEnvoyer(lundi).repas.filter((e) => aVenir(e));
  const deja = new Map((vidage.envois || []).map((e) => [e.ref, e]));
  return { total: repas.length, achetes: repas.filter((e) => deja.get(e.ref)?.achete).length,
    envoyes: repas.filter((e) => { const d = deja.get(e.ref); return d && (d.achete || d.portions == null || Number(d.portions) === e.portions); }).length };
}
function carteEnvoi() {
  const e = etatEnvoi(state.week);
  if (!e.total) return '';
  const tout = e.envoyes === e.total;
  const commandes = e.achetes ? ` · ${e.achetes} déjà commandé${e.achetes > 1 ? 's' : ''}` : '';
  if (e.achetes === e.total) return `<section class="card cmc-envoi"><div class="grow"><b>${e.total} repas à venir</b><div class="muted small">Courses déjà commandées</div></div></section>`;
  return `<section class="card cmc-envoi"><div class="grow"><b>${e.total} repas à venir</b><div class="muted small">${tout ? (e.achetes ? 'Tous prévus dans les courses' : 'Tous dans la liste de courses') : e.envoyes > e.achetes ? `${e.envoyes - e.achetes} déjà dans la liste de courses` : 'Pas encore dans la liste de courses'}${commandes}</div></div>
    <button class="btn small ${tout ? '' : 'primary'}" data-act="cmc-envoyer">${ICON.cart} ${tout ? 'Remettre à jour' : 'Ajouter la semaine aux courses'}</button></section>`;
}

// Modification d'article remise à zéro ; seule la correction de rayon est gardée.
const MODIF_VIDE = { nom: null, quantite: null, unite: null, precision: null, masque: false, forcer: false, coche: false, coche_le: null, coche_par: null };
// Vider : articles Monsieur Cuisine du moment masqués, ajouts à la main supprimés, modifications des articles et
// « j'en ai déjà » de la semaine effacés. Restent : les corrections de rayon et les produits de base toujours à la maison.
async function viderListe() {
  if (vidageEnCours) return;
  vidageEnCours = true;
  try {
    await enregistrerVidage({ vide_le: new Date().toISOString(), mc_ids: idsAffiches(), envois: [] });
    for (const x of ajouts) await Sync.supprimer(T.extras, x.id);
    const ids = new Set(ajouts.map((x) => x.id));
    ajouts = [];
    state.extras = state.extras.filter((x) => !ids.has(x.id));
    // Nouvelle semaine : les modifications des articles repartent à zéro (quantité, nom, précision, masqué, « racheter »,
    // coches). Seule la correction de rayon est gardée : c'est une préférence durable.
    if (modifsDispo) for (const [cle, m] of Object.entries(modifs)) {
      if (m.coche || m.forcer || m.masque || m.nom || m.quantite || m.unite || m.precision) {
        await ecrireModif(cle, { ...MODIF_VIDE });
      }
    }
    // « J'en ai déjà » vaut pour une semaine ; les produits de base toujours à la maison (sel, poivre, huile…) restent.
    for (const pl of state.placards.filter((x) => x.type === 'stock')) await Data.deletePlacard(pl.id);
    oublierDrive();
    sauverCache();
  } finally { vidageEnCours = false; }
}
// Retirer seulement certaines lignes (ids : Set de repères) : commande au drive validée, ou articles cochés en magasin.
async function retirerLignes(ids) {
  if (vidageEnCours) return;
  vidageEnCours = true;
  try {
    exigerReseau();
    await relireEnvois();
    const avant = lignesCourses();
    const parties = avant.filter((l) => ids.has(l.id));
    const restent = new Set(avant.filter((l) => !ids.has(l.id)).map((l) => analyserLigne(l).cle));
    await enregistrerVidage({ vide_le: new Date().toISOString(), mc_ids: [...new Set([...(vidage.mc_ids || []), ...coursesMc.map((c) => c.mc_id).filter((id) => ids.has(`mc:${id}`))])],
      envois: retirerAchetes(vidage.envois, ids, isoDate(new Date())) });
    const partis = new Set(parties.map((l) => l.ajoutId).filter(Boolean));
    for (const id of partis) await Sync.supprimer(T.extras, id);
    ajouts = ajouts.filter((x) => !partis.has(x.id));
    state.extras = state.extras.filter((x) => !partis.has(x.id));
    // Quantité changée à la main et coche : elles valaient pour ce qui vient d'être acheté, sauf la préférence de rayon.
    if (modifsDispo) for (const cle of new Set(parties.map((l) => analyserLigne(l).cle))) {
      const m = modifs[cle];
      if (m && (m.coche || m.quantite || m.unite || (!restent.has(cle) && (m.forcer || m.masque || m.nom || m.precision)))) await ecrireModif(cle, { ...MODIF_VIDE });
    }
    sauverCache();
  } finally { vidageEnCours = false; }
}

// ---------------------------------------------------------------------------
// Après le drive : retirer de la liste ce qui a été commandé, seulement quand l'utilisateur le confirme
// ---------------------------------------------------------------------------
// Envoi en attente de confirmation, gardé sur l'appareil qui a rempli le panier :
// { le, magasins: [nom], lignes: [repères envoyés], autres: [repères des lignes sans achat : placard, masqués, cochés, matériel] }.
const cleDrive = () => `cmc:drive:${foyer()}`;
const oublierDrive = () => store.set(cleDrive(), null);
// Ajoute un panier à l'envoi en attente (fonction pure). cles : articles envoyés ; aAcheter : tous les articles encore à acheter.
function noterDrive(attente, { magasin, cles, aAcheter, lignes, quand }) {
  const envoyes = new Set(cles), restants = new Set(aAcheter);
  const cle = (l) => analyserLigne(l).cle;
  const union = (a, b) => [...new Set([...(a || []), ...b])];
  return { le: quand, magasins: union(attente?.magasins, [magasin]), lignes: union(attente?.lignes, lignes.filter((l) => envoyes.has(cle(l))).map((l) => l.id)),
    autres: union(attente?.autres, lignes.filter((l) => !restants.has(cle(l))).map((l) => l.id)) };
}
// Ce qu'il y a à retirer maintenant (fonction pure). garder : articles à laisser (manquants au drive).
// Une ligne d'un article redevenu à acheter depuis (« Le racheter ») reste, comme tout ce qui a été ajouté après l'envoi.
function lignesCommandees(attente, lignes, aAcheter, garder = new Set()) {
  const envoyees = new Set(attente?.lignes || []), autres = new Set(attente?.autres || []), restants = new Set(aAcheter);
  return new Set(lignes.filter((l) => { const c = analyserLigne(l).cle; return !garder.has(c) && (envoyees.has(l.id) || (autres.has(l.id) && !restants.has(c))); }).map((l) => l.id));
}
const articlesAAcheter = (l = listeActuelle()) => l.rayons.flatMap((r) => r.articles).filter((a) => !a.coche);
function envoyeAuDrive(magasin, articles) {
  store.set(cleDrive(), noterDrive(store.get(cleDrive(), null), { magasin, cles: articles.map((a) => a.cle), aAcheter: articlesAAcheter().map((a) => a.cle), lignes: lignesCourses(), quand: new Date().toISOString() }));
  // De retour dans Tribu, la question « Commande validée ? » est visible en haut de la liste.
  setTimeout(() => { closeSheet(); if (state.tab === 'courses') { render(); window.scrollTo(0, 0); } }, 400);
}
// Articles commandés encore dans la liste ; null si aucun envoi en attente.
function driveEnAttente(liste) {
  const attente = store.get(cleDrive(), null);
  if (!attente) return null;
  const ids = new Set(attente.lignes);
  const cles = new Set(lignesCourses().filter((l) => ids.has(l.id)).map((l) => analyserLigne(l).cle));
  const articles = [...liste.rayons, ...liste.finis].flatMap((r) => r.articles).filter((a) => cles.has(a.cle));
  if (!articles.length) return null;
  return { attente, articles, reste: articlesAAcheter(liste).filter((a) => !cles.has(a.cle)).length };
}
const nArticles = (n) => `${n} article${n > 1 ? 's' : ''}`;
function carteDrive(liste) {
  const d = driveEnAttente(liste);
  if (!d) return '';
  const jour = new Date(d.attente.le).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  return `<section class="card cmc-drive" data-cmc-drive><b>Commande validée ?</b>
    <p class="muted small">${nArticles(d.articles.length)} envoyé${d.articles.length > 1 ? 's' : ''} vers ${esc(d.attente.magasins.join(' et '))} le ${esc(jour)}.${d.reste ? ` ${nArticles(d.reste)} pas encore commandé${d.reste > 1 ? 's' : ''}.` : ''}</p>
    <div class="cmc-actions"><button class="btn small primary" data-act="cmc-drive-valider">${ICON.check} Oui, retirer de la liste</button>
      <button class="btn small" data-act="cmc-drive-oublier">Je n'ai pas commandé</button></div></section>`;
}
function validerDrive() {
  const d = driveEnAttente(listeActuelle());
  if (!d) { render(); return; }
  const el = openSheet(`${sheetHead('Retirer ce qui est commandé')}
    <p class="muted small" style="margin-top:0">Décoche ce qui manquait au drive : ces articles resteront dans la liste. Ce que tu as ajouté depuis l'envoi reste aussi.</p>
    <form><div class="pu-liste">${d.articles.map((a) => `<label class="pu-ligne cmc-drive-ligne"><input type="checkbox" value="${esc(a.cle)}" checked><span class="grow">${esc(a.nom)}${a.quantite ? ` <span class="muted small">${esc(a.quantite)}</span>` : ''}</span></label>`).join('')}</div>
    <button class="btn primary block" style="margin-top:12px"></button></form>`);
  const form = $('form', el), ok = $('.btn.primary', form);
  const retenus = () => [...form.querySelectorAll('input:checked')].length;
  const dire = () => { ok.textContent = retenus() ? `Retirer ${nArticles(retenus())}` : 'Rien à retirer'; ok.disabled = !retenus(); };
  dire();
  form.addEventListener('change', dire);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    ok.disabled = true;
    const garder = new Set([...form.querySelectorAll('input:not(:checked)')].map((i) => i.value));
    const n = retenus();
    try {
      await retirerLignes(lignesCommandees(d.attente, lignesCourses(), articlesAAcheter().map((a) => a.cle).filter((c) => !d.articles.some((a) => a.cle === c)), garder));
      oublierDrive();
      closeSheet();
      toast(`${nArticles(n)} retiré${n > 1 ? 's' : ''} de la liste`);
    } catch (err) { fail(err); dire(); }
    render();
  });
}

const listeActuelle = () => construireListe(lignesCourses(), { modifs, placard: (k) => inPlacard(k), maintenant: new Date() });
const trouverArticle = (liste, cle) => [...liste.rayons, ...liste.finis].flatMap((r) => r.articles).concat(liste.placard, liste.masques).find((a) => a.cle === cle);

async function ecrireModif(cle, patch) {
  if (!modifsDispo) { toast('Modifications partagées pas encore activées : migration 2026-11-16_cuisine-mc.sql à appliquer'); throw new Error('courses_modifs absente'); }
  const avant = modifs[cle] || null;
  const ligne = { ...(avant || {}), cle, ...patch, updated_at: new Date().toISOString() };
  modifs[cle] = ligne;
  sauverCache();
  try {
    modifs[cle] = await Sync.upsert(T.courses_modifs, ligne, { onConflict: 'foyer_id,cle' });
    sauverCache();
    return modifs[cle];
  } catch (e) {
    if (avant) modifs[cle] = avant; else delete modifs[cle];
    sauverCache();
    throw e;
  }
}
// Ajout à la main (formulaire, bouton « + ») : table courses_ajouts du cœur, semaine en cours.
async function ajouterArticle(nom, qte = '') {
  const name = majuscule(String(nom).trim());
  const row = await Sync.upsert(T.extras, { week: isoDate(lundiCourant()), name, qty: qte || null, aisle: guessAisle(name), checked: false });
  if (!ajouts.some((x) => x.id === row.id)) ajouts.push(row);
  if (row.week === isoDate(state.week) && !state.extras.some((x) => x.id === row.id)) state.extras.push(row);
  sauverCache();
  return row;
}

// ---------------------------------------------------------------------------
// Rendu : liaison
// ---------------------------------------------------------------------------
const ICO_SYNC = I('<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>');
// État de la liaison → { etat, texte (HTML), jamais } ; jamais : rien n'a encore été reçu du robot.
function etatLiaison(l, donnees, ilYaTxt = ilYa) {
  const etat = !l ? 'attente' : l.statut;
  const actif = !!l && ['ok', 'erreur'].includes(l.statut);
  const jamais = !donnees && !l?.derniere_synchro;
  let texte;
  if (actif && l.derniere_synchro) texte = `Synchronisé ${esc(ilYaTxt(l.derniere_synchro))}${l.statut === 'erreur' ? ' · <span class="cmc-alerte">dernière synchro en échec</span>' : ''}`;
  else if (actif) texte = 'Relié · en attente de la première synchronisation';
  else if (jamais) texte = 'Pas encore relié : la liste et le planning arriveront après la première synchronisation.';
  else if (etat === 'deconnecte') texte = '<span class="cmc-alerte">Liaison à refaire</span> · dernières données conservées';
  else texte = 'Liaison coupée · dernières données conservées';
  return { etat: jamais && !actif ? 'attente' : etat, texte, jamais };
}
function carteLiaison() {
  const { etat, texte, jamais } = etatLiaison(liaison, planning.length > 0 || coursesMc.length > 0 || recettes.size > 0);
  return `<div class="cmc-liaison card"><span class="cmc-pastille" data-etat="${esc(etat)}" aria-hidden="true"></span>
    <div class="grow"><b>Monsieur Cuisine</b><div class="muted small">${texte}</div></div>
    ${lie() ? `<button class="btn small" data-act="cmc-synchro" aria-label="Synchroniser maintenant">${ICO_SYNC}<span>Synchroniser</span></button>` : ''}
    ${jamais && !lie() ? '<button class="btn small" data-act="mc-sheet">Comment relier ?</button>' : `<button class="icon-btn" data-act="mc-sheet" aria-label="État de la liaison Monsieur Cuisine">${ICON.info}</button>`}</div>`;
}
// ---------------------------------------------------------------------------
// Rendu : Repas (semaine Monsieur Cuisine)
// ---------------------------------------------------------------------------
const imageRepas = (p, r) => safeUrl(p.image || r?.image || p.data?.recipe?.thumbnail?.landscape || '');
function carteRepas(p) {
  const r = recetteDe(p);
  const img = imageRepas(p, r);
  const duree = Number(p.duree_min || r?.duree_min) || 0;
  const portions = p.portions || portionsDefaut(r);
  const meta = `${duree ? `${ICON.clock}<span>${duree} min</span>` : ''}<span>${fmtNum(portions)} ${esc(r?.unite_portion || 'portions')}</span>
    ${p.etat === 'a_inscrire' && lie() ? '<span class="cmc-etat">Envoi vers Monsieur Cuisine…</span>' : p.etat === 'erreur' ? '<span class="cmc-alerte">Pas dans Monsieur Cuisine</span>' : ''}`;
  return `<button class="cmc-repas" data-act="cmc-recette" data-id="${esc(p.mc_id)}">
    ${img ? `<img class="cmc-vignette" src="${esc(img)}" alt="" loading="lazy">` : `<span class="cmc-vignette">${ICON.chef}</span>`}
    <span class="grow"><b class="cmc-repas-titre">${esc(p.titre)}</b><span class="cmc-meta">${meta}</span></span>${ICON.next}</button>`;
}
const peutPlanifier = () => prevusDispo && !!Modules.get('recettes-mc')?.visible?.();
function renduMoment(liste, iso, moment, ajout) {
  const repas = liste.filter((p) => p.moment === moment);
  if (!repas.length && !ajout) return '';
  return `<div class="cmc-moment"><span class="cmc-moment-nom">${MOMENTS[moment]}</span><div class="grow">${repas.map(carteRepas).join('')}
    ${ajout ? `<button class="cmc-ajouter ${repas.length ? 'cmc-ajouter-petit' : ''}" data-act="cmc-choisir" data-date="${iso}" data-moment="${moment}" aria-label="Ajouter un repas ${moment === 'midi' ? 'le midi' : 'le soir'}">${ICON.plus}<span>${repas.length ? 'Autre recette' : 'Choisir une recette'}</span></button>` : ''}</div></div>`;
}
function renduRepas() {
  const jours = repasDeLaSemaine(planning, state.week);
  const auj = isoDate(new Date());
  const vide = jours.every((j) => !j.length);
  const planif = peutPlanifier();
  const html = jours.map((liste, i) => {
    const date = addDays(state.week, i);
    const iso = isoDate(date);
    const ajout = planif && iso >= auj;
    const sansMoment = liste.filter((p) => !p.moment);
    return `<section class="cmc-jour ${iso === auj ? 'cmc-auj' : ''} ${liste.length ? '' : 'cmc-jour-vide'}">
      <h3><span>${DAYS[i]} <span class="muted">${esc(fmtDay(date))}</span></span>${iso === auj ? '<span class="cmc-badge">Aujourd\'hui</span>' : ''}</h3>
      ${sansMoment.map(carteRepas).join('')}${renduMoment(liste, iso, 'midi', ajout)}${renduMoment(liste, iso, 'soir', ajout)}
      ${liste.length || ajout ? '' : '<p class="muted small">Rien de prévu</p>'}</section>`;
  }).join('');
  return `${weekNav()}${carteEnvoi()}
    ${vide && !planif ? `<div class="empty">${ICON.chef}<p>Rien de prévu cette semaine.</p></div>` : `<div class="cmc-semaine">${html}</div>`}
    ${carteLiaison()}${carteReglages()}`;
}
function carteReglages() {
  return `<section class="card cmc-reglages"><h3>Planning et Monsieur Cuisine</h3>
    <p class="muted small">Les repas choisis ici sont aussi inscrits dans le planning Monsieur Cuisine, au bon jour. Midi, soir et portions restent dans Tribu : le robot guide toujours avec les quantités d'origine de la recette. Un repas planifié depuis le robot apparaît ici à la synchronisation suivante.</p></section>`;
}
// Feuille d'une recette : portions, ingrédients, étapes.
const htmlPortions = (n, unite) => `<div class="cmc-portions"><span class="grow"><b>${fmtNum(n)}</b> ${esc(unite || 'portions')}</span>
  <button class="icon-btn" data-x="moins" aria-label="Une portion de moins">−</button><button class="icon-btn" data-x="plus" aria-label="Une portion de plus">${ICON.plus}</button></div>`;
// Quantité d'un ingrédient au nombre de portions affiché (« 1 1/2 » c. à s. pour 4 → « 0,75 » pour 2).
function quantitePour(l, f) {
  const v = lireNombre(l.quantite);
  return [v == null ? String(l.quantite || '') : fmtNum(Math.round(v * f * 100) / 100), uniteLisible(l.unite)].filter(Boolean).join(' ');
}
function ouvrirRecette(id) {
  let p = planning.find((x) => String(x.mc_id) === String(id));
  const r = p ? recetteDe(p) : recettes.get(Number(id));
  const titre = p?.titre || r?.titre || 'Recette';
  let portions = Number(p?.portions) || portionsDefaut(r);
  const ing = ingredientsRecette(r || { titre }, coursesMc);
  const sansNom = (r?.ingredients || []).filter((i) => !String(i.nom || '').trim() && String(i.quantite || '').trim()).length;
  const url = safeUrl(p?.data?.recipe?.url || r?.url || '');
  const img = imageRepas(p || {}, r);
  const el = openSheet('<div data-cmc-recette></div>', { full: true });
  const modifiable = () => !!p && prevusDispo;
  const dessiner = () => {
    const f = ing.source === 'courses' && !r ? 1 : facteur(r, portions);
    const groupes = new Map();
    for (const l of ing.lignes) { if (!groupes.has(l.groupe)) groupes.set(l.groupe, []); groupes.get(l.groupe).push(l); }
    const ligneIng = (l) => `<li${estMateriel(l.nom) ? ' class="muted"' : ''}><span class="cmc-q">${esc(quantitePour(l, f))}</span>${esc(nettoyerNom(l.nom) || l.nom)}</li>`;
    const etapes = etapesLisibles(r?.etapes);
    const robot = r?.etapesRobot?.length ? Modules.get('recettes-mc')?.expose?.htmlEtapes?.(r.etapesRobot) || '' : '';
    const envoye = p && (vidage.envois || []).find((e) => e.ref === `mc:${p.mc_id}`);
    $('[data-cmc-recette]', el).innerHTML = `
      <div class="sheet-head"><button class="icon-btn" data-act="close-sheet" aria-label="Retour">${ICON.back}</button><h2>${esc(titre)}</h2></div>
      ${img ? `<img class="detail-cover" src="${esc(img)}" alt="" referrerpolicy="no-referrer">` : ''}
      <div class="meta cmc-recette-meta">${r?.duree_min ? `<span>${ICON.clock} ${r.duree_min} min</span>` : ''}${r?.preparation_min ? `<span>Prépa ${r.preparation_min} min</span>` : ''}</div>
      ${modifiable() ? `<div class="cmc-quand"><label class="field"><span>Jour</span><input class="input" type="date" data-x="date" value="${esc(p.date)}" required></label>
        <div class="field"><span>Repas</span><div class="seg seg2">${Object.entries(MOMENTS).map(([k, l]) => `<button type="button" data-x="moment" data-v="${k}" aria-pressed="${p.moment === k}">${l}</button>`).join('')}</div></div></div>` : p ? `<p class="muted small">${esc(fmtDay(isoToDate(p.date)))}</p>` : ''}
      ${p?.etat === 'erreur' ? `<p class="small cmc-alerte">Monsieur Cuisine : ${esc(p.erreur || 'ajout refusé')}</p><button class="btn small" data-x="reessayer">Réessayer</button>` : ''}
      ${htmlPortions(portions, r?.unite_portion)}
      <h3>Ingrédients</h3>
      ${ing.lignes.length ? [...groupes.entries()].map(([g, l]) => `${g ? `<div class="cmc-groupe">${esc(majuscule(g.toLowerCase()))}</div>` : ''}<ul class="cmc-ings">${l.map(ligneIng).join('')}</ul>`).join('')
        : '<p class="muted small">Les ingrédients de cette recette ne sont pas connus.</p>'}
      ${sansNom ? `<p class="muted small">${sansNom} ingrédient${sansNom > 1 ? 's' : ''} sans nom chez Monsieur Cuisine : à lire dans les étapes.</p>` : ''}
      ${ing.source === 'courses' ? '<p class="muted small">Ingrédients repris de la liste de courses Monsieur Cuisine.</p>' : ''}
      ${robot || etapes.length ? `<h3>Étapes</h3>${Number(r?.portions) && portions !== Number(r.portions) ? `<p class="muted small">Les étapes et le robot gardent les quantités d'origine, pour ${fmtNum(r.portions)} ${esc(r.unite_portion || 'portions')}.</p>` : ''}${robot || `<ol class="cmc-etapes">${etapes.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`}` : ''}
      ${url ? `<a class="btn block" href="${esc(url)}" target="_blank" rel="noopener">${ICON.ext} Voir la recette d'origine</a>` : ''}
      ${p ? `<div class="cmc-bas">${ing.lignes.length ? `<button class="btn primary block" data-x="courses">${ICON.cart} ${envoye?.achete ? 'Déjà commandé · ajouter à nouveau' : envoye ? 'Dans les courses · remettre à jour' : 'Ajouter aux courses'}</button>` : ''}
        ${modifiable() ? `<button class="btn block" data-x="retirer">${ICON.trash} Retirer du planning</button>` : ''}</div>` : ''}`;
  };
  dessiner();
  let attente = null;
  const enregistrer = async (patch) => {
    try { p = (await modifierRepas(p, patch)) || p; } catch (e) { fail(e); }
    dessiner();
    render();
  };
  const vider = async () => { if (!attente) return; clearTimeout(attente); attente = null; await enregistrer({ portions }); };
  const changer = (n) => {
    portions = Math.max(1, Math.min(50, n));
    dessiner();
    if (!modifiable()) return;
    clearTimeout(attente);
    attente = setTimeout(vider, 700);
  };
  el.addEventListener('change', (e) => { if (e.target.dataset?.x === 'date' && e.target.value) vider().then(() => enregistrer({ date: e.target.value })); });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const x = b.dataset.x;
    if (x === 'moins') changer(portions - 1);
    if (x === 'plus') changer(portions + 1);
    if (x === 'moment') { await vider(); await enregistrer({ moment: b.dataset.v }); }
    if (x === 'reessayer') { try { await ecrireRepas(p.tribu, { etat: 'a_inscrire', erreur: null, essais: 0 }); p = planning.find((y) => y.tribu === p.tribu) || p; pousser(0); dessiner(); } catch (err) { fail(err); } }
    if (x === 'courses') {
      b.disabled = true;
      await vider();
      try { const env = envoiRecette({ ref: `mc:${p.mc_id}`, recette: r, titre, date: p.date, portions }); if (env) { await ajouterEnvois([env]); toast(`Ajouté aux courses pour ${fmtNum(portions)} ${r?.unite_portion || 'portions'}${avisSansNom(env.sansNom)}`); } } catch (err) { fail(err); }
      dessiner(); render();
    }
    if (x === 'retirer') {
      clearTimeout(attente); attente = null;
      b.disabled = true;
      try { await retirerRepas(p); closeSheet(); } catch (err) { b.disabled = false; fail(err); }
      render();
    }
  });
}

// ---------------------------------------------------------------------------
// Rendu : Courses
// ---------------------------------------------------------------------------
const ICO_CASE = I('<path d="M20 6 9 17l-5-5"/>');
function ligneArticle(a) {
  const detail = [a.precision ? `<span class="cmc-prec">${esc(a.precision)}</span>` : '', a.recettes.length ? esc(a.recettes.join(', ')) : a.sources.includes('ajout') ? 'Ajouté à la main' : '']
    .filter(Boolean).join(' · ');
  return `<div class="cmc-art ${a.coche ? 'cmc-fait' : ''}">
    <button class="cmc-cocher" data-act="cmc-cocher" data-cle="${esc(a.cle)}" aria-pressed="${a.coche}" aria-label="${esc(a.nom)}${a.quantite ? `, ${esc(a.quantite)}` : ''}">
      <span class="cmc-case">${ICO_CASE}</span>
      <span class="cmc-art-txt"><span class="cmc-art-nom">${esc(a.nom)}${a.quantite ? ` <span class="cmc-qte">${esc(a.quantite)}</span>` : ''}${a.modifie ? ' <span class="cmc-modifie">modifié</span>' : ''}</span>
      ${detail ? `<span class="cmc-art-detail">${detail}</span>` : ''}</span></button>
    <button class="icon-btn cmc-art-menu" data-act="cmc-modifier" data-cle="${esc(a.cle)}" aria-label="Modifier « ${esc(a.nom)} »">${ICON.dots}</button></div>`;
}
const blocRayon = (r) => `<section class="cmc-rayon"><h3 class="cmc-rayon-titre"><span class="grow">${esc(r.nom)}</span><span class="cmc-compte">${r.restants ? `${r.restants} à prendre` : 'fait'}</span></h3>
  ${r.articles.map(ligneArticle).join('')}</section>`;
function renduCourses() {
  const l = listeActuelle();
  const pct = l.total ? Math.round((l.coches / l.total) * 100) : 0;
  const form = `<form class="card cmc-ajout" data-form="cmc-ajout">
    <input class="input" name="xname" placeholder="Ajouter un article (lessive, café…)" aria-label="Article à ajouter" required autocomplete="off" maxlength="80">
    <input class="input cmc-ajout-qte" name="xqty" placeholder="Qté" aria-label="Quantité" maxlength="20">
    <button class="icon-btn cmc-ajout-ok" aria-label="Ajouter l'article">${ICON.plus}</button></form>`;
  const entete = `<section class="card cmc-magasin">
    <div class="row"><div class="grow"><div class="muted small">${l.courant ? 'Rayon en cours' : l.total ? 'Tout est dans le caddie' : 'Liste vide'}</div><b class="cmc-courant">${esc(l.courant || (l.total ? 'Bravo !' : '—'))}</b></div>
      <div class="cmc-progres-txt"><b>${l.coches}</b>/${l.total}</div></div>
    <div class="cmc-progres" role="progressbar" aria-valuemin="0" aria-valuemax="${l.total}" aria-valuenow="${l.coches}" aria-label="Articles dans le caddie"><span style="width:${pct}%"></span></div>
    <div class="cmc-actions">
      <button class="btn small primary" data-act="cmc-paniers">${ICON.cart} Paniers drive</button>
      <button class="btn small" data-act="cmc-copier">${ICON.copy} Copier</button>
      <button class="btn small" data-act="cmc-partager">${ICON.share} Partager</button>
      ${l.coches ? `<button class="btn small primary" data-act="cmc-terminer">${ICON.check} Terminer</button>` : ''}
      ${l.total || l.placard.length ? `<button class="btn small" data-act="cmc-vider">${ICON.trash} Vider la liste</button>` : ''}</div>
    <p class="muted small cmc-note">La liste ne se vide jamais toute seule : après ton drive, Tribu te propose de retirer ce que tu as commandé.</p></section>`;
  const finis = l.finis.length ? `<details class="cmc-plie" ${l.rayons.length ? '' : 'open'}><summary>Rayons terminés (${l.finis.length})</summary>${l.finis.map(blocRayon).join('')}</details>` : '';
  const placard = l.placard.length ? `<details class="cmc-plie"><summary>Déjà au placard (${l.placard.length})</summary>
    ${l.placard.map((a) => `<div class="cmc-mini"><span class="grow">${esc(a.nom)}${a.quantite ? ` <span class="muted small">${esc(a.quantite)}</span>` : ''}<span class="muted small"> · ${a.placard.type === 'basique' ? 'basique' : 'en stock'}</span></span>
      <button class="btn small" data-act="cmc-forcer" data-cle="${esc(a.cle)}">Le racheter</button></div>`).join('')}</details>` : '';
  const masques = l.masques.length ? `<details class="cmc-plie"><summary>Articles masqués (${l.masques.length})</summary>
    ${l.masques.map((a) => `<div class="cmc-mini"><span class="grow">${esc(a.nom)}</span><button class="btn small" data-act="cmc-reafficher" data-cle="${esc(a.cle)}">Réafficher</button></div>`).join('')}</details>` : '';
  const env = (vidage.envois || []).filter((e) => (e.lignes || []).length);
  const recettesListe = env.length ? `<details class="cmc-plie" data-cmc-recettes><summary>Recettes dans la liste (${env.length})</summary>
    ${[...env].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).map((e) => `<div class="cmc-mini cmc-mini-recette"><span class="grow">${esc(e.titre)}<span class="muted small">${e.date ? ` · ${esc(fmtDay(isoToDate(e.date)))}` : ''}</span></span>
      ${e.portions ? `<span class="cmc-pas"><button class="icon-btn" data-act="cmc-env-portions" data-ref="${esc(e.ref)}" data-pas="-1" aria-label="Une portion de moins pour ${esc(e.titre)}" ${e.portions <= 1 ? 'disabled' : ''}>−</button><b aria-label="${fmtNum(e.portions)} portions">${fmtNum(e.portions)}</b><button class="icon-btn" data-act="cmc-env-portions" data-ref="${esc(e.ref)}" data-pas="1" aria-label="Une portion de plus pour ${esc(e.titre)}">+</button></span>` : ''}
      <button class="icon-btn" data-act="cmc-env-retirer" data-ref="${esc(e.ref)}" aria-label="Retirer ${esc(e.titre)} des courses">${ICON.close}</button></div>`).join('')}</details>` : '';
  // Articles encore dans la liste Lidl mais mis de côté par le dernier vidage : visibles, et remis d'une touche.
  const masquesVidage = new Set(vidage.mc_ids || []);
  const retires = coursesMc.filter((c) => masquesVidage.has(c.mc_id));
  const dateVidage = vidage.vide_le ? new Date(vidage.vide_le).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  const retiresHtml = retires.length ? `<details class="cmc-plie" data-cmc-retires><summary>Retirés par le vidage${dateVidage ? ` du ${esc(dateVidage)}` : ''} (${retires.length})</summary>
    <p class="muted small cmc-note">Ces articles sont encore dans ta liste de courses Monsieur Cuisine (Lidl). Tribu les a mis de côté en vidant la liste : retire-les aussi dans l'appli Monsieur Cuisine, ou remets-les ici.</p>
    ${retires.map((c) => `<div class="cmc-mini"><span class="grow">${esc(c.nom)}${c.quantite ? ` <span class="muted small">${esc([c.quantite, c.unite].filter(Boolean).join(' '))}</span>` : ''}${c.recette ? `<span class="muted small"> · ${esc(c.recette)}</span>` : ''}</span>
      <button class="btn small" data-act="cmc-remettre" data-id="${esc(c.mc_id)}">Remettre</button></div>`).join('')}
    ${retires.length > 1 ? '<button class="btn small block" data-act="cmc-remettre" data-id="*">Tout remettre dans la liste</button>' : ''}</details>` : '';
  const materiel = l.materiel.length ? `<p class="muted small cmc-note">Matériel retiré de la liste : ${esc(l.materiel.join(', '))}.</p>` : '';
  const corps = l.total ? l.rayons.map(blocRayon).join('') + finis
    : `<div class="empty">${ICON.cart}<p>Aucun article à acheter.</p><p class="small">Ajoute une recette depuis « Recettes » ou « Repas », ou un article ci-dessus.</p></div>`;
  return `${carteLiaison()}${carteDrive(l)}${form}${entete}${recettesListe}${corps}${placard}${retiresHtml}${masques}${materiel}
    ${modifsDispo ? '' : '<p class="muted small cmc-note">Cochage partagé et modifications : migration 2026-11-16_cuisine-mc.sql à appliquer.</p>'}`;
}
const UNITES_CHOIX = ['', 'g', 'kg', 'ml', 'cl', 'l', 'pièce', 'c. à s.', 'c. à c.', 'pincée', 'gousse', 'botte', 'sachet', 'boîte', 'pot', 'tranche', 'barquette', 'paquet', 'filet'];
// Feuille de modification d'un article (nom, quantité, unité, précision, rayon, masquer, j'en ai, Courses U).
function modifierArticle(cle) {
  const a = trouverArticle(listeActuelle(), cle);
  if (!a) return;
  const m = modifs[cle] || {};
  const d = m.quantite ? { v: m.quantite, unite: m.unite || '' } : { v: '', unite: '' };
  const lien = state.links[cle];
  const el = openSheet(`${sheetHead(a.nom)}
    <form class="stack" data-form="cmc-modif">
      <label class="field"><span>Nom</span><input class="input" name="nom" value="${esc(m.nom || '')}" placeholder="${esc(a.modif?.nom ? '' : a.nom)}" maxlength="80"></label>
      <div class="cmc-grille2"><label class="field"><span>Quantité</span><input class="input" name="quantite" value="${esc(d.v)}" placeholder="${esc(a.origine || 'à volonté')}" maxlength="20" inputmode="decimal"></label>
        <label class="field"><span>Unité</span><select class="input" name="unite">${[...new Set([...UNITES_CHOIX, d.unite])].map((u) => `<option value="${esc(u)}" ${u === d.unite ? 'selected' : ''}>${esc(u || '—')}</option>`).join('')}</select></label></div>
      <label class="field"><span>Précision</span><input class="input" name="precision" value="${esc(m.precision || '')}" placeholder="bio, marque, calibre…" maxlength="60"></label>
      <label class="field"><span>Rayon</span><select class="input" name="rayon"><option value="">Automatique (${esc(rayonDe(a.nom, a.categories[0]))})</option>${RAYONS.map((r) => `<option ${r === m.rayon ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
      ${a.recettes.length ? `<p class="muted small">Pour : ${esc(a.recettes.join(', '))}${a.origine ? ` · quantité d'origine ${esc(a.origine)}` : ''}</p>` : ''}
      <button class="btn primary block">Enregistrer</button>
    </form>
    <div class="cmc-feuille-actions">
      ${a.modifie ? '<button class="btn block" data-x="origine">Revenir à l\'article d\'origine</button>' : ''}
      <button class="btn block" data-x="placard">${ICON.check} J'en ai déjà</button>
      <button class="btn block" data-x="masquer">Masquer de la liste</button>
      <div class="cmc-grille2"><a class="btn" href="${esc(lien?.url ? safeUrl(lien.url) : cuSearch(a.nom))}" target="_blank" rel="noopener">${lien ? 'Produit U' : `${ICON.search} Courses U`}</a>
        <button class="btn" data-x="lien">${ICON.link} Mémoriser</button></div>
      ${a.ajoutIds.length ? '<button class="btn danger block" data-x="supprimer">Supprimer l\'article ajouté</button>' : ''}
    </div>`);
  $('form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const val = (k) => f[k].value.trim() || null;
    try {
      await ecrireModif(cle, { nom: val('nom'), quantite: val('quantite'), unite: val('quantite') ? val('unite') : null, precision: val('precision'), rayon: val('rayon') });
      closeSheet(); render(); toast('Article modifié');
    } catch (err) { if (modifsDispo) fail(err); }
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    try {
      if (b.dataset.x === 'origine') { await ecrireModif(cle, { nom: null, quantite: null, unite: null, precision: null, rayon: null }); toast('Article d\'origine rétabli'); }
      if (b.dataset.x === 'masquer') { await ecrireModif(cle, { masque: true }); toast('Article masqué'); }
      if (b.dataset.x === 'placard') { await Data.addPlacard({ name: a.nom, ing_key: cle, type: 'stock', until: isoDate(addDays(lundiCourant(), 6)) }); toast('Mis de côté : tu l\'as déjà'); }
      if (b.dataset.x === 'lien') { closeSheet(); linkItem(cle, a.nom); return; }
      if (b.dataset.x === 'supprimer') {
        for (const id of a.ajoutIds) await Sync.supprimer(T.extras, id);
        ajouts = ajouts.filter((x) => !a.ajoutIds.includes(x.id));
        state.extras = state.extras.filter((x) => !a.ajoutIds.includes(x.id));
        sauverCache(); toast('Article supprimé');
      }
      closeSheet(); render();
    } catch (err) { if (modifsDispo) fail(err); }
  });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
let envoiOccupe = false;
async function changerEnvoi(ref, calcul) {
  if (envoiOccupe) return;
  envoiOccupe = true;
  try {
    exigerReseau();
    let n = null;
    await modifierEnvois((l) => { const e = l.find((x) => x.ref === ref); n = e ? calcul(e) : 0; return changerPortionsEnvoi(l, ref, n); });
    // Un repas du planning garde les mêmes portions que dans les courses.
    const p = n > 0 && planning.find((x) => `mc:${x.mc_id}` === ref);
    if (p?.tribu) await ecrireRepas(p.tribu, { portions: n });
  } catch (e) { fail(e); } finally { envoiOccupe = false; }
  render();
}
const actions = {
  'cmc-choisir': (b) => Modules.get('recettes-mc')?.expose?.choisirPour?.(b.dataset.date, b.dataset.moment),
  'cmc-env-portions': (b) => changerEnvoi(b.dataset.ref, (e) => Math.max(1, Math.min(50, (Number(e.portions) || PORTIONS) + Number(b.dataset.pas)))),
  'cmc-env-retirer': (b) => changerEnvoi(b.dataset.ref, () => 0),
  'cmc-recette': (b) => ouvrirRecette(b.dataset.id),
  'cmc-synchro': async (b) => {
    if (!navigator.onLine) { toast('Hors ligne : synchronisation impossible'); return; }
    b.disabled = true;
    const lib = b.querySelector('span');
    if (lib) lib.textContent = 'Synchronisation…';
    try {
      const r = await Foyer.invoke('monsieur-cuisine', { action: 'synchro' });
      await charger(true, {});
      toast(`Synchronisé : ${r?.stats?.planning ?? 0} repas, ${r?.stats?.courses ?? 0} articles`);
    } catch (e) { fail(e, 'Synchronisation impossible'); await charger(true, {}).catch(() => {}); }
    render();
  },
  'cmc-cocher': async (b) => {
    const cle = b.dataset.cle;
    const oui = !cocheActive(modifs[cle]);
    b.closest('.cmc-art')?.classList.toggle('cmc-fait', oui);
    b.setAttribute('aria-pressed', String(oui));
    navigator.vibrate?.(8);
    try {
      await ecrireModif(cle, { coche: oui, coche_le: oui ? new Date().toISOString() : null, coche_par: oui ? me() : null });
      // Les ajouts à la main gardent aussi leur coche dans courses_ajouts.
      const a = trouverArticle(listeActuelle(), cle);
      for (const id of a?.ajoutIds || []) { const x = ajouts.find((y) => y.id === id); if (x) { x.checked = oui; Sync.upsert(T.extras, x).catch(() => {}); } }
    } catch (e) { if (modifsDispo) fail(e); }
    render();
  },
  'cmc-modifier': (b) => modifierArticle(b.dataset.cle),
  'cmc-forcer': async (b) => { try { await ecrireModif(b.dataset.cle, { forcer: true }); render(); } catch (e) { if (modifsDispo) fail(e); } },
  'cmc-reafficher': async (b) => { try { await ecrireModif(b.dataset.cle, { masque: false }); render(); } catch (e) { if (modifsDispo) fail(e); } },
  'cmc-paniers': () => paniersSheet(articlesAAcheter().map((a) => ({ cle: a.cle, nom: a.nom, besoin: a.quantite || null, rayon: a.rayon })), { envoye: envoyeAuDrive }),
  'cmc-drive-valider': validerDrive,
  'cmc-drive-oublier': () => { oublierDrive(); toast('La liste reste telle quelle'); render(); },
  'cmc-copier': async () => { try { await navigator.clipboard.writeText(texteListe(listeActuelle())); toast('Liste copiée'); } catch { toast('Copie impossible sur ce navigateur'); } },
  'cmc-partager': async () => {
    const text = texteListe(listeActuelle());
    if (navigator.share) { try { await navigator.share({ title: 'Liste de courses', text }); } catch { /* partage annulé */ } }
    else { try { await navigator.clipboard.writeText(text); toast('Partage indisponible : liste copiée'); } catch { toast('Partage indisponible'); } }
  },
  'cmc-envoyer': async (b) => {
    b.disabled = true;
    try { await envoyerSemaine(state.week); } catch (e) { fail(e); }
    render();
  },
  'cmc-remettre': async (b) => {
    const id = b.dataset.id;
    const reste = id === '*' ? (vidage.mc_ids || []).filter((x) => !coursesMc.some((c) => c.mc_id === x)) : (vidage.mc_ids || []).filter((x) => x !== id);
    try { await enregistrerVidage({ ...vidage, mc_ids: reste }); toast(id === '*' ? 'Articles remis dans la liste' : 'Article remis dans la liste'); } catch (e) { fail(e); }
    render();
  },
  'cmc-vider': async () => {
    if (!(await confirmSheet('Vider toute la liste de courses ? Les articles de Monsieur Cuisine présents maintenant seront retirés de la liste, tes ajouts supprimés, et les modifications de la semaine (quantités, noms, articles masqués, « j\'en ai déjà », coches) effacées. Les produits de base toujours à la maison restent.', 'Vider'))) return;
    try { await viderListe(); toast('Liste vidée'); } catch (e) { fail(e); }
    render();
  },
  'cmc-terminer': async () => {
    const l = listeActuelle();
    const faits = [...l.rayons, ...l.finis].flatMap((r) => r.articles).filter((a) => a.coche);
    if (!faits.length || !(await confirmSheet(`Retirer de la liste ${faits.length > 1 ? `les ${faits.length} articles cochés` : 'l\'article coché'} ? Les autres restent.`, 'Terminer', false))) return;
    try {
      // Les articles cochés sortent vraiment de la liste, qu'ils viennent d'une recette, de Monsieur Cuisine ou d'un ajout.
      const cles = new Set(faits.map((a) => a.cle));
      await retirerLignes(new Set(lignesCourses().filter((x) => cles.has(analyserLigne(x).cle)).map((x) => x.id)));
      toast('Courses terminées : les articles cochés sont retirés');
    } catch (e) { fail(e); }
    render();
  },
};

document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f?.dataset?.form !== 'cmc-ajout') return;
  e.preventDefault();
  const nom = f.xname.value.trim();
  if (!nom) return;
  try {
    await ajouterArticle(nom, f.xqty.value.trim());
    render();
    toast(`Ajouté au rayon ${rayonDuNom(nom)}`);
    $('[data-form="cmc-ajout"] [name="xname"]')?.focus();
  } catch (err) { fail(err); }
});
// ---------------------------------------------------------------------------
// Enregistrement : ce module dessine les écrans Repas et Courses déclarés par le cœur.
// ---------------------------------------------------------------------------
function habiller(id, rendu, resume) {
  const m = Modules.get(id);
  if (!m || m.cuisineMc) return;
  m.rendu = rendu;
  if (resume) m.resume = resume;
  Object.defineProperty(m, 'cuisineMc', { value: true });
}
function resumeCoursesMc() {
  const l = listeActuelle();
  const reste = l.total - l.coches;
  return { ordre: 40, icone: '🛒', titre: 'Courses', valeur: reste ? `${reste} article${reste > 1 ? 's' : ''}` : 'Liste à jour',
    detail: reste ? (l.coches ? `${l.coches} déjà dans le caddie` : 'à acheter') : 'Rien à acheter', act: 'tab', data: { tab: 'courses' } };
}
habiller('planning', renduRepas);
habiller('courses', renduCourses, resumeCoursesMc);

Modules.register({
  id: 'cuisine-mc',
  onglet: 'cuisine',
  libelle: 'Cuisine et Monsieur Cuisine',
  // Écran sans segment : état de la liaison et réglages (ouvert par switchTab('cuisine-mc')).
  rendu: () => `${carteLiaison()}${carteReglages()}`,
  tables: { mc_connexions: 'mc_connexions', mc_planning: 'mc_planning', mc_courses: 'mc_courses', mc_recettes: 'mc_recettes', courses_modifs: 'courses_modifs', repas_prevus: 'repas_prevus' },
  charger,
  actions,
  ajoutRapide: {
    type: 'article',
    libelle: 'Article',
    analyser(texte) {
      const { verbe, items } = analyseArticles(texte);
      if (!items.length) return null;
      return { score: verbe ? 0.81 : 0.26, resume: items.map((a) => (a.qte ? `${a.qte} ${a.nom}` : a.nom)).join(', '), donnees: items };
    },
    async enregistrer(items) {
      for (const a of items) await ajouterArticle(a.nom, a.qte);
      return items.length > 1 ? `${items.length} articles ajoutés aux courses` : 'Ajouté aux courses';
    },
    ouvrir(texte) {
      switchTab('courses');
      setTimeout(() => { const c = $('[data-form="cmc-ajout"] [name="xname"]'); if (c) { c.value = texte || ''; c.focus(); } }, 100);
    },
  },
  expose: {
    RAYONS, rayonDe, rayonMc, lireNombre, decouperQuantite, uniteBase, formatQuantite, formatQuantites, uniteLisible, nettoyerNom, cleArticle, estMateriel,
    masquesRestants, repasAEnvoyer, retirerAchetes, idLigneEnvoi, noterDrive, lignesCommandees,
    portionsDefaut, facteur, lignesPourPortions, recetteCatalogue, fusionner, fusionnerEnvois, changerPortionsEnvoi,
    // Utilisés par le module Recettes : portions, planning et courses d'une recette du catalogue.
    MOMENTS, htmlPortions, quantitePour, planifier, ajouterRecetteAuxCourses, planningDisponible: () => prevusDispo,
    analyserLigne, construireListe, produitDe, quantitesProduit, formatProduit, cocheActive, texteListe, ingredientsRecette, etapesLisibles, repasDeLaSemaine, prochainRepas, repasDuJour, ilYa, etatLiaison,
    // Pour les tests de bout en bout : simule un changement reçu en direct d'un autre téléphone.
    recevoir,
  },
});
