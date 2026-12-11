// Notifications : réglages par personne, règles de la fonction send-reminders, rappels d'agenda et de tâches.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const app = require('./_app');

const N = app.modules.notifications;
const regles = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'supabase', 'functions', 'send-reminders', 'regles.js')).href);
const plain = (x) => JSON.parse(JSON.stringify(x));
// Les valeurs viennent du bac à sable de la page (autre « realm ») : comparaison sur leur copie JSON.
const eq = (a, b, msg) => assert.deepEqual(plain(a), plain(b), msg);

test('notifications : la liste des types et les règles du client sont celles de la fonction send-reminders', async () => {
  const R = await regles();
  eq(plain(N.TYPES_NOTIF), plain(R.TYPES_NOTIF));
  eq(plain(N.PREFS_DEFAUT), plain(R.PREFS_DEFAUT));
  const cas = [[null, null], [null, { seance: false, courses_day: 2 }], [{ types: { seance: true, agenda_modifs: true, perso: false }, silence_debut: 23, silence_fin: 6, regrouper: false }, { seance: false }],
    [{ silence_actif: false, rappel_min: 120 }, {}]];
  for (const [l, a] of cas) eq(plain(N.prefsEffectives(l, a)), plain(R.prefsEffectives(l, a)));
  for (const h of [0, 6, 7, 12, 21, 22, 23]) for (const p of cas.map(([l, a]) => R.prefsEffectives(l, a))) assert.equal(N.enSilence(p, h), R.enSilence(p, h));
  for (const t of ['briefing', 'bilan', 'batch', 'congel', 'planning', 'messages']) assert.ok(!R.TYPES_NOTIF.some((x) => x.type === t), `type retiré : ${t}`);
});

test('notifications : réglage par personne, puis ancien réglage de l\'abonnement, puis valeur par défaut', () => {
  const p0 = N.prefsEffectives(null, null);
  assert.equal(p0.types.evenements, true);
  assert.equal(p0.types.agenda_modifs, false, 'peu de notifications par défaut');
  assert.equal(p0.types.courses_modif, false);
  assert.equal(p0.silence_actif, true);
  eq([p0.silence_debut, p0.silence_fin, p0.rappel_min], [22, 7, 60]);
  const p1 = N.prefsEffectives(null, { seance: false, courses_day: 2, courses_hour: 18 });
  assert.equal(p1.types.seance, false, 'ancien réglage repris');
  eq([p1.courses_day, p1.courses_hour], [2, 18]);
  const p2 = N.prefsEffectives({ types: { seance: true, perso: false }, courses_day: 4 }, { seance: false, courses_day: 2 });
  assert.equal(p2.types.seance, true, 'la ligne notif_prefs l\'emporte');
  assert.equal(p2.types.perso, false, 'type déclaré par un autre module');
  assert.equal(p2.courses_day, 4);
  assert.equal(N.veut(p2, 'perso'), false);
  assert.equal(N.veut(p2, 'inconnu'), true);
  assert.equal(N.veut({ types: { test: false } }, 'test'), true, 'le test passe toujours');
  eq(plain(N.prefsAnciennes(p2)), { courses: true, seance: true, dispos: true, courses_day: 4, courses_hour: 9 });
});

test('notifications : heures de silence, y compris quand elles passent minuit', () => {
  const nuit = { silence_actif: true, silence_debut: 22, silence_fin: 7 };
  eq([21, 22, 23, 0, 6, 7, 12].map((h) => N.enSilence(nuit, h)), [false, true, true, true, true, false, false]);
  const sieste = { silence_actif: true, silence_debut: 13, silence_fin: 15 };
  eq([12, 13, 14, 15].map((h) => N.enSilence(sieste, h)), [false, true, true, false]);
  assert.equal(N.enSilence({ ...nuit, silence_actif: false }, 23), false);
  assert.equal(N.enSilence({ silence_actif: true, silence_debut: 8, silence_fin: 8 }, 8), false, 'plage vide');
  assert.equal(N.libelleSilence(nuit), 'de 22 h à 7 h');
});

test('notifications : types déclarés par les modules ajoutés au groupe « Autres »', () => {
  const l = N.typesAffiches([{ type: 'taches', libelle: 'Doublon' }, { type: 'poele_alerte', libelle: 'Alerte du poêle' }]);
  assert.equal(l.filter((t) => t.type === 'taches').length, 1);
  assert.equal(l.at(-1).type, 'poele_alerte');
  assert.equal(l.at(-1).groupe, 'autres');
});

test('send-reminders : rappel dû au plus tôt d\'un passage du cron, jamais après l\'événement', async () => {
  const R = await regles();
  const evt = 14 * 60 + 30; // 14 h 30
  assert.equal(R.rappelDu(evt, 12 * 60, 60), false, '12 h : trop tôt');
  assert.equal(R.rappelDu(evt, 13 * 60, 60), true, '13 h : dernier passage avant 13 h 30');
  assert.equal(R.rappelDu(evt, 14 * 60, 60), true);
  assert.equal(R.rappelDu(evt, 15 * 60, 60), false, 'passé');
});

test('send-reminders : notifications d\'un même passage regroupées en une seule', async () => {
  const R = await regles();
  const m = [{ type: 'seance', title: 'Séance dans une heure', body: 'Course à 18:00', url: './#forme' }, { type: 'evenements', title: 'Dentiste', body: 'Demain à 14 h', url: './#agenda' }];
  assert.equal(R.regrouper([], true).length, 0);
  eq(R.regrouper(m.slice(0, 1), true), [{ title: 'Séance dans une heure', body: 'Course à 18:00', url: './#forme', tag: 'seance' }]);
  const g = R.regrouper(m, true);
  assert.equal(g.length, 1);
  assert.equal(g[0].title, 'Tribu · 2 nouvelles');
  assert.equal(g[0].body, '• Séance dans une heure : Course à 18:00\n• Dentiste : Demain à 14 h');
  assert.equal(R.regrouper(m, false).length, 2, 'regroupement désactivé');
});

test('rappels : événements à venir avec heure, tâches datées le matin, repas et séances exclus', () => {
  const maintenant = new Date(2026, 9, 21, 12, 5);
  const r = N.rappelsAgenda([
    { id: 'e1', source: 'agenda', date: '2026-10-21', heure: '14:30', titre: 'Pédiatre', detail: 'Zoé', membres: ['z'] },
    { id: 'e2', source: 'agenda', date: '2026-10-21', heure: '09:00', titre: 'Passé' },
    { id: 'e3', source: 'agenda', date: '2026-10-22', heure: '08:30', titre: 'Crèche' },
    { id: 'e4', source: 'agenda', date: '2026-10-22', titre: 'Journée sans heure' },
    { id: 'p1', source: 'planning', date: '2026-10-22', heure: '12:30', titre: 'Gratin' },
    { id: 's1', source: 'forme', date: '2026-10-22', heure: '18:00', titre: 'Course' },
    { id: 't1', source: 'taches', date: '2026-10-22', titre: 'Poubelles', membres: ['a'] },
  ], maintenant);
  eq(r.map((x) => x.id), ['evt:agenda:e1:2026-10-21', 'evt:agenda:e3:2026-10-22', 'tache:t1:2026-10-22']);
  assert.equal(r[0].corps, 'Aujourd\'hui à 14 h 30 · Zoé');
  assert.equal(r[1].corps, 'Demain à 8 h 30');
  eq(r[0].pour_membres, ['z']);
  assert.equal(r[0].evenement_a.getHours(), 14);
  assert.equal(r[2].envoyer_a.getHours(), 8);
  assert.equal(r[2].type, 'taches');
});

test('rappels par personne de la fiche d\'un événement : programmés à l\'heure choisie, pour cette personne seulement', () => {
  const maintenant = new Date(2026, 10, 16, 18, 0);
  const debut = new Date(2026, 10, 17, 9, 0);
  const r = N.rappelsPersonnes([
    { evenement_id: 'vaccin', member_id: 'a', minutes: 1440, quand: new Date(2026, 10, 16, 9, 0), debut, titre: 'Vaccin de Zoé' },
    { evenement_id: 'vaccin', member_id: 'm', minutes: 60, quand: new Date(2026, 10, 17, 8, 0), debut, titre: 'Vaccin de Zoé' },
    { evenement_id: 'passe', member_id: 'm', minutes: 60, quand: new Date(2026, 10, 16, 8, 0), debut: new Date(2026, 10, 16, 9, 0), titre: 'Passé' },
  ], maintenant);
  eq(r.map((x) => [x.id, x.pour_membres, x.envoyer_a.getHours(), x.corps, 'evenement_a' in x]), [
    ['evr:vaccin:a:1440:2026-11-17:2026-11-16', ['a'], 9, 'Demain à 9 h', false],
    ['evr:vaccin:m:60:2026-11-17:2026-11-17', ['m'], 8, 'Demain à 9 h', false],
  ]);
  assert.equal(r[0].type, 'evenements');
  assert.equal(+r[0].expire_a, +debut);
});

test('modules : Plus › Notifications enregistré, avec ses tables et la programmation des rappels', () => {
  const n = app.Modules.get('notifications');
  assert.equal(n.onglet, 'plus');
  assert.equal(app.T.notif_prefs, 'notif_prefs');
  assert.equal(app.T.notif_file, 'notif_file');
  assert.equal(typeof N.planifier, 'function');
  assert.equal(app.Modules.get('accueil-famille'), null);
});
