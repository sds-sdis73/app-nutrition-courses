// Module « Recettes » : écran (src/js/modules/recettes-mc.js) et envoi serveur (supabase/functions/monsieur-cuisine/envoi.js).
// Recettes d'exemple inventées, à la forme du catalogue mc_catalogue.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const app = require('./_app');

const envoi = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'monsieur-cuisine', 'envoi.js')).href);
before(() => app.ready);
const R = () => app.modules['recettes-mc'];
const plain = (o) => JSON.parse(JSON.stringify(o));

const RECETTE = {
  id: 'm:recette_soupe-courge_1-aspx', titre: 'Soupe de courge butternut au lait de coco, gingembre et curry doux de grand-mère (version longue)',
  source: 'Marmiton', url: 'https://www.marmiton.org/recettes/recette_soupe-courge_1.aspx', image: 'https://assets.afcdn.com/recipe/1/soupe.webp',
  portions: 4, prep_min: 15, total_min: 45, categories: [227, 583, 259, 339],
  ingredients: [['courge butternut', '1', 'kg'], ['lait de coco', '20', 'cl'], ['', '', ''], ['sel', '', '']],
  etapes: [
    ['Couper', 'Éplucher la courge et la couper en dés.', null],
    ['Cuire 25 min / 100 °C / vit. 1', 'x'.repeat(300), { type: 'customized', deviceSettings: [{ order: 0, time: 1500, temperature: 100, speed: 1, clockwise: false }] }],
  ],
};

test('réglages du robot en libellés courts', () => {
  const r = R().reglage;
  assert.deepEqual(plain(r({ type: 'customized', deviceSettings: [{ time: 240, temperature: 0, speed: 4, clockwise: true }] })), ['4 min', 'vit. 4']);
  assert.deepEqual(plain(r({ type: 'customized', deviceSettings: [{ time: 90, temperature: 100, speed: 1, clockwise: false }] })), ['1 min 30 s', '100 °C', 'vit. 1', 'sens inverse']);
  assert.deepEqual(plain(r({ type: 'steaming', deviceSettings: [{ order: 0, time: 1200 }, { order: 1, time: 300 }] })), ['Vapeur', '20 min', 'puis', 'Vapeur', '5 min']);
  assert.deepEqual(plain(r({ type: 'scale', deviceSettings: [{ weight: 250 }] })), ['Balance', '250 g']);
  assert.deepEqual(plain(r({ type: 'cooking_eggs', modeSetting: { size: 'large', texture: 'soft' }, deviceSettings: [{ size: 'large', texture: 'soft' }] })), ['Cuire des œufs', 'mollets', 'taille L']);
  assert.deepEqual(plain(r(null)), []);
});

test('recherche : mots sans accents ni caractères de filtre', () => {
  const m = R().motsRecherche;
  assert.deepEqual(plain(m('Gâteau  au CHOCOLAT')), ['gateau', 'au', 'chocolat']);
  assert.deepEqual(plain(m('œufs, (cocotte)%')), ['oeufs', 'cocotte']);
  assert.deepEqual(plain(m('  ')), []);
});

test('ligne d\'information d\'une recette', () => {
  const i = R().infoRecette;
  assert.equal(i({ note: 4.63, avis: 57, total_min: 50 }), '★\u00a04,6 (57\u00a0avis) · 50\u00a0min');
  assert.equal(i({ bebe: true, age_min: 8, age_max: 12, total_min: 75 }), '8 à 12\u00a0mois · 1\u00a0h\u00a015');
  assert.equal(R().duree(120), '2\u00a0h');
  assert.equal(R().aEnvoyer([{ statut: 'a_envoyer' }, { statut: 'envoyee' }, { statut: 'erreur' }, { statut: 'envoi' }]).length, 2);
});

test('écran enregistré dans Cuisine, segment Recettes, entre Repas et Courses', () => {
  const m = app.Modules.get('recettes-mc');
  assert.equal(m.onglet, 'cuisine');
  assert.equal(m.segment, 'Recettes');
  const ordres = ['planning', 'recettes-mc', 'courses'].map((id) => app.Modules.get(id).ordre);
  assert.deepEqual(ordres, [...ordres].sort((a, b) => a - b));
  assert.equal(app.T.mc_catalogue, 'mc_catalogue');
  assert.equal(app.T.mc_envois, 'mc_envois');
});

test('le catalogue n\'est jamais dans la sauvegarde du foyer', () => {
  const s = app.modules.sauvegarde;
  const t = s.tablesASauvegarder(Object.values(app.T));
  assert.ok(!t.includes('mc_catalogue'));
  assert.ok(!t.includes('mc_catalogue_acces'));
  assert.ok(t.includes('mc_envois'));
});

test('contenu envoyé à Monsieur Cuisine : limites de longueur, portions par défaut, réglages', async () => {
  const E = await envoi();
  const c = E.contenuRecette(RECETTE);
  assert.equal(c.status, 'draft');
  assert.ok(c.title.length <= 86);
  assert.ok(c.description.startsWith('Source : https://www.marmiton.org/'));
  assert.ok(c.description.length <= 240);
  assert.deepEqual(c.categoryIds, [227, 583, 259]);
  const s = c.servingSizes[0];
  assert.equal(s.isDefault, true);
  assert.equal(s.amount, 4);
  assert.equal(s.preparationTime, 15);
  assert.equal(s.readyInTime, 45);
  assert.equal(s.steps.length, 2);
  assert.equal(s.steps[0].mode, undefined);
  assert.equal(s.steps[1].mode.deviceSettings[0].clockwise, false);
  assert.ok(s.steps.every((x) => x.title.length <= 80 && x.description.length <= 240));
  assert.deepEqual(s.ingredientGroups[0].ingredients.map((i) => i.name), ['courge butternut', 'lait de coco', 'sel']);
  const vide = E.contenuRecette({ titre: '', ingredients: null, etapes: null, portions: 0, prep_min: -3, total_min: 99999 });
  assert.equal(vide.title, 'Recette');
  assert.equal(vide.servingSizes[0].amount, 4);
  assert.equal(vide.servingSizes[0].preparationTime, 15);
  assert.equal(vide.servingSizes[0].readyInTime, 18000);
});

test('photo : wsrv.nl au format du robot, sinon l\'image de repli', async () => {
  const E = await envoi();
  const u = new URL(E.urlPhoto(RECETTE.image, 'https://x.test/repli.jpg'));
  assert.equal(u.host, 'wsrv.nl');
  assert.equal(u.searchParams.get('url'), RECETTE.image);
  assert.equal(u.searchParams.get('w'), '1560');
  assert.equal(u.searchParams.get('h'), '945');
  assert.equal(u.searchParams.get('output'), 'jpg');
  assert.equal(u.searchParams.get('default'), 'https://x.test/repli.jpg');
  assert.equal(E.urlPhoto('', 'R'), 'R');
  assert.equal(E.urlPhoto('javascript:alert(1)', 'R'), 'R');
  assert.equal(E.nomPhoto('m:recette_soupe-courge_1-aspx', 'details'), 'm-recette-soupe-courge-1-aspx_details.jpg');
  assert.deepEqual(E.media(42), { portraitMediaId: null, landscapeMediaId: 42, portraitIsAiGenerated: false, landscapeIsAiGenerated: false });
});

test('file d\'envoi : nouvelles et erreurs reprises, envoi bloqué repris après 10 min', async () => {
  const E = await envoi();
  const t = Date.parse('2026-12-20T10:00:00Z');
  assert.ok(E.aEnvoyer({ statut: 'a_envoyer' }, t));
  assert.ok(E.aEnvoyer({ statut: 'erreur' }, t));
  assert.ok(!E.aEnvoyer({ statut: 'envoyee' }, t));
  assert.ok(!E.aEnvoyer({ statut: 'envoi', updated_at: '2026-12-20T09:55:00Z' }, t));
  assert.ok(E.aEnvoyer({ statut: 'envoi', updated_at: '2026-12-20T09:45:00Z' }, t));
});

// --- Catalogue Monsieur Cuisine (supabase/functions/monsieur-cuisine/catalogue.js), recette inventée -----------------------
const catalogue = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'monsieur-cuisine', 'catalogue.js')).href);

test('catalogue : version pour 4, noms d\'ingrédients relevés dans les étapes', async () => {
  const c = await catalogue();
  const etapes = [{ order: 1, name: 'Mode', description: '', deviceSetting: { mode: 'ramp', reverse: true, settings: [{ order: 0, time: 300, temperature: 100, speedFloat: 1 }] } },
    { order: 0, name: 'Verser 150 g de lait et 2 oignons (200 g) dans le bol.', description: 'Verser 150 g de lait et 2 oignons (200 g) dans le bol.' }];
  const { ligne, candidats } = c.ligneCatalogue({ id: 12, name: 'Sauce &amp; pain', source: 'official', rating: 4.5, totalRating: 10, categories: [{ id: 219 }], servingSizes: [
    { amount: 2, servingUnit: 'portions', steps: [], ingredients: [] },
    { amount: 4, servingUnit: 'portions', duration: 20, preparationDuration: 5, steps: etapes, ingredients: [
      { order: 0, name: null, systemIngredientId: 7, amount: '150', unit: 'g' }, { order: 1, name: null, systemIngredientId: 8, amount: '2', unit: '' }, { order: 2, name: 'sel', amount: '', unit: '' },
      { order: 3, name: null, systemIngredientId: 9, amount: '30', unit: 'g' }] }] });
  assert.equal(ligne.id, 'mc:12');
  assert.equal(ligne.titre, 'Sauce & pain');
  assert.equal(ligne.source, 'Monsieur Cuisine');
  assert.equal(ligne.portions, 4);
  assert.equal(ligne.deduits, false);
  assert.deepEqual(ligne.ingredients.map((i) => i[0]), ['lait', 'oignons', 'sel', '']);
  assert.deepEqual(candidats, [['7', 'lait', 1], ['8', 'oignons', 1]]);
  assert.deepEqual(ligne.etapes[1][2], { type: 'customized', deviceSettings: [{ order: 0, time: 300, temperature: 100, speed: 1, clockwise: false }] });
});

test('catalogue : sans nom ni quantité, la liste vient des étapes', async () => {
  const c = await catalogue();
  const { ligne } = c.ligneCatalogue({ id: 13, name: 'Purée', source: 'member', servingSizes: [{ amount: 6, servingUnit: 'personnes',
    steps: [{ name: 'Cuire', description: 'Cuire 800 g de pommes de terre pendant 20 minutes, ajouter 1 c. à s. de beurre.' }], ingredients: [{ name: null, amount: null }] }] });
  assert.equal(ligne.deduits, true);
  assert.equal(ligne.source, 'Membres Monsieur Cuisine');
  assert.deepEqual(ligne.ingredients, [['pommes de terre', '800', 'g'], ['beurre', '1', 'c.s.']]);
});
