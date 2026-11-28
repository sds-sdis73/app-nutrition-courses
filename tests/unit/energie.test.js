// Module « Énergie » : règles serveur (supabase/functions/energie/regles.js) et calculs de l'écran (src/js/modules/energie.js).
// Données d'exemple inventées.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const app = require('./_app');

const regles = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'energie', 'regles.js')).href);
const jwt = (sub) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub, exp: 9999999999 })).toString('base64url')}.signature`;
before(() => app.ready);

test('jeton : numéros de compteur lus dans « sub », jeton illisible refusé', async () => {
  const R = await regles();
  assert.deepEqual(R.prmsDuJeton(jwt(['11111111111111'])), ['11111111111111']);
  assert.deepEqual(R.prmsDuJeton(jwt(['11111111111111', '22222222222222'])), ['11111111111111', '22222222222222']);
  assert.deepEqual(R.prmsDuJeton(jwt('33333333333333')), ['33333333333333']);
  assert.deepEqual(R.prmsDuJeton(jwt(['123'])), []);
  assert.deepEqual(R.prmsDuJeton('pas un jeton'), []);
  assert.deepEqual(R.prmsDuJeton(''), []);
});

test('périodes : un an la première fois, puis seulement les jours manquants ; courbe des 7 derniers jours', async () => {
  const R = await regles();
  assert.deepEqual(R.periodes('2026-11-28'), { jours: { debut: '2025-11-28', fin: '2026-11-28' }, courbe: { debut: '2026-11-21', fin: '2026-11-28' } });
  assert.deepEqual(R.periodes('2026-11-28', '2026-11-24').jours, { debut: '2026-11-25', fin: '2026-11-28' });
  assert.equal(R.periodes('2026-11-28', '2026-11-27').jours, null);
  assert.deepEqual(R.periodes('2026-11-28', '2020-01-01').jours.debut, '2025-11-28');
  assert.equal(R.aujourdhuiParis(new Date('2026-11-27T23:30:00Z')), '2026-11-28');
});

test('réponses : jours en Wh et courbe en W, valeurs absentes ignorées', async () => {
  const R = await regles();
  const jours = { grandeur: [{ unite: 'Wh', points: [{ v: '9271', d: '2026-04-01' }, { v: null, d: '2026-04-02' }, { v: '14054', d: '2026-04-03' }] }] };
  assert.deepEqual(R.lireJours(jours), [{ jour: '2026-04-01', wh: 9271 }, { jour: '2026-04-03', wh: 14054 }]);
  const courbe = { grandeur: [{ unite: 'W', points: [{ v: '110', d: '2026-04-01 00:30:00', p: 'PT30M' }, { v: '', d: '2026-04-01 01:00:00' }, { v: '2720', d: '2026-04-01 04:30:00' }] }] };
  assert.deepEqual(R.lireCourbe(courbe), [{ instant: '2026-04-01 00:30:00', w: 110 }, { instant: '2026-04-01 04:30:00', w: 2720 }]);
  assert.deepEqual(R.lireJours({}), []);
  assert.match(R.messageErreur(401), /jeton a été refusé/);
});

test('écran : dernier jour, écart à la moyenne des 7 jours, mois en cours et mois d\'avant', () => {
  const E = app.modules.energie;
  const l = [];
  for (let d = 1; d <= 30; d++) l.push({ jour: `2026-10-${String(d).padStart(2, '0')}`, wh: 10000 });
  for (let d = 1; d <= 26; d++) l.push({ jour: `2026-11-${String(d).padStart(2, '0')}`, wh: 12000 });
  l.push({ jour: '2026-11-27', wh: 15000 });
  l.push({ jour: '2026-11-28', wh: 99999 }); // aujourd'hui : ignoré (journée incomplète)
  const s = E.statsEnergie(l, '2026-11-28');
  assert.equal(s.dernier.jour, '2026-11-27');
  assert.equal(s.moy7, 12000);
  assert.equal(s.ecart, 25);
  assert.deepEqual([s.mois.wh, s.mois.jours], [26 * 12000 + 15000, 27]);
  assert.deepEqual([s.moisPrec.debut, s.moisPrec.fin, s.moisPrec.jours], ['2026-10-01', '2026-10-27', 27]);
  assert.equal(E.statsEnergie([], '2026-11-28'), null);
});

test('courbe d\'un jour : 48 demi-heures, minuit du lendemain en dernière case', () => {
  const E = app.modules.energie;
  const pts = [{ instant: '2026-11-27 00:00:00', w: 999 }, { instant: '2026-11-27 00:30:00', w: 200 }, { instant: '2026-11-27 12:00:00', w: 1800 }, { instant: '2026-11-28 00:00:00', w: 300 }];
  const c = E.courbeDuJour(pts, '2026-11-27');
  assert.equal(c.length, 48);
  assert.equal(c[0], 200);
  assert.equal(c[23], 1800);
  assert.equal(c[47], 300);
  assert.equal(c[1], null);
  assert.equal(E.whCourbe([200, 1800, null]), 1000);
});
