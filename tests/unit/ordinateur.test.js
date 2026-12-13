// Mise en page ordinateur : grille de la semaine (Agenda), bloc « Les prochains jours » (Accueil), sous-écrans de la colonne de gauche.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const app = require('./_app');

const A = app.modules.agenda;
const ACC = app.modules.accueil;
const plain = (o) => JSON.parse(JSON.stringify(o));

describe('agenda ordinateur : disposition d\'une journée', () => {
  test('éléments sans chevauchement : une seule colonne', () => {
    const l = A.dispositionJour([{ heure: '08:00', heureFin: '09:00', type: 'evenement' }, { heure: '10:00', heureFin: '11:30', type: 'evenement' }]);
    assert.deepEqual(plain(l.map((x) => [x.debut, x.fin, x.col, x.cols])), [[480, 540, 0, 1], [600, 690, 0, 1]]);
  });
  test('chevauchements : colonnes côte à côte, la place libérée est reprise', () => {
    const l = A.dispositionJour([
      { titre: 'a', heure: '08:00', heureFin: '17:00', type: 'activite' },
      { titre: 'b', heure: '09:00', heureFin: '10:00', type: 'rdv' },
      { titre: 'c', heure: '09:30', heureFin: '11:00', type: 'rdv' },
      { titre: 'd', heure: '10:30', heureFin: '12:00', type: 'rdv' },
    ]);
    const par = Object.fromEntries(l.map((x) => [x.e.titre, [x.col, x.cols]]));
    assert.deepEqual(par, { a: [0, 3], b: [1, 3], c: [2, 3], d: [1, 3] });
  });
  test('éléments de la journée ignorés, durées par défaut, fin le lendemain jusqu\'à minuit', () => {
    const l = A.dispositionJour([{ heure: null, titre: 'férié' }, { heure: '17:30', type: undefined }, { heure: '14:00', type: 'evenement' }, { heure: '22:00', heureFin: '02:00', type: 'evenement' }]);
    assert.deepEqual(plain(l.map((x) => [x.debut, x.fin])), [[840, 900], [1050, 1080], [1320, 1440]]);
  });
  test('plage affichée : 8 h – 20 h au moins, élargie aux éléments', () => {
    assert.deepEqual(plain(A.plageHeures([])), [8, 20]);
    assert.deepEqual(plain(A.plageHeures([{ debut: 6 * 60 + 30, fin: 7 * 60 }, { debut: 21 * 60, fin: 22 * 60 + 15 }])), [6, 23]);
  });
});

describe('accueil ordinateur : les prochains jours', () => {
  const maintenant = new Date(2026, 11, 13, 9, 0);
  const taches = [
    { id: 'r', titre: 'Granulés', echeance: '2026-12-10', fait: false },
    { id: 'j', titre: 'Ramoner', echeance: '2026-12-13', heure: '18:00:00', fait: false, responsable: 'm1' },
    { id: 'f', titre: 'Déjà fait', echeance: '2026-12-13', fait: true },
    { id: 's', titre: 'Cantine', echeance: '2026-12-19', fait: false },
    { id: 'l', titre: 'Assurance', echeance: '2026-12-20', fait: false },
    { id: 'n', titre: 'Trier le garage', echeance: null, fait: false },
  ];
  const evenements = [{ date: '2026-12-13', heure: '08:00', titre: 'Crèche' }, { date: '2026-12-13', heure: null, titre: 'Journée' }, { date: '2026-12-25', heure: null, titre: 'Hors période' }];
  const p = ACC.prochainsJours(maintenant, { evenements, taches });
  test('sept jours à partir d\'aujourd\'hui', () => {
    assert.deepEqual(plain(p.jours.map((j) => j.iso)), ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
  });
  test('toutes les tâches ouvertes sont présentes une fois : en retard, par jour, plus tard, sans date', () => {
    const ids = [...p.retard, ...p.plusTard, ...p.sansDate].map((t) => t.id).concat(p.jours.flatMap((j) => j.elements.filter((x) => x.sorte === 'tache').map((x) => x.id)));
    assert.deepEqual(ids.sort(), ['j', 'l', 'n', 'r', 's']);
    assert.deepEqual(plain(p.retard.map((t) => t.id)), ['r']);
    assert.deepEqual(plain(p.plusTard.map((t) => t.id)), ['l']);
    assert.deepEqual(plain(p.sansDate.map((t) => t.id)), ['n']);
    assert.equal(p.jours[6].elements[0].id, 's');
  });
  test('dans une journée : la journée entière d\'abord, puis par heure', () => {
    assert.deepEqual(plain(p.jours[0].elements.map((x) => x.titre)), ['Journée', 'Crèche', 'Ramoner']);
    assert.equal(p.jours[0].elements[2].heure, '18:00');
  });
});

describe('navigation ordinateur', () => {
  test('sous-écrans d\'un onglet (sans grand écran, Repas et Courses restent séparés)', () => {
    assert.deepEqual(plain(app.Nav.sousEcrans('cuisine').map((v) => v.libelle)), ['Repas', 'Courses']);
    assert.equal(app.Nav.sousEcrans('accueil').length, 0);
    assert.ok(app.Nav.sousEcrans('plus').every((v) => v.act === 'plus-ouvrir'));
  });
});
