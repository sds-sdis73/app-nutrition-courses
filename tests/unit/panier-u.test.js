const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const app = require('./_app');

before(() => app.ready);

describe('panier Courses U : contenance et nombre de produits', () => {
  const m = (t, o) => { const r = app.PanierU.mesure(t, o); return r && `${+r.v.toFixed(3)} ${r.base}`; };
  test('formats lus dans les noms et adresses Courses U', () => {
    assert.equal(m('lait-demi-ecreme-uht-lait-dici-6x1l'), '6000 ml');
    assert.equal(m('Lait demi écrémé en poudre REGILAIT, 300g'), '300 g');
    assert.equal(m('Yaourts nature 4 x 125 g'), '500 g');
    assert.equal(m('Crème fraîche épaisse 20cl'), '200 ml');
    assert.equal(m('Farine T55 1,5 kg'), '1500 g');
    assert.equal(m('Œufs frais boîte de 12'), '12 pièce');
    assert.equal(m('lait-uht-s-b-vache-demi-ecreme'), null);
    assert.equal(m('3', { nu: true }), '3 pièce');
    assert.equal(m('2 c. à s.', { nu: true }), null);
  });
  test('contenance tirée du nom mémorisé, sinon de l\'adresse', () => {
    assert.equal(app.PanierU.contenance({ url: 'https://www.coursesu.com/p/lait-demi-ecreme-uht-le-gourmand-6x1l/5048962.html' }).v, 6000);
    assert.equal(app.PanierU.contenance({ url: 'https://www.coursesu.com/p/quinoa/1.html', label: 'Quinoa bio 500 g' }).v, 500);
    assert.equal(app.PanierU.pidUrl('https://www.coursesu.com/p/lait-demi-ecreme-uht-le-gourmand-6x1l/5048962.html'), '5048962');
  });
  test('besoin ÷ contenance, arrondi au-dessus avec 5 % de marge ; 1 si incomparable', () => {
    app.state.links.farine = { url: 'https://www.coursesu.com/p/farine-de-ble-t45-u-1kg/111.html' };
    app.state.links.oeufs = { url: 'https://www.coursesu.com/p/oeufs-frais-boite-de-6/222.html' };
    app.state.links.huile = { url: 'https://www.coursesu.com/p/huile-olive-1l/333.html' };
    const n = (a) => app.PanierU.auto(a).n;
    assert.equal(n({ cle: 'farine', besoin: '1,8 kg' }), 2);
    assert.equal(n({ cle: 'farine', besoin: { v: 1030, base: 'g' } }), 1); // 3 % de trop : un paquet suffit
    assert.equal(n({ cle: 'farine', besoin: '250 g' }), 1);
    assert.equal(n({ cle: 'oeufs', besoin: '8' }), 2);
    assert.equal(n({ cle: 'huile', besoin: '3 c. à s.' }), 1);
    assert.equal(n({ cle: 'huile', besoin: '500 g' }), 1); // g contre ml : pas de calcul
    assert.equal(app.PanierU.code([{ cle: 'farine', pid: '111', besoin: '1,8 kg' }, { cle: 'oeufs', pid: '222', besoin: '8' }]), '111*2,222*2');
    for (const k of ['farine', 'oeufs', 'huile']) delete app.state.links[k];
  });
});

describe('magasin Courses U', () => {
  test('adresse collée → identifiant du magasin, nom deviné', () => {
    assert.equal(app.slugMagasin('https://www.coursesu.com/drive-superu-cognin'), 'superu-cognin');
    assert.equal(app.slugMagasin('https://www.coursesu.com/drive-hyperu-saint-jean-de-maurienne?utm=1'), 'hyperu-saint-jean-de-maurienne');
    assert.equal(app.slugMagasin('superu-montmelian'), 'superu-montmelian');
    assert.equal(app.slugMagasin('https://www.coursesu.com/p/lait/123.html'), '');
    assert.equal(app.slugMagasin(''), '');
    assert.equal(app.nomMagasin('superu-cognin'), 'Super U Cognin');
    assert.equal(app.nomMagasin('hyperu-saint-jean'), 'Hyper U Saint Jean');
    assert.equal(app.nomMagasin('uexpress-chambery'), 'U Express Chambery');
  });
});

describe('panier L\'Eau Vive : poids et nombre à commander', () => {
  // Fiches réelles (capture du 2026-12-07, magasin de Saint-Alban-Leysse), réduites aux champs utiles.
  const carotte = { weightInfos: { unit: 'Kg', variableWeight: true, perUnitWeight: 125, unitPerUnit: 8 }, weightOptions: [{ slugName: '500', currentWeight: '500' }, { slugName: '1000', currentWeight: '1000' }] };
  const pomme = { weightInfos: { unit: 'Kg', variableWeight: true, perUnitWeight: 150 }, weightOptions: [{ slugName: '1000', currentWeight: '1000' }, { slugName: '500', currentWeight: '500' }, { slugName: '2000', currentWeight: '2000' }] };
  const c = (b, p) => { const r = app.choixPoidsEauVive(b, p); return `${r.quantity}×${r.weight_option}`; };
  test('le poids vendu le plus proche au-dessus du besoin, le moins de surplus puis le moins de sachets', () => {
    assert.equal(c({ v: 400, base: 'g' }, carotte), '1×500');
    assert.equal(c({ v: 800, base: 'g' }, carotte), '1×1000');
    assert.equal(c({ v: 1500, base: 'g' }, carotte), '3×500');
    assert.equal(c({ v: 2000, base: 'g' }, pomme), '1×2000');
    assert.equal(c({ v: 510, base: 'g' }, carotte), '1×500', '5 % de marge');
  });
  test('pièces converties en grammes avec le poids d\'une pièce ; besoin inconnu : le plus petit sachet', () => {
    assert.equal(c({ v: 6, base: 'pièce' }, pomme), '1×1000'); // 6 × 150 g = 900 g
    assert.equal(c({ v: 3, base: 'pièce' }, carotte), '1×500');
    assert.equal(c(null, pomme), '1×500');
  });
  test('produit sans choix de poids : nombre de pièces, ou besoin ÷ poids du paquet', () => {
    assert.equal(c({ v: 2, base: 'pièce' }, { weightInfos: {} }), '2×null');
    assert.equal(c({ v: 600, base: 'g' }, { weightInfos: { weight: 250, unit: 'g' } }), '3×null');
    assert.equal(c({ v: 600, base: 'g' }, { weightInfos: { weight: 0.5, unit: 'Kg' } }), '2×null');
    assert.equal(c(null, {}), '1×null');
  });
  test('liste codée pour le favori : aller-retour, caractères réservés retirés', () => {
    const code = app.PanierEV.code([{ nom: 'Carottes', besoin: '1,5 kg' }, { nom: 'Pommes | Juliet', besoin: '6' }, { nom: 'Persil', besoin: null }]);
    assert.equal(code, 'Carottes~1500~g|Pommes Juliet~6~pièce|Persil~~');
    assert.deepEqual(JSON.parse(JSON.stringify(app.PanierEV.lire(code))), [
      { nom: 'Carottes', besoin: { v: 1500, base: 'g' } }, { nom: 'Pommes Juliet', besoin: { v: 6, base: 'pièce' } }, { nom: 'Persil', besoin: null }]);
  });
  test('magasin par défaut : fruits et légumes chez L\'Eau Vive, le reste chez U ; choix mémorisé', () => {
    const ail = { cle: 'test-ail', rayon: 'Fruits & légumes' }, riz = { cle: 'test-riz', rayon: 'Épicerie salée' };
    assert.equal(app.PanierEV.magasin(ail), 'ev');
    assert.equal(app.PanierEV.magasin(riz), 'u');
    app.PanierEV.setMagasin(riz, 'ev');
    assert.equal(app.PanierEV.repartir([ail, riz]).ev.map((a) => a.cle).join(','), 'test-ail,test-riz');
    app.PanierEV.setMagasin(riz, 'u');
    assert.equal(app.PanierEV.magasin(riz), 'u');
  });
});
