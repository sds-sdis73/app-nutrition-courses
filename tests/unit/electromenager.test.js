// Module « Électroménager » : règles du serveur (supabase/functions/electromenager/regles.js) face à de faux services, puis calculs de l'écran.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { FauxElectrolux, FauxThinQ } = require('./_electro-services');
const app = require('./_app');

const regles = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'electromenager', 'regles.js')).href);
before(() => app.ready);
const M = () => app.modules.electromenager;
const plain = (o) => JSON.parse(JSON.stringify(o));
const T = Date.parse('2026-12-26T18:00:00Z');
const dans = (min) => new Date(T + min * 60e3).toISOString();

async function four() {
  const R = await regles(), faux = new FauxElectrolux(), gardes = [];
  const c = new R.Electrolux({ jetons: { cle: faux.cle, renouvellement: 'r0', acces: null, expire: 0 }, fetch: faux.fetch, auRenouvellement: async (j) => { gardes.push(j); } });
  return { R, faux, c, gardes, a: await c.trouver() };
}
async function lv() {
  const R = await regles(), faux = new FauxThinQ();
  const c = new R.ThinQ({ jetons: { jeton: faux.jeton, client: 'thinq-open-1' }, fetch: faux.fetch });
  return { R, faux, c, a: await c.trouver() };
}

test('Electrolux : jeton renouvelé et gardé, four trouvé parmi les appareils', async () => {
  const { a, gardes } = await four();
  assert.deepEqual(a, { id: '944_1', nom: 'Four cuisine', modele: 'EOB8S39H', commandes: ['STOP'] });
  assert.equal(gardes.length, 1);
  assert.equal(gardes[0].renouvellement, 'r1');
  assert.ok(gardes[0].expire > Date.now() + 3500e3);
});

test('Electrolux : jetons changés par un autre appel repris, sinon liaison expirée ; panne ≠ expiration', async () => {
  const { R, faux, c, a } = await four();
  const bons = { ...c.jetons };
  c.jetons = { ...bons, renouvellement: 'vieux', expire: 0 };
  c.relire = async () => bons;
  assert.equal((await c.lire(a)).phase, 'marche');
  c.jetons = { ...bons, renouvellement: 'vieux', expire: 0 };
  c.relire = async () => null;
  await assert.rejects(c.lire(a), (e) => e instanceof R.ErreurElectro && e.type === 'auth');
  c.jetons = { ...bons, expire: 0 };
  c.f = async () => ({ ok: false, status: 503, json: async () => null });
  await assert.rejects(c.lire(a), (e) => e.type === 'reseau');
  faux.cle = 'autre'; c.f = faux.fetch; c.jetons = bons;
  await assert.rejects(c.lire(a), (e) => e.type === 'auth');
});

test('four : état lu, arrêt possible, jamais de démarrage', async () => {
  const { R, faux, c, a } = await four();
  const e = R.lireFour({ connectionState: 'connected', properties: { reported: faux.four } }, T);
  assert.deepEqual([e.phase, e.programme, e.fin, e.depart, e.consigne, e.temperature, e.porte], ['marche', 'Chaleur tournante', dans(25), dans(-15), 180, 172, 'fermee']);
  await assert.rejects(c.commander(a, 'START', e), /ne se démarre pas/);
  assert.equal(faux.commandes.length, 0);
  await c.commander(a, 'STOP', e);
  assert.deepEqual(faux.commandes, [['appliances/944_1/command', { executeCommand: 'STOPRESET' }]]);
  assert.ok(R.obtenu('STOP', await c.lire(a)));
  faux.muet = true;
  await assert.rejects(c.commander(a, 'STOP', e), (x) => x.type === 'incertain');
  assert.equal(faux.commandes.length, 2, 'une commande sans réponse n\'est pas renvoyée');
});

test('four : deux cavités, minuterie absente, code inconnu, hors ligne', async () => {
  const { R, faux, c, a } = await four();
  const deux = R.lireFour({ connectionState: 'connected', properties: { reported: { upperOven: { applianceState: 'OFF' }, bottomOven: { applianceState: 'RUNNING', program: 'NOUVEAU_MODE', timeToEnd: -1 } } } }, T);
  assert.deepEqual([deux.cavite, deux.phase, deux.programme, deux.fin], ['bottomOven', 'marche', 'Nouveau mode', null]);
  await c.commander(a, 'STOP', deux);
  assert.deepEqual(faux.commandes[0][1], { bottomOven: { executeCommand: 'STOPRESET' } });
  assert.equal(R.lireFour({ connectionState: 'connected', properties: { reported: { applianceState: 'BIZARRE' } } }).phase, 'inconnu');
  assert.deepEqual(R.lireFour({ connectionState: 'Disconnected', properties: { reported: { applianceState: 'OFF' } } }), { enLigne: false });
});

test('LG : appareil et commandes du modèle, état, démarrage et arrêt', async () => {
  const { R, faux, c, a } = await lv();
  assert.deepEqual(a, { id: 'LV1', nom: 'Lave-vaisselle', modele: 'DF455', commandes: ['START', 'STOP'] });
  const e = R.lireLV(faux.lv, T);
  assert.deepEqual([e.phase, e.libelle, e.programme, e.fin, e.depart, e.porte, e.distance], ['marche', 'Lavage', 'Éco', dans(70), dans(-50), 'fermee', true]);
  await c.commander(a, 'STOP'); assert.ok(R.obtenu('STOP', await c.lire(a)));
  await c.commander(a, 'START'); assert.ok(R.obtenu('START', await c.lire(a)));
  await assert.rejects(c.commander({ ...a, commandes: [] }, 'START'), (x) => x.type === 'refus');
  assert.deepEqual(faux.commandes, ['STOP', 'START']);
  assert.deepEqual(R.lireLV([faux.lv], T).phase, 'marche', 'réponse en liste acceptée');
});

test('LG : erreurs traduites, appareil déconnecté, jeton refusé', async () => {
  const { faux, c, a } = await lv();
  faux.erreur = '1222'; assert.deepEqual(await c.lire(a), { enLigne: false });
  faux.erreur = '2301'; await assert.rejects(c.commander(a, 'START'), /démarrage à distance/);
  faux.erreur = '2209'; await assert.rejects(c.commander(a, 'START'), (e) => e.type === 'incertain');
  faux.erreur = null; faux.jeton = 'autre'; await assert.rejects(c.lire(a), (e) => e.type === 'auth');
});

test('hors ligne : le four garde un état marqué incertain, le lave-vaisselle est fini passé son heure', async () => {
  const R = await regles();
  const av = { enLigne: true, phase: 'marche', libelle: 'En marche', fin: dans(-1), depart: dans(-60), alertes: [] };
  const f = R.fusionner('electrolux', av, { enLigne: false }, T);
  assert.deepEqual([f.enLigne, f.phase], [false, 'marche']);
  assert.deepEqual(R.nouveautes('electrolux', av, f, T), []);
  const l = R.fusionner('lg', av, { enLigne: false }, T);
  assert.equal(l.phase, 'fini');
  assert.equal(R.nouveautes('lg', av, l, T).length, 1);
  assert.deepEqual(R.nouveautes('lg', l, R.fusionner('lg', l, { enLigne: false }, T), T), [], 'une seule alerte');
  assert.equal(R.fusionner('lg', { ...av, fin: dans(30) }, { enLigne: false }, T).phase, 'marche');
});

test('alertes : fin, arrêt manuel silencieux, alarme et liquide de rinçage une seule fois', async () => {
  const R = await regles();
  const e = (phase, o = {}) => ({ enLigne: true, phase, libelle: '', fin: null, alertes: [], ...o });
  const types = (m, a, b) => R.nouveautes(m, a, b, T).map((n) => n.type);
  assert.deepEqual(types('electrolux', e('marche', { fin: dans(1) }), e('arret')), ['electro_fini']);
  assert.deepEqual(types('electrolux', e('marche'), e('fini')), ['electro_fini']);
  assert.deepEqual(types('electrolux', e('marche', { fin: dans(40) }), e('arret')), []);
  assert.deepEqual(types('electrolux', e('marche'), e('arret')), [], 'four sans minuterie éteint à la main');
  assert.deepEqual(types('lg', e('marche', { fin: dans(10) }), e('arret')), ['electro_fini']);
  assert.deepEqual(types('lg', e('marche', { fin: dans(-600) }), e('fini')), [], 'fin trop ancienne');
  assert.deepEqual(types('lg', e('marche'), e('alarme')), ['electro_alerte']);
  assert.deepEqual(types('lg', e('pret'), e('pret', { alertes: ['x'] })), ['electro_alerte']);
  assert.deepEqual(types('lg', e('pret', { alertes: ['x'] }), e('pret', { alertes: ['x'] })), []);
  assert.deepEqual(types('lg', null, e('fini')), []);
});

test('écran : temps restant, avancement et boutons', () => {
  const e = { enLigne: true, phase: 'marche', fin: dans(42), depart: dans(-42), alertes: [] };
  assert.match(M().resumeTemps(e, T), /^Encore 42 min · fin vers \d+ h \d\d$/);
  assert.equal(M().resumeTemps({ phase: 'marche', depart: dans(-95) }, T), 'Depuis 1 h 35, sans minuterie');
  assert.equal(M().progres(e, T), 50);
  const noms = (a) => plain(M().commandesPossibles({ statut: 'ok', commandes: ['START', 'STOP'], ...a })).map((c) => c.nom);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { enLigne: true, phase: 'pret' } }), []);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { enLigne: true, phase: 'pause' } }), ['STOP']);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { ...e, enLigne: false } }), []);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: true } }), ['START']);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: false } }), []);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: true, porte: 'ouverte' } }), []);
});
