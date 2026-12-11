// Accueil : résumé du poêle (état, granulés, âge du relevé) — fonctions pures du module accueil.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const app = require('./_app');

const A = app.modules.accueil;
const RG = { sac_kg: 15, reservoir_kg: 15, prix_sac: 6.5, conso_p1: 0.6, conso_p5: 1.6, alerte_h: 4 };

describe('Accueil : carte Poêle', () => {
  test('ne réveille pas le poêle : seuil de 20 min, au-dessus du relevé du relais (15 min)', () => {
    assert.ok(A.MAX_AGE_POELE >= 900 + 60);
  });
  test('état lisible : éteint, programme, en chauffe, alarme', () => {
    assert.equal(A.etatPoele({ allume: false, phase: 0, chrono: { actif: false } }).texte, 'Éteint');
    assert.equal(A.etatPoele({ allume: false, phase: 0, chrono: { actif: true } }).texte, 'Éteint (programme)');
    assert.deepEqual({ ...A.etatPoele({ allume: true, phase: 2, puissance: 3 }) }, { texte: 'En chauffe · P3', ton: 'ok' });
    assert.equal(A.etatPoele({ allume: true, phase: 1 }).texte, 'Allumage');
    const al = A.etatPoele({ allume: false, phase: 0, alarme: 3 });
    assert.equal(al.ton, 'danger');
    assert.match(al.texte, /Fin de granulés/);
  });
  test('consommation interpolée entre P1 et P5, nulle à l\'arrêt', () => {
    assert.equal(A.consoPoele(1, RG), 0.6);
    assert.equal(A.consoPoele(5, RG), 1.6);
    assert.equal(A.consoPoele(3, RG), 1.1);
    assert.equal(A.consoPoele(0, RG), 0);
  });
  test('autonomie : décompte depuis le dernier relevé quand le poêle brûle', () => {
    const t0 = Date.UTC(2026, 11, 11, 8);
    const g = { stock_kg: 11, reglages: RG, dernier: { t: t0 } };
    const a = A.autonomiePoele({ allume: true, phase: 2, puissance: 3 }, g, t0 + 3600000);
    assert.ok(Math.abs(a.kg - 9.9) < 1e-9);
    assert.ok(Math.abs(a.h - 9) < 1e-9);
    assert.equal(a.marche, true);
    assert.equal(a.bas, false);
    const arret = A.autonomiePoele({ allume: false, phase: 0, auto: true }, { stock_kg: 2.2, reglages: RG, dernier: { t: t0 } }, t0 + 3600000);
    assert.equal(arret.kg, 2.2);
    assert.equal(arret.marche, false);
    assert.equal(arret.bas, true);
    assert.equal(A.autonomiePoele({ allume: true }, { stock_kg: null, reglages: RG }), null);
  });
  test('âge du relevé', () => {
    assert.equal(A.ageReleve(30), 'relevé à l\'instant');
    assert.equal(A.ageReleve(600), 'relevé il y a 10 min');
    assert.equal(A.ageReleve(7300), 'relevé il y a 2 h');
    assert.equal(A.ageReleve(undefined), '');
  });
  test('code de la maison : jamais dans l\'adresse du cadre, gardé seulement sur l\'appareil', () => {
    const P = app.modules['poele-edilkamin'];
    assert.equal(typeof P.codeLocal, 'function');
    assert.equal(new URLSearchParams(new URL(P.adresseCadre()).hash.slice(1)).get('code'), null);
  });
});
