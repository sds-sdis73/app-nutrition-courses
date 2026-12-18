// Module « Météo » : règles serveur (supabase/functions/meteo/regles.js) et calculs de l'écran (src/js/modules/meteo.js).
// Réponses d'exemple inventées, à la forme des API Weather Underground (PWS v2), Weathercloud et Open-Meteo.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const app = require('./_app');

const regles = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'meteo', 'regles.js')).href);
before(() => app.ready);
const M = () => app.modules.meteo;
const plain = (o) => JSON.parse(JSON.stringify(o));

test('identifiants : station, clé API et code Weathercloud', async () => {
  const R = await regles();
  assert.ok(R.stationValide('IVIMIN1'));
  assert.ok(!R.stationValide('IVI MIN'));
  assert.ok(R.cleValide('0123456789abcdef0123456789abcdef'));
  assert.ok(!R.cleValide('trop-courte'));
  assert.ok(R.wcValide('1234567890'));
  assert.ok(!R.wcValide('034b2a5cbaca79ab'), 'l\'identifiant d\'envoi Weathercloud n\'est pas le code de la page publique');
  const u = new URL(R.urlWU('actuel', 'IVIMIN1', 'CLE'));
  assert.equal(u.pathname, '/v2/pws/observations/current');
  assert.equal(u.searchParams.get('units'), 'm');
  assert.equal(new URL(R.urlWU('jours', 'X1', 'K')).pathname, '/v2/pws/dailysummary/7day');
});

test('relevé actuel Weather Underground : unités métriques, ressenti', async () => {
  const R = await regles();
  const a = R.lireActuel({ observations: [{ epoch: 1766050000, humidity: 87, winddir: 225, lat: 45.55, lon: 5.86, neighborhood: 'Vimines', metric: { temp: 3.2, heatIndex: 3.2, windChill: 0.4, windSpeed: 14.4, windGust: 25.2, pressure: 1016.3, precipRate: 0.5, precipTotal: 2.79 } }] });
  assert.deepEqual(a, { t: 1766050000000, temp: 3.2, ressenti: 0.4, hum: 87, vent: 14.4, rafale: 25.2, dir: 225, pluieInt: 0.5, pluieJour: 2.8, pression: 1016.3, lat: 45.55, lon: 5.86, quartier: 'Vimines' });
  assert.equal(R.lireActuel({ observations: [] }), null);
  assert.equal(R.ressenti(15, 30, 12, 15), 15, 'au-dessus de 10 °C, pas de refroidissement éolien');
  assert.equal(R.ressenti(8, 3, 6, 8), 8, 'sans vent, pas de refroidissement éolien');
  assert.equal(R.ressenti(30, 5, 30, 33), 33);
});

test('séries et résumés quotidiens', async () => {
  const R = await regles();
  const s = R.lireSerie({ observations: [
    { epoch: 200, humidityAvg: 80, winddirAvg: 10, metric: { tempAvg: 2, tempHigh: 2.5, tempLow: 1.5, windspeedAvg: 3, windgustHigh: 9, pressureMax: 1012, pressureMin: 1011, precipTotal: 0.3, precipRate: 0 } },
    { epoch: 100, humidityAvg: 82, winddirAvg: 20, metric: { tempAvg: 1, tempHigh: 1, tempLow: 1, windspeedAvg: 2, windgustHigh: 5, pressureMax: 1010, pressureMin: 1010, precipTotal: 0, precipRate: 0 } },
  ] });
  assert.deepEqual(s.map((p) => p.t), [100000, 200000], 'triée du plus ancien au plus récent');
  assert.equal(s[1].pression, 1011.5);
  const j = R.lireJours({ summaries: [{ obsTimeLocal: '2026-12-17 23:59:59', humidityHigh: 95, humidityLow: 70.4, metric: { tempHigh: 6.1, tempLow: -1.2, tempAvg: 2.4, windspeedHigh: 20, windgustHigh: 41, precipTotal: 3.2, pressureMax: 1020, pressureMin: 1012 } }, { obsTimeLocal: 'n/a' }] });
  assert.deepEqual(j, [{ jour: '2026-12-17', tmin: -1.2, tmax: 6.1, tmoy: 2.4, hmin: 70, hmax: 95, vent_max: 20, rafale_max: 41, pluie: 3.2, pmin: 1012, pmax: 1020 }]);
});

test('intérieur Weathercloud : valeurs absentes ou incohérentes écartées', async () => {
  const R = await regles();
  assert.deepEqual(R.lireInterieur({ epoch: 1766050000, tempin: 20.4, humin: 48 }), { t: 1766050000000, temp: 20.4, hum: 48 });
  assert.equal(R.lireInterieur({ temp: 3 }), null);
  assert.equal(R.lireInterieur({ tempin: 300 }), null);
  assert.equal(R.lireInterieur(null), null);
  assert.ok(R.perime(null, 120));
  assert.ok(!R.perime(new Date(1000e3).toISOString(), 120, 1060e3));
  assert.match(R.messageErreur(401), /Clé API refusée/);
  assert.match(R.messageErreur(204), /Station introuvable/);
});

test('écran : direction du vent, tendance de la pression, extrêmes du jour', () => {
  assert.equal(M().cardinal(0), 'N');
  assert.equal(M().cardinal(225), 'SO');
  assert.equal(M().cardinal(350), 'N');
  assert.equal(M().cardinal(null), '');
  const h = 3600e3, t = Date.UTC(2026, 11, 18, 12);
  assert.deepEqual(plain(M().tendancePression([{ t: t - 3 * h, pression: 1015 }, { t: t - h, pression: 1013 }, { t, pression: 1012.2 }], t)), { delta: -2.8, sens: 'baisse' });
  assert.equal(M().tendancePression([{ t, pression: 1012 }], t), null);
  assert.equal(M().tendancePression([{ t: t - 10 * h, pression: 1000 }, { t, pression: 1012 }], t), null, 'pas de mesure vers il y a 3 h');
  const midi = new Date(2026, 11, 18, 12).getTime();
  const e = M().extremesDuJour([{ t: midi - 14 * h, temp: -5 }, { t: midi - 6 * h, temp: 1, tmin: 0.5, tmax: 1.2 }, { t: midi, temp: 4, tmin: 3.8, tmax: 4.3 }], midi);
  assert.deepEqual(plain(e), { min: 0.5, max: 4.3 }, 'la mesure de la veille ne compte pas');
});

test('pluie par heure et par jour à partir du cumul depuis minuit', () => {
  const d = (j, hh, mm = 0) => new Date(2026, 11, j, hh, mm).getTime();
  const s = [{ t: d(17, 22), pluie: 4 }, { t: d(17, 23), pluie: 5 }, { t: d(18, 0, 5), pluie: 0.2 }, { t: d(18, 0, 30), pluie: 1 }, { t: d(18, 1, 10), pluie: 1.5 }];
  assert.deepEqual(plain(M().pluieParTranche(s, 'heure').map((x) => x.mm)), [4, 1, 1, 0.5]);
  assert.deepEqual(plain(M().pluieParTranche(s, 'jour').map((x) => x.mm)), [5, 1.5]);
});

test('prévision Open-Meteo : 24 prochaines heures et 7 jours, libellés en français', () => {
  const u = new URL(M().urlPrevision(45.55, 5.86));
  assert.equal(u.host, 'api.open-meteo.com');
  assert.equal(u.searchParams.get('timezone'), 'Europe/Paris');
  const maintenant = Date.parse('2026-12-18T10:30');
  const heures = Array.from({ length: 48 }, (_, i) => `2026-12-18T${String(i % 24).padStart(2, '0')}:00`).map((x, i) => (i >= 24 ? x.replace('18T', '19T') : x));
  const p = M().lirePrevision({
    current: { weather_code: 61, is_day: 1 },
    hourly: { time: heures, temperature_2m: heures.map(() => 4), precipitation_probability: heures.map(() => 60), weather_code: heures.map(() => 61), is_day: heures.map(() => 1) },
    daily: { time: ['2026-12-18', '2026-12-19'], weather_code: [61, 0], temperature_2m_min: [1, -2], temperature_2m_max: [5, 6] },
  }, maintenant);
  assert.equal(p.heures.length, 24);
  assert.equal(p.heures[0].iso, '2026-12-18T10:00', 'l\'heure en cours reste en tête');
  assert.equal(p.jours[1].min, -2);
  assert.equal(M().temps(p.code)[0], 'Pluie faible');
  assert.equal(M().temps(999)[0], '');
});

test('carte de l\'Accueil sans station reliée', () => {
  assert.match(M().carteAccueil(), /Station météo pas encore reliée/);
  assert.match(M().ageReleve(Date.now() - 5 * 60e3), /il y a 5 min/);
});
