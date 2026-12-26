// Module « Robot » : protocole, carte et règles (supabase/functions/robot/regles.js) face à un faux nuage, puis calculs de l'écran.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { FauxNuage, L, H } = require('./_robot-nuage');
const app = require('./_app');

const regles = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'robot', 'regles.js')).href);
before(() => app.ready);
const M = () => app.modules.robot;
const plain = (o) => JSON.parse(JSON.stringify(o));

async function relie() {
  const R = await regles();
  const faux = new FauxNuage();
  const nuage = new R.Nuage({ fetch: faux.fetch });
  await nuage.connexion(faux.email, faux.mdp);
  const [robot] = await nuage.appareils();
  return { R, faux, nuage, robot };
}

test('connexion : une seule tentative, mot de passe faux signalé, robot retrouvé', async () => {
  const { R, faux, robot } = await relie();
  assert.deepEqual(robot, { did: '555', modele: 'dreame.vacuum.r2338a', nom: 'Robot', version: '4.3.9_1400', hote: '10000', uid: 'U1', enLigne: true });
  const n = faux.connexions;
  await assert.rejects(new R.Nuage({ fetch: faux.fetch }).connexion(faux.email, 'faux'), (e) => e.type === 'identifiants');
  assert.equal(faux.connexions, n + 1, 'pas de nouvel essai : le compte se bloquerait');
  assert.equal(R.hoteDe('10000.mt.eu.iot.dreame.tech:19973'), '10000');
  assert.equal(R.hoteDe('../x'), '10000');
});

test('jetons : renouvelés avant l\'échéance, repris si un autre appel les a changés, sinon reconnexion', async () => {
  const { R, faux, nuage, robot } = await relie();
  let gardes = null;
  nuage.auRenouvellement = async (j) => { gardes = j; };
  nuage.jetons.expire = Date.now();
  await nuage.cache(robot, ['3.1']);
  assert.equal(gardes.renouvellement, faux.renouvellement);
  const bons = { ...nuage.jetons };
  nuage.jetons = { ...bons, renouvellement: 'perime', expire: 0 };
  nuage.relire = async () => bons;
  assert.equal((await nuage.cache(robot, ['3.1']))['3.1'], 100);
  nuage.jetons = { ...bons, renouvellement: 'perime', expire: 0 };
  nuage.relire = async () => null;
  await assert.rejects(nuage.cache(robot, ['3.1']), (e) => e instanceof R.ErreurRobot && e.type === 'auth');
});

test('carte : chiffrée, pièces nommées, position, murs et réglages par pièce', async () => {
  const { nuage, robot, R } = await relie();
  const c = await nuage.carte(robot);
  assert.equal(c.id, 7);
  assert.deepEqual(c.pieces.map((p) => p.nom), ['Salon', 'Cuisine', 'Chambre principale', 'Salle d\'eau']);
  assert.equal(c.pieces[0].m2, 18);
  let n = 0; for (let i = 1; i < c.px.length; i += 2) n += c.px[i];
  assert.equal(n, L * H, 'l\'image compressée couvre toute la grille');
  assert.ok(c.px.includes(R.MUR));
  assert.deepEqual(c.interdits, [[-1000, -1500, 0, -500]]);
  assert.deepEqual([c.robot.x, c.base.x], [-3700, -3700]);
  assert.deepEqual(c.reglages[4], [2, 27, 2, 4, 1, 2]);
  assert.equal(R.decoderCarte('pas une carte'), null);
  const e = await nuage.cartes(robot);
  assert.equal(e.length, 1); assert.equal(e[0].nom, 'Rez-de-chaussée'); assert.ok(e[0].courante);
});

test('trajet : segments relatifs et absolus', async () => {
  const R = await regles();
  assert.deepEqual(R.lireTrace('S100,100L10,0L0,5M50,50W1,1l2,2'), [[100, 100, 110, 100, 110, 105], [1, 1, 2, 2]]);
});

test('un mode différent par pièce : aspirer le salon, aspirer et laver la cuisine', async () => {
  const { R, faux, nuage, robot } = await relie();
  const r = await R.lancer(nuage, robot, { type: 'pieces', pieces: [{ id: 1, mode: 'aspirer', aspiration: 2, eau: 1, passages: 1, trajet: 1 }, { id: 2, mode: 'les_deux', aspiration: 1, eau: 3, passages: 2, trajet: 3 }] });
  assert.deepEqual(r, { confirme: true });
  const a = faux.actions().filter(([n]) => n !== '6.1');
  assert.deepEqual(a[0], ['ecrire', { '4.50': '{"k":"SmartHost","v":0}' }], 'le mode automatique est coupé, sinon il ignore les réglages');
  assert.deepEqual(a[1], ['ecrire', { 4.26: 1 }]);
  assert.equal(a[2][0], '6.2');
  assert.deepEqual(JSON.parse(a[2][1][0].value).customeClean, [[1, 2, 5, 1, 0, 1], [2, 1, 27, 2, 2, 3], [3, 0, 5, 1, 0, 1], [4, 2, 27, 2, 1, 2]], 'toutes les pièces, les autres inchangées');
  assert.equal(a[3][0], '4.1');
  assert.deepEqual(a[3][1], [{ piid: 1, value: 18 }, { piid: 10, value: '{"selects":[[1,1,2,1,1],[2,2,1,3,1]]}' }]);
  assert.equal(a.length, 4);
});

test('rien ne démarre si les réglages ne sont pas confirmés ; un départ sans réponse n\'est pas renvoyé', async () => {
  const { R, faux, nuage, robot } = await relie();
  const demande = { type: 'pieces', pieces: [{ id: 2, mode: 'laver' }] };
  faux.muet.add('6.2');
  await assert.rejects(R.lancer(nuage, robot, demande), /rien n'a été lancé/);
  assert.ok(!faux.actions().some(([n]) => n === '4.1'));
  faux.muet.clear(); faux.muet.add('4.1'); faux.appels = [];
  assert.deepEqual(await R.lancer(nuage, robot, demande), { confirme: false });
  assert.equal(faux.actions().filter(([n]) => n === '4.1').length, 1);
});

test('zones et logement entier : réglages généraux, autres bits du mode conservés', async () => {
  const { R, faux, nuage, robot } = await relie();
  faux.props['4.26'] = 1;
  await R.lancer(nuage, robot, { type: 'zones', zones: [[1000, 900, 0, 0]], mode: 'laver', aspiration: 0, eau: 3, passages: 2 });
  let a = faux.actions();
  assert.deepEqual(a[1], ['ecrire', { 4.4: 0, 4.23: (16 << 16) | (20 << 8) | 1, 28.1: 27, 4.26: 0 }]);
  assert.deepEqual(JSON.parse(a[2][1][1].value), { areas: [[0, 0, 1000, 900, 2, 0, 3]] });
  await assert.rejects(R.lancer(nuage, robot, { type: 'tout', mode: 'auto' }), /déjà en cours/);
  faux.props['4.7'] = 0; faux.appels = [];
  await R.lancer(nuage, robot, { type: 'tout', mode: 'auto' });
  a = faux.actions();
  assert.deepEqual(a, [['ecrire', { '4.50': '{"k":"SmartHost","v":1}' }], ['2.1', []]]);
  faux.props['4.7'] = 0; faux.props['3.1'] = 9;
  await assert.rejects(R.lancer(nuage, robot, { type: 'tout', mode: 'aspirer' }), /Batterie/);
});

test('demandes invalides refusées', async () => {
  const R = await regles();
  for (const n of [null, { type: 'pieces', pieces: [] }, { type: 'pieces', pieces: [{ id: 1, mode: 'x' }] }, { type: 'pieces', pieces: [{ id: 1, mode: 'laver' }, { id: 1, mode: 'laver' }] }, { type: 'zones', mode: 'laver', zones: [[0, 0, 50, 900]] }, { type: 'tout', mode: 'constructor' }]) assert.throws(() => R.validerNettoyage(n), R.ErreurRobot);
  const carte = { pieces: [{ id: 1 }] };
  assert.throws(() => R.reglagesPieces(carte, [{ id: 9, mode: 'laver' }]), /n'existe plus/);
  assert.deepEqual(R.reglagesPieces(carte, [{ id: 1, mode: 'laver', aspiration: 1, eau: 2, passages: 1, trajet: 2 }], { humidite: false, trajet: true }), [[1, 1, 3, 1, 1, 0x22]]);
});

test('commandes simples et commandes inconnues', async () => {
  const { R, faux, nuage, robot } = await relie();
  await R.commander(nuage, robot, 'secher');
  await R.commander(nuage, robot, 'usure', 'filtre');
  assert.deepEqual(faux.actions(), [['4.4', [{ piid: 10, value: '3,1' }]], ['11.1', []]]);
  await assert.rejects(R.commander(nuage, robot, 'toString'), /inconnue/);
  await assert.rejects(R.commander(nuage, robot, 'effacer', 12), /inconnue/, 'une brosse bloquée ne s\'efface pas à distance');
});

test('état, alertes et notifications', async () => {
  const { R, faux, nuage, robot } = await relie();
  const lire = async () => R.lireEtat(await nuage.cache(robot, R.CLES_ETAT));
  const repos = await lire();
  assert.equal(repos.libelle, 'Chargé, à la base'); assert.equal(repos.batterie, 100); assert.equal(repos.global.mode, 'aspirer'); assert.deepEqual(repos.alertes, []);
  await R.lancer(nuage, robot, { type: 'tout', mode: 'auto' });
  const actif = await lire();
  assert.ok(actif.tache); assert.equal(actif.progres, 22);
  Object.assign(faux.props, { 2.2: 12, 2.1: 4, 27.2: 1 });
  const panne = await lire();
  assert.equal(panne.erreur.titre, 'Brosse principale bloquée');
  assert.deepEqual(R.nouveautes(actif, panne).map((x) => x.cle), ['e12', 'sale']);
  assert.deepEqual(R.nouveautes(panne, panne), []);
  Object.assign(faux.props, { 2.2: 0, 2.1: 6, 27.2: 0, 4.7: 0 });
  assert.deepEqual(R.nouveautes(actif, await lire()).map((x) => x.type), ['robot_fini']);
  assert.deepEqual(R.nouveautes(null, panne), []);
});

test('réglages : seuls ceux du robot, valeurs contrôlées, heures calmes, usure, programmes du robot', async () => {
  const { R, nuage, robot } = await relie();
  const p = await nuage.lire(robot, R.CLES_REGLAGES);
  const l = R.lireReglages(p);
  assert.equal(l.liste.find((x) => x.cle === 'eauChaude').valeur, 1);
  assert.deepEqual(l.calme, { actif: true, debut: '22:00', fin: '08:00' });
  assert.deepEqual(R.lireReglages({}).liste, []);
  assert.deepEqual(R.ecritureReglage('eauChaude', 0, p), { '4.50': '{"k":"HotWash","v":0}' });
  assert.throws(() => R.ecritureReglage('volume', 101, p));
  assert.throws(() => R.ecritureReglage('constructor', 1, p));
  assert.equal(JSON.parse(R.ecritureCalme({ actif: false, debut: '21:00', fin: '07:30' }, p)['5.4'])[0].st, '21:00');
  assert.deepEqual(R.lireUsure(p).find((x) => x.cle === 'filtre'), { cle: 'filtre', nom: 'Filtre', pct: 12, heures: 18 });
  assert.deepEqual(R.lireProgrammesRobot(p['8.2']), [{ id: '3', actif: true, heure: '09:30', jours: [0, 4], repete: true }]);
  const h = await nuage.historique(robot);
  assert.deepEqual(h[0], { debut: 1766700000000, minutes: 48, m2: 52, fini: true }); assert.equal(h[1].fini, false);
});

test('carte modifiée : nom d\'une pièce, zones interdites', async () => {
  const { R, faux, nuage, robot } = await relie();
  await nuage.majCarte(robot, R.ecritureNom(await nuage.carte(robot), 3, 'Chambre Élise'));
  assert.deepEqual((await nuage.carte(robot)).pieces.map((p) => p.nom).slice(2), ['Chambre Élise', 'Salle d\'eau']);
  assert.deepEqual(R.ecritureInterdits({ murs: [[0, 0, 500, 0]], interdits: [[500, 500, 0, 0]], sansSerpillere: [] }), { vw: { line: [[0, 0, 500, 0]], rect: [[0, 0, 500, 500]], mop: [] } });
  assert.throws(() => R.ecritureInterdits({ murs: [[0, 0, 5, 0]] }));
  assert.ok(faux);
});

test('programmes : heure de Paris, jour, une seule fois, passage de minuit', async () => {
  const R = await regles();
  const lundi9h02 = new Date('2026-12-28T08:02:00Z');
  const p = { actif: true, heure: '09:00', jours: [0], dernier_le: null };
  assert.ok(R.programmeDu(p, lundi9h02));
  assert.ok(!R.programmeDu({ ...p, actif: false }, lundi9h02));
  assert.ok(!R.programmeDu({ ...p, jours: [1] }, lundi9h02));
  assert.ok(!R.programmeDu({ ...p, dernier_le: '2026-12-28T08:00:30Z' }, lundi9h02));
  assert.ok(!R.programmeDu(p, new Date('2026-12-28T07:59:00Z')));
  assert.ok(!R.programmeDu(p, new Date('2026-12-28T08:15:00Z')));
  assert.ok(R.programmeDu({ ...p, heure: '23:58', jours: [6] }, new Date('2026-12-27T23:01:00Z')), 'dimanche 23 h 58, vu lundi à 0 h 01');
  assert.ok(R.programmeDu(p, new Date('2027-06-28T07:02:00Z')), 'heure d\'été');
});

// --- Écran (src/js/modules/robot.js) ---
test('écran : résumés d\'un nettoyage et d\'un horaire', () => {
  const pieces = [{ id: 1, nom: 'Salon' }, { id: 2, nom: 'Cuisine' }];
  assert.equal(M().resumeNettoyage({ type: 'pieces', pieces: [{ id: 1, mode: 'aspirer' }, { id: 2, mode: 'les_deux' }] }, pieces), 'Aspirer : Salon · Aspirer et laver : Cuisine');
  assert.equal(M().resumeReglage({ mode: 'les_deux', aspiration: 2, eau: 3, passages: 2, trajet: 1 }), 'Aspirer et laver · fort · eau : beaucoup · 2 passages');
  assert.equal(M().resumeHoraire({ heure: '09:30', jours: [4, 0] }), 'Lun, ven à 9 h 30');
  assert.equal(M().resumeHoraire({ heure: null, jours: [] }), 'Sans horaire');
});

test('écran : réglage lu sur la carte puis renvoyé à l\'identique au robot', async () => {
  const R = await regles();
  const lu = [2, 27, 2, 4, 1, 2];
  const r = plain(M().reglageRobot(lu));
  assert.deepEqual(r, { mode: 'laver', aspiration: 2, eau: 3, passages: 2, trajet: 2 });
  assert.deepEqual(R.reglagesPieces({ pieces: [{ id: 4 }], reglages: { 4: lu } }, [{ id: 4, ...r }]), [[4, 2, 27, 2, 1, 2]]);
  assert.equal(M().reglageRobot(undefined), null);
});

test('écran : un doigt sur la carte retrouve la bonne pièce, quelle que soit l\'orientation', async () => {
  const { nuage, robot } = await relie();
  const c = await nuage.carte(robot);
  const grille = M().developper(c);
  for (const rotation of [0, 90, 180, 270]) {
    const g = M().geometrie({ ...c, rotation });
    for (const p of c.pieces) {
      const [a, b] = g.vers(p.x, p.y);
      assert.ok(a > 0 && b > 0 && a < g.l && b < g.h);
      const [x, y] = g.depuis(a, b);
      assert.ok(Math.abs(x - p.x) <= 1 && Math.abs(y - p.y) <= 1, `aller-retour à ${rotation}°`);
      assert.equal(M().pieceEn(c, grille, x, y), p.id);
    }
  }
  assert.equal(M().pieceEn(c, grille, 99999, 0), null);
});

test('écran : demande envoyée, acceptée par les règles du serveur', async () => {
  const R = await regles();
  const g = { mode: 'auto', aspiration: 1, eau: 2, passages: 1, trajet: 1 };
  const d = plain(M().demandeActuelle('pieces', { 1: { ...g, mode: 'aspirer' }, 2: { ...g, mode: 'les_deux' } }, [], g));
  assert.deepEqual(R.validerNettoyage(d).pieces.map((p) => [p.id, p.mode]), [[1, 'aspirer'], [2, 'les_deux']]);
  assert.equal(R.validerNettoyage(plain(M().demandeActuelle('zones', {}, [[0, 0, 900, 900]], g))).mode, 'aspirer');
  assert.equal(R.validerNettoyage(plain(M().demandeActuelle('tout', {}, [], g))).mode, 'auto');
});

// --- Carte modifiée, pilotage manuel, rinçage ---
test('couper et réunir : coupe prolongée jusqu\'aux murs, refus du robot expliqués', async () => {
  const { R, faux, nuage, robot } = await relie();
  const c = await nuage.carte(robot);
  const m = R.modificationCarte('couper', { id: 1, trait: [-1500, -1000, -1500, 0] }, c);
  assert.deepEqual(m.touchees, [1]);
  const [x0, y0, x1, y1, id] = m.donnees.dsrid;
  assert.equal(id, 1); assert.equal(m.donnees.mapid, 7);
  assert.deepEqual([x0, x1], [-1500, -1500]);
  assert.ok(Math.abs(y0 - -2900) <= 50 && Math.abs(y1 - 1100) <= 50, `de mur à mur : ${y0} à ${y1}`);
  await R.modifierCarte(nuage, robot, m);
  assert.equal((await nuage.carte(robot)).pieces.length, 5);
  await assert.rejects(R.modifierCarte(nuage, robot, R.modificationCarte('couper', { id: 2, trait: [900, -2500, 900, -1000] }, c)), /trop petite/);
  assert.throws(() => R.modificationCarte('couper', { id: 2, trait: [-1500, -1000, -1500, 0] }, c), /ne traverse pas/);
  await R.modifierCarte(nuage, robot, R.modificationCarte('reunir', { ids: [1, 2] }, c));
  assert.ok(!(await nuage.carte(robot)).pieces.some((p) => p.id === 2));
  await assert.rejects(R.modifierCarte(nuage, robot, R.modificationCarte('reunir', { ids: [3, 4] }, c)), /ne se touchent pas/);
  assert.throws(() => R.modificationCarte('reunir', { ids: [1, 1] }, c), /deux pièces/);
  assert.throws(() => R.modificationCarte('couper', { id: 1 }, { ...c, nouvelle: true }), /nouvelle carte/);
  assert.ok(faux);
});

test('ordre des pièces : fixé, retiré, second format', async () => {
  const { R, nuage, robot } = await relie();
  await R.modifierCarte(nuage, robot, R.modificationCarte('ordre', { ids: [3, 1, 2, 4] }, await nuage.carte(robot)));
  const c = await nuage.carte(robot);
  assert.deepEqual(plain(M().ordrePieces(c)), [3, 1, 2, 4]);
  await R.modifierCarte(nuage, robot, R.modificationCarte('ordre', { ids: [] }, c));
  assert.deepEqual(plain(M().ordrePieces(await nuage.carte(robot))), []);
  const v2 = { ...c, ordre2: { 1: 2, 2: 1 } };
  assert.deepEqual(R.modificationCarte('ordre', { ids: [2, 1] }, v2).donnees, { cleanareaorder: [{ 2: 1 }, { 1: 2 }] });
  assert.deepEqual(plain(M().ordrePieces(v2)), [2, 1]);
  assert.throws(() => R.modificationCarte('ordre', { ids: [] }, v2));
});

test('carte refaite : départ, réponse attendue, et refus de lancer une demande faite sur une autre carte', async () => {
  const { R, faux, nuage, robot } = await relie();
  await assert.rejects(R.lancer(nuage, robot, { type: 'pieces', carte: 8, pieces: [{ id: 1, mode: 'aspirer' }] }), /autre carte/);
  await assert.rejects(R.lancer(nuage, robot, { type: 'zones', carte: 8, zones: [[0, 0, 900, 900]], mode: 'aspirer' }), /autre carte/);
  assert.ok(!faux.actions().some(([n]) => n === '4.1'));
  assert.equal((await nuage.carte(robot)).nouvelle, false);
  assert.deepEqual(await R.cartographier(nuage, robot), { confirme: true });
  assert.deepEqual(faux.actions().at(-1), ['4.1', [{ piid: 1, value: 21 }]]);
  assert.equal((await nuage.carte(robot)).nouvelle, true);
  await assert.rejects(R.cartographier(nuage, robot), /en cours/);
});

test('pilotage manuel : vitesses bornées, refusé pendant un ménage', async () => {
  const { R, faux, nuage, robot } = await relie();
  await R.piloter(nuage, robot, 'debut'); await R.piloter(nuage, robot, 'gauche');
  const envois = faux.actions().map(([, v]) => JSON.parse(v['4.15']));
  assert.deepEqual(envois.map((e) => [e.spdv, e.spdw, e.audio]), [[0, 0, 'true'], [0, 45, 'false']]);
  await assert.rejects(R.piloter(nuage, robot, 'toString'), /inconnu/);
  faux.props['4.7'] = 1;
  await assert.rejects(R.piloter(nuage, robot, 'debut'), /en cours/);
});

test('rinçage des serpillières : règle et valeur écrites ensemble, mode conservé', async () => {
  const { R, nuage, robot } = await relie();
  const p = await nuage.lire(robot, R.CLES_REGLAGES);
  const lu = (q) => R.lireReglages(q).liste.find((x) => x.cle === 'frequenceLavage')?.valeur;
  assert.equal(lu(p), 120);
  const v = R.ecritureReglage('frequenceLavage', 215, p);
  assert.deepEqual(v, { '4.50': '{"k":"BackWashType","v":2}', 4.23: (16 << 16) | (15 << 8) | 2 });
  await nuage.ecrire(robot, v);
  assert.equal(lu(await nuage.lire(robot, R.CLES_REGLAGES)), 215);
  assert.equal(R.ecritureReglage('frequenceLavage', 300, p)['4.23'], (16 << 16) | 2);
  assert.equal(lu({ ...p, 4.23: undefined }), undefined);
});

// --- Suivi par pièce ---
const T0 = Date.parse('2026-12-28T09:00:00Z'), MIN = 60e3, JOUR = 1440 * MIN;
const etatDe = (R, faux) => R.lireEtat(faux.props);
async function menage(R, faux, nuage, robot, suivi, t, fini) {
  let s = R.suiviEtat(suivi, etatDe(R, faux), t + 5 * MIN).suivi;
  faux.finir(fini, t);
  const r = R.suiviEtat(s, etatDe(R, faux), t + 40 * MIN);
  assert.equal(r.besoin, 'historique');
  return R.suiviFin(r.suivi, await nuage.historique(robot), t + 40 * MIN);
}

test('suivi : ménage de Tribu compté pièce par pièce selon le mode, pas s\'il est interrompu', async () => {
  const { R, faux, nuage, robot } = await relie();
  const carte = await nuage.carte(robot);
  const n = R.validerNettoyage({ type: 'pieces', carte: 7, pieces: [{ id: 1, mode: 'aspirer' }, { id: 2, mode: 'laver' }, { id: 3, mode: 'les_deux' }] });
  await R.lancer(nuage, robot, n);
  let s = await menage(R, faux, nuage, robot, R.suiviDepart(null, n, carte, T0), T0, 1);
  const le = new Date(T0).toISOString();
  assert.deepEqual(s.cartes[7], { 1: { aspire: le }, 2: { lave: le }, 3: { aspire: le, lave: le } });
  assert.equal(s.encours, null); assert.equal(s.passages.length, 1);
  await R.lancer(nuage, robot, { type: 'tout', mode: 'aspirer' });
  s = await menage(R, faux, nuage, robot, R.suiviDepart(s, R.validerNettoyage({ type: 'tout', mode: 'aspirer' }), carte, T0 + JOUR), T0 + JOUR, 0);
  assert.equal(s.cartes[7][1].aspire, le, 'interrompu : la date ne bouge pas');
  assert.equal(s.passages[0].fini, false);
  // Relancé trois minutes plus tard : l'interruption déjà notée n'est pas reprise pour le nouveau ménage.
  const suite = R.suiviDepart(s, { type: 'tout', mode: 'aspirer' }, carte, T0 + JOUR + 3 * MIN);
  const attente = R.suiviFin({ ...suite, encours: { ...suite.encours, vu: true, fin: T0 + JOUR + 30 * MIN } }, await nuage.historique(robot), T0 + JOUR + 31 * MIN);
  assert.ok(attente.encours); assert.equal(attente.passages.length, 2);
});

test('suivi : ménage lancé hors de Tribu, cartographie ignorée, départ qui n\'a jamais eu lieu', async () => {
  const { R, faux, nuage, robot } = await relie();
  await R.lancer(nuage, robot, { type: 'pieces', pieces: [{ id: 2, mode: 'les_deux' }] });
  const r = R.suiviEtat(null, etatDe(R, faux), T0 + 7 * MIN);
  assert.equal(r.besoin, 'pieces'); assert.equal(r.suivi.encours.debut, T0);
  const s = R.suiviPieces(r.suivi, await nuage.carte(robot), etatDe(R, faux).global);
  assert.deepEqual(s.encours.pieces, [[2, 'les_deux']]);
  const fini = await menage(R, faux, nuage, robot, s, T0, 1);
  assert.deepEqual(Object.keys(fini.cartes[7]), ['2']);
  await R.cartographier(nuage, robot);
  assert.equal(R.suiviEtat(fini, etatDe(R, faux), T0 + JOUR).suivi, fini, 'une cartographie n\'est pas un ménage');
  faux.props['4.7'] = 0;
  const parti = R.suiviDepart(fini, { type: 'tout', mode: 'auto' }, null, T0 + JOUR);
  const { suivi: x } = R.suiviEtat(parti, etatDe(R, faux), T0 + JOUR + 21 * MIN);
  const attente = R.suiviFin(x, [], T0 + JOUR + 22 * MIN);
  assert.ok(attente.encours, 'l\'historique peut arriver plus tard');
  assert.equal(R.suiviEtat(attente, etatDe(R, faux), T0 + JOUR + 22.5 * MIN).besoin, null, 'au plus une lecture par minute');
  const perdu = R.suiviFin(attente, [], T0 + JOUR + 45 * MIN);
  assert.equal(perdu.encours, null); assert.equal(perdu.passages.length, 1);
});

test('suivi : retards, délais, oubli après une coupe, bilan du dimanche, même calcul à l\'écran', async () => {
  const { R, nuage, robot } = await relie();
  const c = await nuage.carte(robot);
  const iso = (j) => new Date(T0 - j * JOUR).toISOString();
  let s = { depuis: iso(20), encours: null, passages: [{ le: iso(2), fini: true, pieces: [], m2: 30 }, { le: iso(3), fini: false, pieces: [], m2: 4 }, { le: iso(12), fini: true, pieces: [], m2: 50 }], cartes: { 7: { 1: { aspire: iso(2) }, 2: { aspire: iso(15), lave: iso(8) }, 3: { aspire: iso(8) } } } };
  s = R.suiviDelai(s, c, 3, 14, T0);
  assert.throws(() => R.suiviDelai(s, c, 3, 4), /Délai/);
  const l = R.piecesEnRetard(s, c, T0);
  assert.deepEqual(l, [{ id: 4, nom: 'Salle d\'eau', jours: 20 }, { id: 2, nom: 'Cuisine', jours: 8 }]);
  assert.deepEqual(plain(M().suiviPieces(s, c, T0)).filter((p) => p.retard).map((p) => p.id), [2, 4]);
  assert.equal(R.bilanSemaine(s, c, T0).corps, '1 ménage terminé, 34 m², 1 interrompu. À faire : Salle d\'eau (20 j), Cuisine (8 j).');
  assert.equal(R.bilanSemaine(null, c), null);
  assert.ok(R.heureBilan(new Date('2026-12-27T17:04:00Z'))); assert.ok(!R.heureBilan(new Date('2026-12-27T17:16:00Z'))); assert.ok(!R.heureBilan(new Date('2026-12-28T17:04:00Z')));
  assert.deepEqual(Object.keys(R.suiviOublier(s, 7, [2]).cartes[7]), ['1', '3']);
  assert.deepEqual(R.suiviOublier(s, 7).cartes, {});
  assert.equal(M().ilYA(new Date(Date.now() - 3 * JOUR).toISOString()), 'il y a 3 jours');
});
