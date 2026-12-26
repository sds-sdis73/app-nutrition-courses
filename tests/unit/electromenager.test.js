// Module « Électroménager » : règles du serveur (supabase/functions/electromenager/regles.js) face à de faux services, puis calculs de l'écran.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { FauxElectrolux, FauxThinQ } = require('./_electro-services');
const app = require('./_app');

const module_ = (f) => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'electromenager', f)).href);
const regles = () => module_('regles.js'), fonctions = () => module_('fonctions.js');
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
  assert.deepEqual([a.id, a.nom, a.modele, a.commandes], ['944_1', 'Four cuisine', 'EOB8S39H', ['START', 'STOP']]);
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

test('four : état lu, arrêt, commande inconnue refusée', async () => {
  const { R, faux, c, a } = await four();
  const e = R.lireFour({ connectionState: 'connected', properties: { reported: faux.four } }, T);
  assert.deepEqual([e.phase, e.programme, e.fin, e.depart, e.consigne, e.temperature, e.porte], ['marche', 'Chaleur tournante', dans(25), dans(-15), 180, 172, 'fermee']);
  await assert.rejects(c.commander(a, 'PAUSE', e), (x) => x.type === 'refus');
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
  assert.deepEqual([a.id, a.nom, a.modele, a.commandes, a.fonctions.differe], ['LV1', 'Lave-vaisselle', 'DF455', ['START', 'STOP', 'WAKE_UP', 'POWER_OFF'], [1, 12, 1, null]]);
  assert.deepEqual(a.fonctions.reglages.map((r) => [r.cle, r.type]), [['preference.rinseLevel', 'choix'], ['preference.mCReminder', 'bool']], 'le programme est en lecture seule');
  const e = R.lireLV(faux.lv, T);
  assert.deepEqual([e.phase, e.libelle, e.programme, e.fin, e.depart, e.porte, e.distance], ['marche', 'Lavage', 'Éco', dans(70), dans(-50), 'fermee', true]);
  await c.commander(a, 'STOP'); assert.ok(R.obtenu('STOP', await c.lire(a)));
  await c.commander(a, 'START'); assert.ok(R.obtenu('START', await c.lire(a)));
  await assert.rejects(c.commander({ ...a, commandes: [] }, 'START'), (x) => x.type === 'refus');
  assert.deepEqual(faux.commandes, ['STOP', 'START']);
  assert.deepEqual(R.lireLV([faux.lv], T).phase, 'marche', 'réponse en liste acceptée');
});

test('four : modes, bornes et réglages tirés de la description de l\'appareil', async () => {
  const { a, faux } = await four(), F = await fonctions();
  const p = Object.fromEntries(a.fonctions.programmes.map((x) => [x.code, x]));
  assert.deepEqual(Object.keys(p).sort(), ['ASSIST_PIZZA_EXPERT_REHEAT', 'GRILL', 'PYRO_CLEAN_NORMAL', 'TRUE_FAN'], 'mode désactivé écarté');
  assert.deepEqual([p.TRUE_FAN.t, p.TRUE_FAN.d, p.TRUE_FAN.surPlace, p.PYRO_CLEAN_NORMAL.surPlace, p.GRILL.s], [[80, 300, 5, 150], [0, 86340, 60, null], false, true, null]);
  assert.deepEqual(a.fonctions.reglages.map((r) => r.cle), ['cavityLight', 'soundVolume'], 'ni réseau, ni désinstallation');
  assert.deepEqual((await regles()).lireFour({ connectionState: 'connected', properties: { reported: faux.four } }, T, a.fonctions).valeurs, { cavityLight: false, soundVolume: 2 });
  assert.ok(F.verifierReglage(a.fonctions, 'soundVolume', 3).reglage);
  for (const [cle, v] of [['soundVolume', 9], ['soundVolume', '3'], ['cavityLight', 'ON'], ['networkInterface.startUpCommand', 'UNINSTALL']]) assert.ok(F.verifierReglage(a.fonctions, cle, v).erreur, cle);
});

test('four : cuisson vérifiée avant tout envoi', async () => {
  const { a } = await four(), F = await fonctions();
  const prep = (d, sonde) => F.preparerCuisson(a.fonctions, d, sonde);
  assert.deepEqual(prep({ programme: 'TRUE_FAN', temperature: 180, duree: 2700, depart: 3600 }).valeurs, [['program', 'TRUE_FAN'], ['targetTemperatureC', 180], ['targetDuration', 2700], ['startTime', 3600]]);
  assert.deepEqual(prep({ programme: 'TRUE_FAN', temperature: 180 }).valeurs.at(-1), ['targetDuration', 0], 'ancienne durée effacée');
  assert.deepEqual(prep({ programme: 'TRUE_FAN', temperature: 180, sonde: 62 }, true).valeurs.at(-1), ['targetFoodProbeTemperatureC', 62]);
  for (const d of [{ programme: 'INCONNU', temperature: 180 }, { programme: 'PYRO_CLEAN_NORMAL' }, { programme: 'TRUE_FAN' }, { programme: 'TRUE_FAN', temperature: 305 }, { programme: 'TRUE_FAN', temperature: 182 }, { programme: 'TRUE_FAN', temperature: 180, duree: 90 }, { programme: 'GRILL', temperature: 200, depart: 600 }, { programme: 'ASSIST_PIZZA_EXPERT_REHEAT', temperature: 340 }]) assert.ok(prep(d).erreur, JSON.stringify(d));
  assert.ok(F.pris(['startTime', 3600], { attente: 3560 }) && !F.pris(['startTime', 3600], { attente: -1 }) && F.pris(['targetDuration', 0], { duree: -1 }));
});

test('four à cavités : commandes imbriquées ; identifiants « 1: » en liste', async () => {
  const { faux, c } = await four(), F = await fonctions();
  const { fonctions: f, commandes } = F.fonctionsFour({ childLock: { access: 'readwrite', type: 'boolean' }, upperOven: { executeCommand: { access: 'write', values: { START: {}, STOPRESET: {} } }, cavityLight: { access: 'readwrite', type: 'boolean' }, reminderTime: { access: 'readwrite', type: 'number', min: 0, max: 86340, step: 60 }, program: { access: 'readwrite', values: { BAKE: { 'upperOven/targetTemperatureC': { access: 'readwrite', min: 30, max: 230, step: 5 } } } } } });
  assert.deepEqual([f.cavite, commandes, f.programmes[0].t, f.reglages.map((r) => r.cle)], ['upperOven', ['START', 'STOP'], [30, 230, 5, null], ['upperOven.cavityLight', 'upperOven.reminderTime', 'childLock']]);
  const b = { id: '1:x', commandes, fonctions: f };
  faux.fetch = c.f; c.f = async (u, o) => (/command$/.test(u) ? (faux.commandes.push(JSON.parse(o.body)), { ok: true, status: 200, json: async () => ({}) }) : faux.fetch(u, o));
  await c.poser(b, 'targetTemperatureC', 200); await c.regler(b, f.reglages[0], true);
  assert.deepEqual(faux.commandes, [{ commands: [{ upperOven: { targetTemperatureC: 200 } }] }, { commands: [{ upperOven: { cavityLight: true } }] }]);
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
  assert.equal(M().cuissonPossible({ marque: 'electrolux', statut: 'ok', etat: { enLigne: true, phase: 'arret', distance: false }, fonctions: { programmes: [{ code: 'X' }] } }), null);
  const noms = (a) => plain(M().commandesPossibles({ statut: 'ok', commandes: ['START', 'STOP'], ...a })).map((c) => c.nom);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { enLigne: true, phase: 'pret' } }), []);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { enLigne: true, phase: 'pause' } }), ['STOP']);
  assert.deepEqual(noms({ marque: 'electrolux', etat: { ...e, enLigne: false } }), []);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: true } }), ['START']);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: false } }), []);
  assert.deepEqual(noms({ marque: 'lg', etat: { enLigne: true, phase: 'pret', distance: true, porte: 'ouverte' } }), []);
});

test('écran : formulaire de cuisson prérempli', () => {
  const p = [{ code: 'GRILL', nom: 'Gril', t: [80, 300, 5, 230], d: [0, 86340, 60, null] }, { code: 'TRUE_FAN', nom: 'Chaleur tournante', t: [80, 300, 5, 150], d: [0, 86340, 60, 1800] }, { code: 'PYRO', nom: 'Pyrolyse', surPlace: true }];
  const a = (etat) => ({ marque: 'electrolux', statut: 'ok', fonctions: { cavite: null, programmes: p }, etat: { enLigne: true, distance: true, cavite: null, ...etat } });
  assert.equal(M().cuissonPossible(a({ phase: 'arret' })), 'lancer');
  assert.equal(M().cuissonPossible(a({ phase: 'marche' })), 'modifier');
  assert.equal(M().cuissonPossible(a({ phase: 'alarme' })), null);
  assert.deepEqual(plain(M().brouillonPour(a({ phase: 'arret', code: 'PYRO' }))), { programme: 'TRUE_FAN', temperature: 150, duree: 1800, depart: null, sonde: null });
  const b = M().brouillonPour(a({ phase: 'marche', code: 'GRILL', cible: 200, duree: 600 }));
  assert.deepEqual([b.temperature, b.duree], [200, 600]);
  assert.equal(M().resumeCuisson(a({}), b), 'Gril, 200 °C, pendant 10 min');
});
