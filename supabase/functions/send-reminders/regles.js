// Règles pures des notifications (sans accès réseau), partagées par la fonction send-reminders
// et vérifiées par les tests unitaires (tests/unit/accueil-notifications.test.js).
// Le module client src/js/modules/notifications.js garde une copie de TYPES_NOTIF et de ces règles :
// un test vérifie que les deux restent identiques.

// Types de notifications, dans l'ordre de l'écran Plus › Notifications.
// defaut : valeur quand la personne n'a encore rien choisi (« peu de notifications, regroupées »).
export const TYPES_NOTIF = [
  { type: 'evenements', groupe: 'famille', libelle: 'Rappels d\'événements', description: 'Avant chaque événement de l\'agenda qui te concerne.', defaut: true },
  { type: 'taches', groupe: 'famille', libelle: 'Tâches', description: 'Une tâche t\'est confiée, est faite, ou arrive à échéance.', defaut: true },
  { type: 'agenda_modifs', groupe: 'famille', libelle: 'Modifications de l\'agenda', description: 'Quelqu\'un d\'autre ajoute, déplace ou supprime un événement.', defaut: false },
  { type: 'courses_modif', groupe: 'cuisine', libelle: 'Liste de courses modifiée', description: 'Quelqu\'un ajoute des articles pendant que tu fais les courses.', defaut: false },
  { type: 'courses', groupe: 'cuisine', libelle: 'Liste de courses prête', description: 'Le jour et l\'heure de ton choix.', defaut: true },
  { type: 'seance', groupe: 'forme', libelle: 'Séances', description: 'Une heure avant chaque séance prévue.', defaut: true },
  { type: 'dispos', groupe: 'forme', libelle: 'Dispos du dimanche', description: 'Dimanche 18 h, coche tes disponibilités de la semaine.', defaut: true },
];

// Réglages par défaut d'une personne (table notif_prefs).
export const PREFS_DEFAUT = {
  silence_actif: true, silence_debut: 22, silence_fin: 7, // heures de silence : de 22 h à 7 h
  rappel_min: 60, regrouper: true, courses_day: 5, courses_hour: 9,
};

const bool = (v) => (typeof v === 'boolean' ? v : null);
const entier = (v, min, max, def) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : def; };

// Réglages effectifs : la ligne notif_prefs l'emporte, puis les anciens réglages de l'abonnement
// (push_abonnements.prefs, compatibilité), puis les valeurs par défaut.
export function prefsEffectives(ligne, ancien) {
  const l = ligne || {};
  const a = ancien || {};
  const types = {};
  for (const t of TYPES_NOTIF) {
    const v = bool((l.types || {})[t.type]);
    const w = bool(a[t.type]);
    types[t.type] = v ?? w ?? t.defaut;
  }
  for (const [k, v] of Object.entries(l.types || {})) if (!(k in types) && typeof v === 'boolean') types[k] = v; // types déclarés par d'autres modules
  return {
    types,
    silence_actif: bool(l.silence_actif) ?? PREFS_DEFAUT.silence_actif,
    silence_debut: entier(l.silence_debut, 0, 23, PREFS_DEFAUT.silence_debut),
    silence_fin: entier(l.silence_fin, 0, 23, PREFS_DEFAUT.silence_fin),
    rappel_min: entier(l.rappel_min, 0, 24 * 60, PREFS_DEFAUT.rappel_min),
    regrouper: bool(l.regrouper) ?? PREFS_DEFAUT.regrouper,
    courses_day: entier(l.courses_day ?? a.courses_day, 0, 6, PREFS_DEFAUT.courses_day),
    courses_hour: entier(l.courses_hour ?? a.courses_hour, 0, 23, PREFS_DEFAUT.courses_hour),
  };
}

// La personne veut-elle ce type ? (un type inconnu est accepté ; « test » toujours.)
export function veut(prefs, type) {
  if (type === 'test') return true;
  const v = prefs?.types?.[type];
  return v !== false;
}

// Heure (0-23) dans les heures de silence ? Plage qui passe minuit comprise (22 h → 7 h). Début inclus, fin exclue.
export function enSilence(prefs, heure) {
  if (!prefs?.silence_actif) return false;
  const d = prefs.silence_debut, f = prefs.silence_fin;
  if (d === f) return false;
  return d < f ? heure >= d && heure < f : heure >= d || heure < f;
}

// Texte de la plage de silence : « de 22 h à 7 h ».
export const libelleSilence = (p) => `de ${p.silence_debut} h à ${p.silence_fin} h`;

// Un rappel d'événement est-il dû ? (cron toutes les `pas` minutes : on prévient au plus tôt d'un pas,
// pour ne jamais prévenir trop tard.) Les minutes sont comptées depuis une même origine.
export function rappelDu(minutesEvenement, minutesMaintenant, rappelMin, pas = 60) {
  const reste = minutesEvenement - minutesMaintenant;
  return reste > 0 && reste <= rappelMin + pas - 1;
}

// Regroupe les notifications d'un même passage pour un appareil : une seule si plusieurs.
export function regrouper(messages, actif = true) {
  if (!messages.length) return [];
  if (!actif || messages.length === 1) return messages.map((m) => ({ title: m.title, body: m.body, url: m.url, tag: m.tag || m.type }));
  const lignes = messages.map((m) => `• ${m.title} : ${m.body}`);
  let body = lignes.join('\n');
  if (body.length > 360) body = `${body.slice(0, 357)}…`;
  return [{ title: `Tribu · ${messages.length} nouvelles`, body, url: messages[0].url || './', tag: 'groupe' }];
}

