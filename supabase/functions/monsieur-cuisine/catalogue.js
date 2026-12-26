// Recettes du catalogue Monsieur Cuisine (lecture publique) → lignes de mc_catalogue.
// Fonctions pures, testées dans tests/unit/recettes-mc.test.js ; utilisées par index.ts (action « cron-catalogue »).
//
// Beaucoup de recettes officielles arrivent avec le numéro des ingrédients mais sans leur nom. Le nom est relevé dans les
// étapes (« Ajouter 150 g de lait » pour l'ingrédient « 150 g »), puis confirmé d'une recette à l'autre par le numéro
// (fonction SQL mc_catalogue_nommer).

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
const NOMBRE = '(?:\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3})+|\\d+\\/\\d+|\\d+(?:[.,]\\d+)?(?:[ \\u00a0]?[½¼¾⅓⅔])?|[½¼¾⅓⅔])';
const UNITES = [
  ['g', 'g(?:r(?:ammes?)?)?\\.?'], ['kg', 'kg'], ['ml', 'ml'], ['cl', 'cl'], ['l', 'l(?:itres?)?'],
  ['c.c.', 'c\\.?\\s?(?:à\\s)?c\\.|c\\.\\s?c|cc|càc|cac|cuill(?:ère|\\.)s? à café'], ['c.s.', 'c\\.?\\s?(?:à\\s)?s\\.|c\\.\\s?s|cs|càs|cas|cuill(?:ère|\\.)s? à soupe'], ['pincée', 'pincées?'],
];
const RE_MENTION = new RegExp(`(${NOMBRE})\\s*(?:(${UNITES.map((u) => u[1]).join('|')})(?![\\wà-ÿ])\\s*)?(?:de\\s+la\\s+|de\\s+l['’]|des\\s+|du\\s+|de\\s+|d['’]\\s*|d\\s+|la\\s+)?([a-zà-ÿœ][^\\d½¼¾⅓⅔|,;.:()]*)?(?:\\((?:environ\\s+)?(${NOMBRE})\\s*g\\b)?`, 'gi');
// Ce qui suit le nom dans la phrase, et n'en fait pas partie.
const FIN = /\s+(?:et|puis|pendant|durant|environ|ensemble|finement|grossièrement|dans|sur|avec|en|à|au|aux|très|chauds?|chaudes?|froids?|froides?|préparé|sous|pour|par|le|la|les|l['’]|coup[ée]+e?s?|jusqu['’].*|ou|soigneusement|sans|selon|est|sont|d['’]environ|de côté|d['’]épaisseur|si)(?=\s|$|['’]).*$/i;
// Quantités qui ne sont pas des ingrédients (durées, tailles, températures, touches du robot).
const PAS_INGREDIENT = /^(?:cm|mm|min(?:utes?)?|sec(?:ondes?)?|s|h|heures?|°|degrés?|fois|côtés?|x|%|w|personnes?|portions?|étapes?|parts?|parties|moitiés?|boulettes|jours?|nuit|vit(?:esse)?|tours?|saladiers?|assiettes?|plats?|bols?|récipients?|suffisent|suffit|m\b|th\b)(?![a-zà-ÿ-])/i;

export function nombre(t) {
  const s = String(t ?? '').replace(/(\d)[ \u00a0\u202f](\d{3})(?!\d)/g, '$1$2').replace(',', '.').trim();
  if (!s) return null;
  let m = s.match(/^(\d+)\/(\d+)$/);
  if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  m = s.match(/^(\d+(?:\.\d+)?)?[ \u00a0]?([½¼¾⅓⅔])$/);
  if (m) return Number(m[1] || 0) + FRACTIONS[m[2]];
  m = s.match(/^\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}
export function unite(u) {
  const s = String(u ?? '').trim().toLowerCase();
  if (!s) return '';
  for (const [cle, re] of UNITES) if (new RegExp(`^(?:${re})$`, 'i').test(s)) return cle;
  return s;
}
const nettoyer = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().replace(FIN, '')
  .replace(/^(?:bo[iî]tes?|traits?|branches?|bouquets?|tiges?|gousses?|feuilles?|brins?|morceaux?|cubes?|tranches?|sachets?) (?:de |d['’])/i, '').replace(/^(?:petits?|petites?|gros(?:ses?)?)\s+(?!pois|pains?|suisses?|sel|salé)/i, '').trim();

// Quantités citées dans les étapes : [{ q, u, nom }]. « 3 oignons (210 g) » donne « 210 g d'oignons » et « 3 oignons ».
export function mentions(textes) {
  const out = [];
  for (const texte of textes) {
    for (const m of String(texte ?? '').replace(/\s+/g, ' ').matchAll(RE_MENTION)) {
      const brut = String(m[3] ?? '').trim();
      if (!brut || PAS_INGREDIENT.test(brut)) continue;
      const nom = nettoyer(brut);
      if (nom.length < 2 || nom.split(' ').length > 6 || PAS_INGREDIENT.test(nom)) continue;
      const u = unite(m[2]);
      out.push({ q: nombre(m[1]), u, nom });
      if (m[4]) out.push({ q: nombre(m[4]), u: 'g', nom });
    }
  }
  return out;
}

const texteEtape = (e) => String(e?.description || '').trim() || (String(e?.name ?? e?.title ?? '').trim());
const propre = (t) => String(t ?? '').replace(/&amp;/g, '&').trim();

// Réglage du robot (deviceSetting) → même forme que les recettes de sites ({ type, deviceSettings }).
export function mode(d) {
  if (!d?.mode) return null;
  if (d.mode === 'cooking_eggs') return { type: 'cooking_eggs', modeSetting: { size: d.size, texture: d.texture }, deviceSettings: [] };
  return {
    type: d.mode === 'ramp' ? 'customized' : d.mode,
    deviceSettings: (d.settings ?? []).map((s) => {
      const o = { order: s.order ?? 0 };
      if (s.weight) o.weight = s.weight;
      if (s.time) o.time = s.time;
      if (s.temperature) o.temperature = s.temperature;
      if (s.speedFloat ?? s.speed) o.speed = s.speedFloat ?? s.speed;
      if (d.reverse) o.clockwise = false;
      return o;
    }),
  };
}

// Version de la recette retenue : celle pour 4 quand elle existe (quantités prévues par Monsieur Cuisine), sinon la première.
const EN_PORTIONS = /^(?:portions?|parts?|personnes?|)$/i;
export const choisirTaille = (tailles) => (tailles ?? []).find((t) => Number(t.amount) === 4 && EN_PORTIONS.test(String(t.servingUnit ?? '').trim())) ?? (tailles ?? [])[0] ?? {};

// Note pondérée, sur la même échelle que les recettes de sites (environ 0,4 à 0,5) : une note isolée ne passe pas devant.
export const score = (note, avis) => Math.round((((Number(note) || 0) * (Number(avis) || 0) + 4 * 20) / ((Number(avis) || 0) + 20)) * 1000) / 10000;

// Détail Monsieur Cuisine → { ligne: ligne mc_catalogue, candidats: [[numéro, nom possible, nombre de noms possibles], …] }.
export function ligneCatalogue(brut) {
  const r = brut?.recipe ?? brut;
  const s = choisirTaille(r?.servingSizes);
  const etapes = [...(s.steps ?? [])].sort((a, b) => (a.order ?? a.step ?? 0) - (b.order ?? b.step ?? 0));
  const cites = mentions(etapes.map(texteEtape));
  const candidats = [];
  let ingredients = [...(s.ingredients ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((i) => {
    const nom = propre(i.name), q = String(i.amount ?? '').trim(), u = String(i.unit ?? '').trim();
    if (nom) return [nom, q, u];
    const sid = Number(i.systemIngredientId) > 0 ? String(i.systemIngredientId) : null;
    const v = nombre(q);
    const noms = v == null ? [] : [...new Set(cites.filter((c) => c.u === unite(u) && Math.abs((c.q ?? -1) - v) < 0.001).map((c) => c.nom.toLowerCase()))];
    if (sid) for (const n of noms) candidats.push([sid, n, noms.length]);
    return [noms.length === 1 ? noms[0] : '', q, u, sid];
  });
  // Ni nom ni quantité pour la plupart des ingrédients : la liste est reprise des étapes.
  const vides = ingredients.filter((i) => !i[0] && !i[1]).length;
  const deduits = (!ingredients.length || vides > ingredients.length / 2) && cites.length > 0;
  if (deduits) {
    const vus = new Set();
    ingredients = cites.filter((c) => !/^(?:eau|verres?|c)$/i.test(c.nom)).map((c) => [c.nom, String(Math.round((c.q ?? 0) * 100) / 100 || ''), c.u])
      .filter((i) => { const k = i[0].toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; });
  }
  const officielle = r.source === 'official';
  return {
    candidats: deduits ? [] : candidats,
    ligne: {
      id: `mc:${r.id}`, mc_id: Number(r.id), titre: propre(r.name ?? r.title) || 'Recette',
      source: officielle ? 'Monsieur Cuisine' : 'Membres Monsieur Cuisine',
      url: r.url ?? 'https://www.monsieur-cuisine.com/fr/recipes', image: r.detailsImage?.landscape ?? r.thumbnail?.landscape ?? null,
      note: Number(r.rating) || null, avis: Number(r.totalRating) || 0, score: score(r.rating, r.totalRating),
      portions: Math.round(Number(s.amount)) || null, unite_portion: String(s.servingUnit ?? '').trim() || null,
      prep_min: Number(s.preparationDuration) || null, total_min: Number(s.duration ?? r.duration) || null,
      categories: (r.categories ?? []).map((c) => Number(c.id)).filter(Number.isFinite), bebe: false, deduits, ingredients,
      etapes: etapes.map((e) => {
        const titre = propre(e.name ?? e.title), texte = propre(e.description);
        return [titre === 'Mode' ? 'Réglage du robot' : titre || 'Étape', texte === titre ? '' : texte, mode(e.deviceSetting)];
      }),
    },
  };
}
