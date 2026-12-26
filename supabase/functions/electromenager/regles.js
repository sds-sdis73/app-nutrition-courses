// Module « Électroménager » : accès officiels d'Electrolux (Electrolux Group API) et de LG (ThinQ Connect), sans réseau propre
// (fetch est fourni), pour être essayé par les tests unitaires. Chemins et formats repris des bibliothèques officielles
// « electrolux-group-developer-sdk » 0.7.2 et « thinqconnect » 1.0.15 (licence Apache 2.0).
//   • Four : lecture et ARRÊT seulement. Aucun démarrage ni réglage à distance, par choix de sécurité.
//   • Lave-vaisselle : lecture, démarrage du programme choisi sur l'appareil, arrêt.

export const ELECTROLUX = 'https://api.developer.electrolux.one/api/v1';
export const LG = 'https://api-eic.lgthinq.com'; // région Europe
// Clé d'application publique, la même pour tous : elle figure en clair dans la bibliothèque officielle de LG. Le secret, c'est le jeton personnel.
const LG_CLE_PUBLIQUE = 'v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3';
export const MARQUES = { electrolux: { nom: 'Electrolux', appareil: 'four' }, lg: { nom: 'LG', appareil: 'lave-vaisselle' } };
export const DELAI_ETAT_S = 20;
export const perime = (quand, s) => !quand || Date.now() - Date.parse(quand) > s * 1000;

// type : identifiants | auth (à relier de nouveau) | reseau | refus | incertain (commande peut-être passée) | horsligne | absent
export class ErreurElectro extends Error { constructor(message, type) { super(message); this.type = type; } }

const objet = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const nombre = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const iso = (ms) => new Date(ms).toISOString();

// Échéance inscrite dans un jeton JWT (millisecondes), ou null.
export function echeanceJeton(jeton) {
  try {
    const p = String(jeton).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const e = JSON.parse(atob(p)).exp;
    return Number.isFinite(e) ? e * 1000 : null;
  } catch { return null; }
}

// --- Electrolux -------------------------------------------------------------------
// jetons : { cle, acces, renouvellement, expire }. Electrolux change le jeton de renouvellement à chaque usage : il est gardé aussitôt.
export class Electrolux {
  constructor({ jetons, fetch: f = fetch, base = ELECTROLUX, auRenouvellement = async () => {}, relire = async () => null }) {
    Object.assign(this, { jetons, f, base, auRenouvellement, relire });
  }

  async renouveler() {
    let r;
    try {
      r = await this.f(`${this.base}/token/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: this.jetons.renouvellement }), signal: AbortSignal.timeout(15000) });
    } catch { throw new ErreurElectro('Le service Electrolux ne répond pas. Réessaie dans quelques minutes.', 'reseau'); }
    const j = await r.json().catch(() => null);
    if (r.ok && j?.accessToken) {
      this.jetons = { ...this.jetons, acces: j.accessToken, renouvellement: j.refreshToken || this.jetons.renouvellement, expire: echeanceJeton(j.accessToken) ?? Date.now() + 3600e3 };
      await this.auRenouvellement(this.jetons);
      return;
    }
    if (r.ok || r.status >= 500 || r.status === 429) throw new ErreurElectro('Le service Electrolux est indisponible pour le moment.', 'reseau');
    // Un autre appel a pu renouveler les jetons entre-temps : on reprend les siens.
    const autres = await this.relire();
    if (autres && autres.renouvellement !== this.jetons.renouvellement) { this.jetons = autres; return; }
    throw new ErreurElectro('La liaison avec Electrolux a expiré : relie de nouveau le four.', 'auth');
  }

  async appel(chemin, { method = 'GET', corps } = {}) {
    if (!this.jetons.acces || this.jetons.expire - Date.now() < 60e3) await this.renouveler();
    for (let essai = 0; ; essai++) {
      let r;
      try {
        r = await this.f(`${this.base}/${chemin}`, {
          method, signal: AbortSignal.timeout(15000), body: corps ? JSON.stringify(corps) : undefined,
          headers: { Authorization: `Bearer ${this.jetons.acces}`, 'x-api-key': this.jetons.cle, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
        });
      } catch { throw new ErreurElectro('Pas de réponse du service Electrolux.', method === 'GET' ? 'reseau' : 'incertain'); }
      if (r.status === 401 && !essai) { await this.renouveler(); continue; }
      if (r.status === 401 || (r.status === 403 && method === 'GET')) throw new ErreurElectro('Electrolux refuse la clé d\'accès : relie de nouveau le four.', 'auth');
      if (r.status === 429) throw new ErreurElectro('Trop de demandes au service Electrolux. Réessaie dans quelques minutes.', 'reseau');
      if (r.status >= 500) throw new ErreurElectro('Le service Electrolux est en panne pour le moment.', method === 'GET' ? 'reseau' : 'incertain');
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new ErreurElectro(`Electrolux a refusé la demande (${r.status}).`, 'refus');
      return j;
    }
  }

  // Le four du compte, ou null. OV : four ; SO : four à deux cavités.
  async trouver() {
    const l = await this.appel('appliances');
    const a = (Array.isArray(l) ? l : []).find((x) => ['OV', 'SO'].includes(x.applianceType));
    if (!a) return null;
    let modele = '';
    try { modele = (await this.appel(`appliances/${encodeURIComponent(a.applianceId)}/info`))?.applianceInfo?.model || ''; } catch { /* facultatif */ }
    return { id: String(a.applianceId), nom: a.applianceName || 'Four', modele: String(modele), commandes: ['STOP'] };
  }

  async lire(appareil) { return lireFour(await this.appel(`appliances/${encodeURIComponent(appareil.id)}/state`)); }

  async commander(appareil, nom, etat) {
    if (nom !== 'STOP') throw new ErreurElectro('Le four ne se démarre pas à distance.', 'refus');
    const ordre = { executeCommand: 'STOPRESET' };
    await this.appel(`appliances/${encodeURIComponent(appareil.id)}/command`, { method: 'PUT', corps: etat?.cavite ? { [etat.cavite]: ordre } : ordre });
  }
}

const PROGRAMMES_FOUR = {
  AIR_FRY: 'Friture à air', AIR_SOUS_VIDE: 'Sous vide à l\'air', AUGRATIN: 'Gratin', BAKE: 'Cuisson', BOTTOM: 'Sole', BREAD_BAKING: 'Pain', BROIL: 'Gril',
  CATALYTIC_CLEANING: 'Nettoyage catalyse', CONVENTIONAL_BAKE: 'Chaleur tournante', CONVENTIONAL_COOKING: 'Cuisson traditionnelle', CONVENTIONAL_ROAST: 'Rôtissage chaleur tournante',
  DEFROST: 'Décongélation', DEHYDRATE: 'Déshydratation', DESCALING: 'Détartrage', DOUGH_PROOFING: 'Levée de pâte', DRYING: 'Séchage', FROZEN_FOODS: 'Plats surgelés',
  FULL_STEAM: 'Tout vapeur', GRILL: 'Gril', HOT_AIR_BOTTOM: 'Air chaud et sole', HOT_AIR_BROIL: 'Air chaud et gril', HOT_AIR_TOP_BOTTOM: 'Air chaud, voûte et sole',
  KEEP_WARM: 'Maintien au chaud', MICROWAVE: 'Micro-ondes', MOIST_FAN_BAKE: 'Chaleur tournante humide', MULTI_RACK: 'Plusieurs niveaux', PASTA: 'Pâtes', PIES: 'Tartes', PIZZA: 'Pizza',
  PLATE_WARMING: 'Chauffe-plats', PRESERVING: 'Stérilisation', PYRO_CLEAN_INTENSE: 'Pyrolyse intense', PYRO_CLEAN_LIGHT: 'Pyrolyse rapide', PYRO_CLEAN_NORMAL: 'Pyrolyse', SELF_CLEAN: 'Autonettoyage',
  SLOW_COOKING: 'Cuisson basse température', SOUS_VIDE: 'Sous vide', STEAM_BAKE: 'Cuisson vapeur', STEAM_CLEAN: 'Nettoyage vapeur', STEAM_CLEAN_PLUS: 'Nettoyage vapeur renforcé',
  STEAM_HIGH: 'Vapeur forte', STEAM_LOW: 'Vapeur douce', STEAM_MEDIUM: 'Vapeur moyenne', STEAM_ROAST: 'Rôtissage vapeur', STEAMIFY: 'Steamify', TOP_BOTTOM: 'Voûte et sole',
  TRUE_FAN: 'Chaleur tournante', TURBO_GRILL: 'Turbo gril', WATER_BATH: 'Bain-marie', YOGHURT: 'Yaourts',
};
// Code inconnu : rendu lisible plutôt que caché.
const lisible = (code) => { const t = String(code).replace(/_/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
const PHASES_FOUR = {
  OFF: ['arret', 'Éteint'], IDLE: ['arret', 'À l\'arrêt'], READY_TO_START: ['pret', 'Prêt'], DELAYED_START: ['differe', 'Départ différé'],
  RUNNING: ['marche', 'En marche'], PAUSED: ['pause', 'En pause'], END_OF_CYCLE: ['fini', 'Cuisson terminée'], ALARM: ['alarme', 'Alarme'],
};

// État commun aux deux appareils : { enLigne, phase, libelle, programme, fin, depart, temperature, consigne, porte, distance, alertes }.
// enLigne = false : l'appareil n'est pas joignable, on ne sait PAS s'il chauffe.
export function lireFour(s, t = Date.now()) {
  const rep = objet(s?.properties?.reported);
  if (String(s?.connectionState ?? rep.connectivityState ?? '').toLowerCase() === 'disconnected') return { enLigne: false };
  const cavites = ['upperOven', 'bottomOven'].filter((k) => rep[k] && typeof rep[k] === 'object');
  // Deux cavités : celle qui est active passe devant.
  const actif = (k) => ['RUNNING', 'PAUSED', 'ALARM', 'DELAYED_START'].includes(String(rep[k].applianceState).toUpperCase());
  const cavite = cavites.length ? cavites.find(actif) || cavites[0] : null;
  const p = cavite ? rep[cavite] : rep;
  const code = String(p.applianceState ?? '').toUpperCase();
  const [phase, libelle] = PHASES_FOUR[code] || ['inconnu', code ? `État non reconnu (${lisible(code)})` : 'État non communiqué'];
  const reste = nombre(p.timeToEnd), attente = nombre(p.startTime), depuis = nombre(p.runningTime);
  const enCours = phase === 'marche' || phase === 'pause';
  const utile = enCours || phase === 'differe' || phase === 'pret';
  return {
    enLigne: true, phase, libelle, cavite,
    programme: utile && p.program ? PROGRAMMES_FOUR[String(p.program).toUpperCase()] || lisible(p.program) : null,
    fin: enCours && reste > 0 ? iso(t + reste * 1000) : null,
    depart: phase === 'differe' && attente > 0 ? iso(t + attente * 1000) : enCours && depuis > 0 ? iso(t - depuis * 1000) : null,
    temperature: nombre(p.displayTemperatureC), consigne: utile ? nombre(p.targetTemperatureC) : null,
    porte: /^OPEN/i.test(p.doorState || '') ? 'ouverte' : /^CLOSED/i.test(p.doorState || '') ? 'fermee' : null,
    distance: rep.remoteControl ? !['DISABLED', 'TEMPORARY_LOCKED'].includes(String(rep.remoteControl).toUpperCase()) : null,
    alertes: (Array.isArray(rep.alerts) ? rep.alerts : []).map((a) => String(a?.code ?? a)).filter(Boolean).slice(0, 5).map((c) => `Alerte : ${lisible(c)}`),
  };
}

// --- LG ---------------------------------------------------------------------------
// jetons : { jeton, client }. Le jeton personnel est créé par l'utilisateur sur connect-pat.lgthinq.com.
const LG_AUTH = ['1103', '1218', '1302', '1303', '1304', '1305', '1309', '1308'];
const LG_MESSAGES = {
  2301: 'Le démarrage à distance n\'est pas activé sur le lave-vaisselle.', 2302: 'Le lave-vaisselle ne peut pas faire ça dans son état actuel.',
  2303: 'Le lave-vaisselle signale une erreur : regarde son écran.', 2304: 'Le lave-vaisselle est éteint : allume-le d\'abord.', 2305: 'Le lave-vaisselle refuse cette commande avec ce programme.',
  1306: 'Trop de demandes au service LG. Réessaie dans quelques minutes.',
};
export class ThinQ {
  constructor({ jetons, fetch: f = fetch, base = LG }) { Object.assign(this, { jetons, f, base }); }

  async appel(chemin, corps) {
    const id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);
    let r;
    try {
      r = await this.f(`${this.base}/${chemin}`, {
        method: corps ? 'POST' : 'GET', signal: AbortSignal.timeout(15000), body: corps ? JSON.stringify(corps) : undefined,
        headers: {
          Authorization: `Bearer ${this.jetons.jeton}`, 'x-country': 'FR', 'x-message-id': id, 'x-client-id': this.jetons.client, 'x-api-key': LG_CLE_PUBLIQUE, 'x-service-phase': 'OP',
          ...(corps ? { 'Content-Type': 'application/json', 'x-conditional-control': 'true' } : {}),
        },
      });
    } catch { throw new ErreurElectro('Pas de réponse du service LG.', corps ? 'incertain' : 'reseau'); }
    const j = await r.json().catch(() => null);
    if (r.ok && j) return j.response;
    const code = String(j?.error?.code ?? '');
    if (LG_AUTH.includes(code) || (r.status === 401 && !code)) throw new ErreurElectro('LG refuse le jeton d\'accès : il a expiré ou il lui manque des autorisations.', 'auth');
    if (code === '1222') throw new ErreurElectro('Le lave-vaisselle n\'est pas connecté.', 'horsligne');
    if (LG_MESSAGES[code]) throw new ErreurElectro(LG_MESSAGES[code], code === '1306' ? 'reseau' : 'refus');
    if (corps && ['2208', '2209', '2210', '2214'].includes(code)) throw new ErreurElectro('Le lave-vaisselle n\'a pas confirmé la commande.', 'incertain');
    if (r.status >= 500) throw new ErreurElectro('Le service LG est en panne pour le moment.', corps ? 'incertain' : 'reseau');
    throw new ErreurElectro(`LG a refusé la demande (code ${code.replace(/\W/g, '') || r.status}).`, 'refus');
  }

  async trouver() {
    const l = await this.appel('devices');
    const a = (Array.isArray(l) ? l : []).find((x) => x?.deviceInfo?.deviceType === 'DEVICE_DISH_WASHER');
    if (!a) return null;
    let commandes = [];
    try { commandes = commandesLV(await this.appel(`devices/${encodeURIComponent(a.deviceId)}/profile`)); } catch (e) { if (e.type === 'auth') throw e; }
    return { id: String(a.deviceId), nom: a.deviceInfo.alias || 'Lave-vaisselle', modele: String(a.deviceInfo.modelName || ''), commandes };
  }

  async lire(appareil) {
    try { return lireLV(await this.appel(`devices/${encodeURIComponent(appareil.id)}/state`)); } catch (e) {
      if (e.type === 'horsligne') return { enLigne: false };
      throw e;
    }
  }

  async commander(appareil, nom) {
    if (!appareil.commandes?.includes(nom)) throw new ErreurElectro('Ce modèle n\'accepte pas cette commande à distance.', 'refus');
    await this.appel(`devices/${encodeURIComponent(appareil.id)}/control`, { operation: { dishWasherOperationMode: nom } });
  }
}
const premier = (x) => objet(Array.isArray(x) ? x[0] : x);
// Commandes que LG déclare modifiables pour ce modèle (START, STOP…).
export function commandesLV(profil) {
  const w = premier(profil?.property).operation?.dishWasherOperationMode?.value?.w;
  return (Array.isArray(w) ? w : []).filter((x) => ['START', 'STOP'].includes(x));
}

const PHASES_LV = {
  POWER_OFF: ['arret', 'Éteint'], SLEEP: ['arret', 'Éteint'], CANCEL: ['arret', 'Annulé'], INITIAL: ['pret', 'Prêt'], STANDBY: ['pret', 'Prêt'], POWER_ON: ['pret', 'Prêt'],
  RESERVED: ['differe', 'Départ différé'], PAUSE: ['pause', 'En pause'], PAUSED: ['pause', 'En pause'], END: ['fini', 'Vaisselle terminée'], COMPLETE: ['fini', 'Vaisselle terminée'],
  DONE: ['fini', 'Vaisselle terminée'], ERROR: ['alarme', 'Erreur'], POWER_FAIL: ['alarme', 'Coupure de courant'], RUNNING: ['marche', 'Lavage'], DETECTING: ['marche', 'Analyse de la charge'],
  PREWASH: ['marche', 'Prélavage'], RINSING: ['marche', 'Rinçage'], DRYING: ['marche', 'Séchage'], NIGHT_DRY: ['marche', 'Séchage de nuit'], CLEANING: ['marche', 'Lavage'], SOFTENING: ['marche', 'Adoucissement'],
};
const COURSES_LV = {
  AUTO: 'Auto', DELICATE: 'Délicat', DOWNLOAD_CYCLE: 'Programme téléchargé', ECO: 'Éco', EXPRESS: 'Express', HEAVY: 'Intensif', MACHINE_CLEAN: 'Nettoyage de la machine', NORMAL: 'Normal',
  QUICK: 'Rapide', REFRESH: 'Rafraîchir', RINSE: 'Rinçage', SHORT_MODE: 'Court', SPRAY: 'Jets', STEAM: 'Vapeur', TURBO: 'Turbo',
};
export function lireLV(s, t = Date.now()) {
  const p = premier(s);
  const code = String(p.runState?.currentState ?? '').toUpperCase();
  const m = objet(p.timer);
  const reste = (nombre(m.remainHour) || 0) * 60 + (nombre(m.remainMinute) || 0);
  const total = (nombre(m.totalHour) || 0) * 60 + (nombre(m.totalMinute) || 0);
  const attente = (nombre(m.relativeHourToStart) || 0) * 60 + (nombre(m.relativeMinuteToStart) || 0);
  const [phase, libelle] = PHASES_LV[code] || ['inconnu', code ? `État non reconnu (${lisible(code)})` : 'État non communiqué'];
  const enCours = phase === 'marche' || phase === 'pause';
  const course = p.dishWashingCourse?.currentDishWashingCourse;
  return {
    enLigne: true, phase, libelle, cavite: null,
    programme: course && phase !== 'arret' ? COURSES_LV[String(course).toUpperCase()] || lisible(course) : null,
    fin: enCours && reste > 0 ? iso(t + reste * 60e3) : null,
    depart: phase === 'differe' && attente > 0 ? iso(t + attente * 60e3) : enCours && total > reste ? iso(t - (total - reste) * 60e3) : null,
    temperature: null, consigne: null,
    porte: /^OPEN/i.test(p.doorStatus?.doorState || '') ? 'ouverte' : /^CLOSE/i.test(p.doorStatus?.doorState || '') ? 'fermee' : null,
    distance: typeof p.remoteControlEnable?.remoteControlEnabled === 'boolean' ? p.remoteControlEnable.remoteControlEnabled : null,
    alertes: p.dishWashingStatus?.rinseRefill === true ? ['Liquide de rinçage à remplir'] : [],
  };
}

// --- Suivi dans le temps ------------------------------------------------------------
const enCours = (e) => e?.phase === 'marche' || e?.phase === 'pause';
// Ce qu'on garde après une lecture. Hors ligne : le dernier état connu, marqué comme tel.
// Le lave-vaisselle s'éteint et se déconnecte seul après son cycle : passé l'heure de fin prévue, il est tenu pour fini. Jamais le four.
export function fusionner(marque, avant, lu, t = Date.now()) {
  if (lu.enLigne) return lu;
  if (!avant) return { enLigne: false, phase: 'inconnu', libelle: 'Hors ligne', alertes: [] };
  if (marque === 'lg' && enCours(avant) && avant.fin && Date.parse(avant.fin) <= t) return { ...avant, enLigne: false, phase: 'fini', libelle: 'Vaisselle terminée', fin: null, depart: null };
  return { ...avant, enLigne: false };
}
// Alertes à envoyer entre deux états. Un arrêt bien avant l'heure prévue vient de quelqu'un : rien à annoncer.
const TOLERANCE = { electrolux: 3 * 60e3, lg: 15 * 60e3 }; // le lave-vaisselle révise sa durée en route
export function nouveautes(marque, avant, apres, t = Date.now()) {
  const l = [], four = marque === 'electrolux';
  if (!avant || !apres) return l;
  if (enCours(avant)) {
    const prevue = avant.fin ? Date.parse(avant.fin) : null;
    const arrivee = prevue !== null && prevue - t <= TOLERANCE[marque];
    const recente = prevue === null || t - prevue < 2 * 3600e3;
    if (recente && (apres.phase === 'fini' || (arrivee && ['arret', 'pret'].includes(apres.phase)))) {
      l.push({ cle: 'fini', type: 'electro_fini', titre: four ? 'Le four a terminé' : 'La vaisselle est terminée', corps: four ? 'Fin de cuisson. Vérifie sur place qu\'il est bien éteint.' : 'Le lave-vaisselle a fini son programme.' });
    }
  }
  if (apres.phase === 'alarme' && avant.phase !== 'alarme') l.push({ cle: 'alarme', type: 'electro_alerte', titre: four ? 'Four : alarme' : 'Lave-vaisselle : erreur', corps: 'Regarde l\'écran de l\'appareil.' });
  for (const a of apres.alertes || []) if (!(avant.alertes || []).includes(a)) l.push({ cle: `a${a.replace(/\W+/g, '').slice(0, 40)}`, type: 'electro_alerte', titre: four ? 'Four' : 'Lave-vaisselle', corps: a });
  return l;
}
// La commande a-t-elle produit son effet ?
export const obtenu = (nom, etat) => !!etat?.enLigne && (nom === 'START' ? ['marche', 'differe'].includes(etat.phase) : ['arret', 'pret', 'fini', 'pause'].includes(etat.phase));
