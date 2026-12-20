// Envoi des recettes du catalogue de Tribu (table mc_catalogue) vers le compte Monsieur Cuisine du foyer.
// Fonctions pures, testées dans tests/unit/recettes-mc.test.js ; utilisées par index.ts (action « envoyer »).
//
// Méthode vérifiée le 19/12/2026 sur le compte d'Antoine (par le site www.monsieur-cuisine.com, même service) :
//   1. photo : api/v1/media/image/upload-url { fileName, mimeType } → { url signée, mediaId }, puis PUT de l'image (JPEG ≥ 1560 × 945) ;
//   2. création : POST api/v3/auth/user/recipes/ (la recette reste en brouillon) → data.recipe.id ;
//   3. finalisation : PUT api/v3/auth/user/recipes/{id} avec le même contenu et status « private-publish »,
//      sans quoi la recette n'apparaît pas sur le robot (exige servingSizes[0].isDefault = true).

export const LARGEUR = 1560;
export const HAUTEUR = 945;
export const PAR_APPEL = 4;            // recettes envoyées par appel de la fonction (limite de durée d'une fonction)
export const ENVOI_BLOQUE_MIN = 10;    // un envoi « en cours » depuis plus longtemps est considéré comme interrompu

const coupe = (s, n) => String(s ?? '').trim().slice(0, n);
const borne = (v, min, max, defaut) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, n)) : defaut;
};

// Ligne mc_catalogue → contenu attendu par Monsieur Cuisine (création en brouillon).
export function contenuRecette(r) {
  const etapes = (Array.isArray(r.etapes) ? r.etapes : []).map((s) => {
    const e = { title: coupe(s?.[0], 80) || 'Étape', description: coupe(s?.[1], 240) };
    if (s?.[2] && typeof s[2] === 'object') e.mode = s[2];
    return e;
  });
  const ingredients = (Array.isArray(r.ingredients) ? r.ingredients : [])
    .filter((g) => String(g?.[0] ?? '').trim())
    .map((g) => ({ name: coupe(g[0], 120), amount: String(g[1] ?? '').trim(), unit: String(g[2] ?? '').trim() }));
  return {
    status: 'draft', source: 'member', languageLocale: 'fr-FR', deviceTypeIds: [13],
    title: coupe(r.titre, 86) || 'Recette', description: coupe(`Source : ${r.url ?? ''}`, 240), complexityId: 108,
    categoryIds: (Array.isArray(r.categories) ? r.categories : []).map(Number).filter(Number.isFinite).slice(0, 3),
    servingSizes: [{
      amount: borne(r.portions, 1, 50, 4), unit: 'portions', isDefault: true,
      preparationTime: borne(r.prep_min, 1, 5940, 15), readyInTime: borne(r.total_min, 1, 18000, 30),
      steps: etapes,
      ingredientGroups: [{ name: 'Ingrédients', isDefault: true, ingredients }],
    }],
  };
}

// Photo déclarée dans la recette (paysage uniquement).
export const media = (id) => ({ portraitMediaId: null, landscapeMediaId: id, portraitIsAiGenerated: false, landscapeIsAiGenerated: false });

// Adresse de la photo au bon format : le service d'images wsrv.nl recadre, agrandit et convertit en JPEG
// (les sites sources donnent souvent du WebP de 1024 px). En cas d'échec, l'image de repli de Tribu.
export function urlPhoto(image, repli) {
  const src = String(image ?? '').trim();
  if (!/^https?:\/\//i.test(src)) return repli;
  const q = new URLSearchParams({ url: src, w: String(LARGEUR), h: String(HAUTEUR), fit: 'cover', output: 'jpg', q: '85', default: repli });
  return `https://wsrv.nl/?${q}`;
}

// Nom de fichier de la photo, sans caractères spéciaux.
export const nomPhoto = (id, suffixe) => `${String(id ?? 'recette').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'recette'}_${suffixe}.jpg`;

// Faut-il (re)prendre cette ligne de la liste d'envoi ?
export function aEnvoyer(ligne, maintenant = Date.now()) {
  if (ligne.statut === 'a_envoyer' || ligne.statut === 'erreur') return true;
  if (ligne.statut === 'envoi') return maintenant - new Date(ligne.updated_at).getTime() > ENVOI_BLOQUE_MIN * 60_000;
  return false;
}
