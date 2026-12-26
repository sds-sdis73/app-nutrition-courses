// Module « Robot » : dialogue avec le nuage Dreamehome et règles de pilotage du Dreame L10s Pro Ultra Heat.
// Utilisé par la fonction robot (index.ts) et vérifié par les tests unitaires (tests/unit/robot.test.js), avec un faux nuage.
//
// Il n'existe pas d'API officielle. Le protocole vient de deux projets libres (licence MIT) qui l'ont documenté :
//   • https://github.com/Tasshack/dreame-vacuum (commandes, carte, réglages par pièce)
//   • https://github.com/malard/node-dreame (connexion et fichiers de carte)
// Dreame peut le changer sans prévenir : l'application Dreamehome reste le secours.
//
// Repères : une propriété du robot est notée « siid.piid » (ex. 3.1 = batterie), une action « siid.aiid » (ex. 2.1 = démarrer).
import { createDecipheriv, createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { Buffer } from 'node:buffer';

export const NUAGE = 'https://eu.iot.dreame.tech:13267';
// Identifiants publics de l'application Dreamehome (les mêmes pour tout le monde), pas ceux du foyer.
const APPLI = 'Basic ZHJlYW1lX2FwcHYxOkFQXmR2QHpAU1FZVnhOODg=';
const SEL_MDP = 'RAylYC%fmSKp7%Tq';
const RLC = 'dc16ba99f108a716eccca52388aac983'; // région chiffrée « eu|en|GB », attendue telle quelle dans les en-têtes
const IV_CARTE = 'NRwnBj5FsNPgBNbT'; // modèles r2338a, r2338h et r2377 (L10s Pro Ultra Heat)
export const MODELES = ['dreame.vacuum.r2338a', 'dreame.vacuum.r2338h', 'dreame.vacuum.r2377'];

export const DELAI_ETAT_S = 8;      // état : au plus une lecture toutes les 8 s, tous appareils confondus
export const DELAI_CARTE_S = 15;    // carte : au plus une lecture toutes les 15 s
export const BATTERIE_MIN = 15;     // en dessous, le robot refuse de partir

// type : 'auth' (se reconnecter), 'identifiants', 'incertain' (pas de réponse : la commande a pu passer), 'refus', 'reseau'
export class ErreurRobot extends Error {
  constructor(message, type = 'refus') { super(message); this.type = type; }
}

// --- Nuage Dreamehome ----------------------------------------------------------
export const empreinteMdp = (mdp) => createHash('md5').update(mdp + SEL_MDP).digest('hex');
const entetes = (acces, type) => ({
  'User-Agent': 'Dart/3.2 (dart:io)', 'dreame-meta': 'cv=i_829', 'dreame-rlc': RLC, 'tenant-id': '000000',
  authorization: APPLI, 'dreame-auth': acces ? `bearer ${acces}` : 'bearer', 'Content-Type': type, Accept: 'application/json',
});

// Jetons : { acces, renouvellement, expire (ms), uid, region }
export class Nuage {
  constructor({ jetons = null, fetch: f = fetch, base = NUAGE, auRenouvellement = async () => {}, relire = async () => null } = {}) {
    Object.assign(this, { jetons, f, base, auRenouvellement, relire, n: Math.floor(Math.random() * 1e6) + 1 });
  }

  async jeton(champs) {
    const corps = new URLSearchParams({ ...champs, scope: 'all', platform: 'IOS', type: 'account' }).toString();
    let r;
    try {
      r = await this.f(`${this.base}/dreame-auth/oauth/token`, { method: 'POST', headers: entetes(null, 'application/x-www-form-urlencoded'), body: corps, signal: AbortSignal.timeout(15000) });
    } catch { throw new ErreurRobot('Le service Dreame ne répond pas. Réessaie dans quelques minutes.', 'reseau'); }
    const j = await r.json().catch(() => null);
    if (j?.access_token) {
      return { acces: j.access_token, renouvellement: j.refresh_token, expire: Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000, uid: String(j.uid ?? ''), region: j.region || 'eu' };
    }
    if (r.status >= 500) throw new ErreurRobot('Le service Dreame est en panne pour le moment.', 'reseau');
    return { refus: String(j?.error_description || j?.msg || j?.error || r.status) };
  }

  // Une seule tentative : Dreame bloque le compte après quelques mots de passe faux.
  async connexion(email, mdp) {
    const j = await this.jeton({ grant_type: 'password', username: email, password: empreinteMdp(mdp), country: '', lang: '' });
    if (j.refus) throw new ErreurRobot('Dreame refuse cet e-mail ou ce mot de passe. Vérifie-les dans l\'application Dreamehome avant de réessayer : le compte se bloque après quelques essais.', 'identifiants');
    this.jetons = j;
    return j;
  }

  async renouveler() {
    const j = await this.jeton({ grant_type: 'refresh_token', refresh_token: this.jetons.renouvellement });
    if (j.refus) {
      // Un autre appel a pu renouveler les jetons entre-temps : on reprend les siens.
      const autres = await this.relire();
      if (autres && autres.renouvellement !== this.jetons.renouvellement) { this.jetons = autres; return; }
      throw new ErreurRobot('La liaison avec Dreamehome a expiré : reconnecte le compte dans Tribu.', 'auth');
    }
    this.jetons = { ...this.jetons, ...j, renouvellement: j.renouvellement || this.jetons.renouvellement, uid: j.uid || this.jetons.uid };
    await this.auRenouvellement(this.jetons);
  }

  async appel(chemin, corps, delai = 15000) {
    if (this.jetons.expire - Date.now() < 120e3) await this.renouveler();
    for (let essai = 0; ; essai++) {
      let r;
      try {
        r = await this.f(`${this.base}/${chemin}`, { method: 'POST', headers: entetes(this.jetons.acces, 'application/json'), body: JSON.stringify(corps), signal: AbortSignal.timeout(delai) });
      } catch { throw new ErreurRobot('Pas de réponse du service Dreame.', 'incertain'); }
      if (r.status === 401 && !essai) { await this.renouveler(); continue; }
      if (r.status === 401) throw new ErreurRobot('La liaison avec Dreamehome a expiré : reconnecte le compte dans Tribu.', 'auth');
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new ErreurRobot(`Le service Dreame a répondu une erreur (${r.status}).`, 'incertain');
      if (Number(j.code) === 80001) throw new ErreurRobot('Le robot n\'a pas confirmé la commande.', 'incertain');
      if (j.code != null && Number(j.code) !== 0) throw new ErreurRobot(`Le service Dreame a refusé la demande (code ${Number(j.code)}).`, 'refus');
      return j.data;
    }
  }

  async appareils() {
    const d = await this.appel('dreame-user-iot/iotuserbind/device/listV2', { sharedStatus: 1, current: 1, size: 100, lang: 'en', timestamp: Date.now() });
    return (d?.page?.records || []).map((x) => ({
      did: String(x.did), modele: String(x.model || ''), nom: x.customName || x.deviceInfo?.displayName || 'Robot', version: x.ver || '',
      hote: hoteDe(x.bindDomain), uid: String(x.masterUid || this.jetons.uid || ''), enLigne: x.online !== false,
    }));
  }

  // Dernières valeurs connues du nuage (n'interroge pas le robot) → { '2.1': valeur }.
  async cache(robot, cles) {
    const d = await this.appel('dreame-user-iot/iotstatus/props', { did: robot.did, keys: cles.join(',') });
    const o = {};
    for (const x of Array.isArray(d) ? d : []) if (x?.key && x.value !== undefined && x.value !== '') o[x.key] = normaliser(x.value);
    return o;
  }

  async commande(robot, method, params) {
    const id = this.n++;
    const d = await this.appel(`dreame-iot-com-${robot.hote}/device/sendCommand`, { did: robot.did, id, data: { did: robot.did, id, method, params, from: 'XXXXXX' } });
    return d?.result;
  }

  // Lecture directe auprès du robot, par paquets de 15.
  async lire(robot, cles) {
    const o = {};
    for (let i = 0; i < cles.length; i += 15) {
      const r = await this.commande(robot, 'get_properties', cles.slice(i, i + 15).map((k) => { const [siid, piid] = k.split('.').map(Number); return { did: robot.did, siid, piid }; }));
      for (const x of Array.isArray(r) ? r : []) if (Number(x.code || 0) === 0 && x.value !== undefined) o[`${x.siid}.${x.piid}`] = normaliser(x.value);
    }
    return o;
  }

  async ecrire(robot, valeurs) {
    const r = await this.commande(robot, 'set_properties', Object.entries(valeurs).map(([k, value]) => { const [siid, piid] = k.split('.').map(Number); return { did: robot.did, siid, piid, value }; }));
    if (!Array.isArray(r)) throw new ErreurRobot('Le robot n\'a pas confirmé le réglage.', 'incertain');
    if (r.some((x) => Number(x.code || 0) !== 0)) throw new ErreurRobot('Le robot a refusé ce réglage.');
  }

  async action(robot, siid, aiid, entrees = []) {
    const r = await this.commande(robot, 'action', { did: robot.did, siid, aiid, in: entrees.map(([piid, value]) => ({ piid, value })) });
    if (!r) throw new ErreurRobot('Le robot n\'a pas confirmé la commande.', 'incertain');
    if (Number(r.code || 0) !== 0) throw new ErreurRobot('Le robot a refusé la commande. Vérifie son état dans l\'application Dreamehome.');
    return r.out || [];
  }

  majCarte(robot, donnees) { return this.action(robot, 6, 2, [[4, JSON.stringify(donnees)]]); }

  async fichier(robot, nom) {
    const d = await this.appel('dreame-user-iot/iotfile/getDownloadUrl', { did: robot.did, model: robot.modele, filename: nom, region: this.jetons.region || 'eu' });
    const url = typeof d === 'string' ? d : d?.url;
    if (!/^https:\/\//.test(url || '')) return null;
    const r = await this.f(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    return r?.ok ? await r.text() : null;
  }

  async historique(robot, debut) {
    const d = await this.appel('dreame-user-iot/iotstatus/history', { uid: robot.uid, did: robot.did, from: debut || 1687019188, limit: 40, siid: '4', eiid: '1', region: this.jetons.region || 'eu', type: 3 });
    return lireHistorique(d?.list);
  }

  // Carte : le robot dépose une image complète (demande forcée) ; à défaut, la dernière carte enregistrée dans le nuage.
  async carte(robot, { demander = true } = {}) {
    let nom = null, brute = null;
    if (demander) {
      try {
        const out = await this.action(robot, 6, 1, [[2, '{"req_type":1,"frame_type":"I","force_type":1}']]);
        const v = Object.fromEntries(out.map((x) => [x.piid, x.value]));
        nom = v[3] || null; brute = v[1] || null;
        if (!nom && !brute && v[13]) { const p = String(v[13]).split(','); if (p[0] === '0') brute = p[1]; else nom = p.slice(1).join(','); }
      } catch (e) { if (e.type === 'auth') throw e; }
    }
    if (brute) { const c = decoderCarte(brute); if (c?.pieces.length) return c; }
    const props = await this.cache(robot, ['6.3', '6.8']);
    for (const n of [nom, props['6.3']]) {
      if (!n) continue;
      const [fichier, cle] = String(Array.isArray(n) ? n[0] : n).split(',');
      const t = await this.fichier(robot, fichier);
      const c = t && decoderCarte(t, cle);
      if (c?.pieces.length) return c;
    }
    return (await this.cartes(robot, props['6.8'])).find((c) => c.courante) || null;
  }

  // Toutes les cartes enregistrées (étages).
  async cartes(robot, nomListe) {
    let n = nomListe ?? (await this.cache(robot, ['6.8']))['6.8'];
    if (typeof n === 'string' && n.startsWith('{')) n = n.replace(/^.*?"(?:object_name|obj_name)"\s*:\s*"([^"]+)".*$/, '$1');
    if (n && typeof n === 'object') n = Array.isArray(n) ? n[0] : n.object_name || n.obj_name;
    if (!n) return [];
    const t = await this.fichier(robot, String(n).split(',')[0]);
    let j; try { j = JSON.parse(t); } catch { return []; }
    const l = [];
    for (const m of j?.mapstr || []) {
      const brute = m.map || (m.rismobj && await this.fichier(robot, m.rismobj));
      const c = brute && decoderCarte(brute, null, Number(m.angle) || 0);
      if (c) l.push({ ...c, nom: m.name || '', courante: c.id === j.curr_id });
    }
    if (l.length === 1) l[0].courante = true;
    return l;
  }
}

export function hoteDe(domaine) {
  const h = String(domaine || '').split('.')[0];
  return /^[a-z0-9]{1,12}$/i.test(h) ? h : '10000';
}
// Le nuage rend parfois les nombres sous forme de texte.
function normaliser(v) {
  if (typeof v === 'string' && /^-?\d{1,15}$/.test(v)) return Number(v);
  return v;
}

// --- Carte ---------------------------------------------------------------------
export const TYPES_PIECE = { 1: 'Salon', 2: 'Chambre principale', 3: 'Bureau', 4: 'Cuisine', 5: 'Salle à manger', 6: 'Salle de bain', 7: 'Balcon', 8: 'Couloir', 9: 'Buanderie', 10: 'Dressing', 11: 'Salle de réunion', 12: 'Bureau', 13: 'Salle de sport', 14: 'Salle de jeux', 15: 'Chambre' };
export const MUR = 100;
export const SOL = 99; // sol hors pièce

function octets(texte, cle) {
  let b = Buffer.from(String(texte).replace(/_/g, '/').replace(/-/g, '+'), 'base64');
  if (cle) {
    const k = createHash('sha256').update(cle).digest('hex').slice(0, 32);
    const d = createDecipheriv('aes-256-cbc', Buffer.from(k), Buffer.from(IV_CARTE));
    d.setAutoPadding(false);
    b = Buffer.concat([d.update(b), d.final()]);
  }
  return inflateSync(b);
}

// Image brute → { id, l, h, x0, y0, pas, px (paires valeur, longueur), pieces, murs, interdits, sansSerpillere, robot, base, trace, zones, actives, reglages }.
// px : 0 vide, 1 à 62 numéro de pièce, SOL, MUR. Les coordonnées sont en millimètres, y vers le haut.
export function decoderCarte(texte, cle, rotation = 0) {
  let b;
  try { const [t, k] = String(texte).split(','); b = octets(t, cle || k); } catch { return null; }
  if (b.length < 27) return null;
  const i16 = (o) => b.readInt16LE(o);
  const l = i16(19), h = i16(21), n = l * h;
  if (l < 0 || h < 0 || b.length < 27 + n) return null;
  let j = {};
  try { j = JSON.parse(b.subarray(27 + n).toString('utf8')); } catch { /* image sans informations */ }
  const type = b.readInt8(4);
  const p = (o, arr) => { const [x, y] = Array.isArray(arr) ? arr : [i16(o), i16(o + 2)]; return x === 32767 && y === 32767 ? null : { x, y, a: i16(o + 4) }; };
  const vif = {
    robot: j.nr ? null : p(5, j.robot), base: j.nc ? null : p(11, j.charger),
    trace: lireTrace(j.tr), actives: (Array.isArray(j.sa) ? j.sa : []).map((s) => (Array.isArray(s) ? s[0] : s)),
    zones: (j.da2?.areas || []).map((a) => a.slice(0, 4)), minutes: Number(j.ct) || null, m2: Number(j.cs) || null,
    nouvelle: [5, 6].includes(Number(j.suw)) && j.fsm == null, // carte refaite, que le robot demande de garder ou de jeter
  };
  const cleanset = enObjet(j.cleanset);
  if (j.rism) {
    const s = decoderCarte(j.rism, null, Number(j.mra) || rotation);
    if (s?.pieces.length) return { ...s, ...vif, base: vif.base || s.base, reglages: Object.keys(cleanset || {}).length ? cleanset : s.reglages };
  }
  if (type !== 73 || !n) return null; // image partielle : inutilisable seule
  const v3 = ['saveMapId', 'cover', 'diff', 'curtain'].some((k) => k in j);
  const provisoire = !v3 && Number(j.fsm) !== 1 && Number(j.ris ?? -1) >= 0; // première exploration : pas encore de pièces
  const lire = v3 ? (x) => { const s = x & 31; return !s ? 0 : (x >> 5) & 3 ? MUR : s === 31 ? SOL : s; }
    : Number(j.fsm) === 1 ? (x) => { const s = x >> 2; if (s) return s === 63 ? MUR : s >= 61 ? SOL : s; const f = x & 3; return f === 2 ? MUR : f ? SOL : 0; }
      : provisoire ? (x) => { const f = x & 3; return f === 2 ? MUR : f ? SOL : 0; }
        : (x) => (x >> 7 ? MUR : (x & 63) === 63 ? SOL : x & 63);
  const px = [];
  const cumul = new Map();
  for (let i = 0; i < n; i++) {
    const v = lire(b[27 + i]);
    if (px.length && px[px.length - 2] === v) px[px.length - 1]++; else px.push(v, 1);
    if (v && v < 61) { const c = cumul.get(v) || { n: 0, x: 0, y: 0 }; c.n++; c.x += i % l; c.y += Math.floor(i / l); cumul.set(v, c); }
  }
  const pas = i16(17) || 50;
  const [x0, y0] = Array.isArray(j.origin) ? j.origin : [i16(23), i16(25)];
  const caches = new Set((j.delsr || []).map(Number));
  const pieces = [...cumul].filter(([id, c]) => c.n * pas * pas >= 2e5 && !caches.has(id)).sort((a, z) => a[0] - z[0]).map(([id, c]) => {
    const inf = j.seg_inf?.[id] || {};
    // Repère posé sur la case de la pièce la plus proche de son centre (une pièce en L a son centre dehors).
    const cx = c.x / c.n, cy = c.y / c.n;
    let mieux = null, d0 = Infinity;
    for (let i = 0; i < n; i++) if (lire(b[27 + i]) === id) { const d = (i % l - cx) ** 2 + (Math.floor(i / l) - cy) ** 2; if (d < d0) { d0 = d; mieux = i; } }
    return { id, nom: nomPiece(id, inf), type: Number(inf.type) || 0, index: Number(inf.index) || 0, uid: inf.roomID ?? null, perso: !!inf.name, x: x0 + (mieux % l + 0.5) * pas, y: y0 + (Math.floor(mieux / l) + 0.5) * pas, m2: Math.round((c.n * pas * pas) / 1e5) / 10 };
  });
  const vw = enObjet(j.vw) || {};
  const quatre = (t) => (Array.isArray(t) ? t : []).filter((a) => Array.isArray(a) && a.length >= 4).map((a) => a.slice(0, 5));
  return { id: i16(0), l, h, x0, y0, pas, rotation: Number(j.mra) || rotation, px, pieces, murs: quatre(vw.line), interdits: quatre(vw.rect), sansSerpillere: quatre(vw.mop), reglages: cleanset, ordre2: Array.isArray(j.cleanareaorder) ? Object.assign({}, ...j.cleanareaorder) : null, ...vif };
}
const enObjet = (v) => { if (typeof v !== 'string') return v && typeof v === 'object' ? v : null; try { return JSON.parse(v); } catch { return null; } };
function nomPiece(id, inf) {
  if (inf.name) { try { const n = Buffer.from(inf.name, 'base64').toString('utf8').trim(); if (n) return n; } catch { /* nom illisible */ } }
  const t = TYPES_PIECE[inf.type];
  return t ? `${t}${inf.index ? ` ${Number(inf.index) + 1}` : ''}` : `Pièce ${id}`;
}
// Trajet : « S » et « M » commencent un segment (aspiration, serpillière), « L » est relatif, « l » et « W » absolus.
export function lireTrace(tr) {
  const l = [];
  let x = 0, y = 0;
  for (const m of String(tr || '').matchAll(/([MWSLl])(-?\d+),(-?\d+)/g)) {
    if (m[1] === 'L') { x += Number(m[2]); y += Number(m[3]); } else { x = Number(m[2]); y = Number(m[3]); }
    if (m[1] === 'L' || m[1] === 'l') { if (!l.length) l.push([]); l[l.length - 1].push(x, y); } else l.push([x, y]);
  }
  return l.filter((s) => s.length > 2);
}

// --- État ------------------------------------------------------------------------
export const CLES_ETAT = ['2.1', '2.2', '3.1', '3.2', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7', '4.17', '4.23', '4.25', '4.26', '4.41', '4.63', '4.64', '27.1', '27.2', '27.3', '27.4', '28.1'];
export const CLES_REGLAGES = ['4.11', '4.12', '4.27', '4.36', '4.40', '4.46', '4.50', '5.1', '5.2', '5.3', '5.4', '7.1', '8.2', '4.23', '9.1', '9.2', '10.1', '10.2', '11.1', '11.2', '15.1', '16.1', '16.2', '18.1', '18.2', '20.1'];

const ETATS = {
  1: ['Aspire', 'nettoie'], 2: ['En attente', 'repos'], 3: ['En pause', 'pause'], 4: ['Arrêté sur une erreur', 'erreur'], 5: ['Rentre à la base', 'retour'], 6: ['En charge', 'base'],
  7: ['Lave', 'nettoie'], 8: ['Sèche les serpillières', 'base'], 9: ['Lave les serpillières', 'base'], 10: ['Rentre laver les serpillières', 'retour'], 11: ['Cartographie', 'nettoie'],
  12: ['Aspire et lave', 'nettoie'], 13: ['Chargé, à la base', 'base'], 14: ['Se met à jour', 'base'], 17: ['Rentre poser les serpillières', 'retour'], 18: ['Rentre retirer les serpillières', 'retour'],
  19: ['Vérifie l\'eau', 'base'], 20: ['Se remplit d\'eau', 'base'], 21: ['Lavage des serpillières en pause', 'pause'], 22: ['Vide son bac', 'base'], 23: ['Pilotage manuel', 'nettoie'], 24: ['Recharge avant de reprendre', 'base'],
  25: ['Second passage', 'nettoie'], 27: ['Nettoie un point', 'nettoie'], 28: ['Rentre vider son bac', 'retour'], 29: ['En attente', 'repos'], 30: ['Nettoie sa base', 'base'], 97: ['Nettoie (raccourci)', 'nettoie'],
};

const ERREURS = {
  1: ['Roues décollées du sol', 'Repose le robot à plat.'], 2: ['Capteurs de vide gênés', 'Éloigne-le du vide et essuie les capteurs dessous.'], 3: ['Pare-chocs bloqué', 'Tapote le pare-chocs pour le libérer.'],
  8: ['Bac à poussière absent', 'Remets le bac et son filtre.'], 9: ['Réservoir absent', 'Remets le réservoir en place.'], 10: ['Réservoir vide', 'Remplis le réservoir.'], 11: ['Bac plein', 'Vide le bac à poussière.'],
  12: ['Brosse principale bloquée', 'Retire la brosse et enlève cheveux et fils.'], 13: ['Brosse latérale bloquée', 'Retire ce qui est enroulé autour.'], 15: ['Roue gauche bloquée', 'Libère la roue.'], 16: ['Roue droite bloquée', 'Libère la roue.'],
  17: ['Robot coincé', 'Dégage-le et pose-le sur un sol libre.'], 18: ['Robot coincé', 'Dégage-le et pose-le sur un sol libre.'], 19: ['Base introuvable', 'Vérifie que la base est branchée et dégagée.'], 20: ['Batterie trop faible', 'Remets-le sur sa base.'],
  21: ['Problème de charge', 'Essuie les contacts de charge.'], 47: ['Passage bloqué', 'Dégage le passage.'], 48: ['Laser gêné', 'Vérifie que la tourelle tourne librement.'], 51: ['Filtre encrassé', 'Nettoie ou sèche le filtre.'], 59: ['Posé dans une zone interdite', 'Déplace-le hors de la zone.'],
  61: ['Pièce inaccessible', 'Ouvre la porte ou dégage le passage.'], 62: ['Pièce inaccessible', 'Ouvre la porte ou dégage le passage.'], 63: ['Passage bloqué', 'Dégage le passage.'], 64: ['Passage bloqué', 'Dégage le passage.'],
  65: ['Zone interdite', 'Déplace-le hors de la zone.'], 66: ['Zone interdite', 'Déplace-le hors de la zone.'], 67: ['Zone interdite', 'Déplace-le hors de la zone.'], 68: ['Retire les serpillières', ''], 69: ['Serpillière détachée', 'Remets la serpillière.'], 70: ['Serpillière détachée', 'Remets la serpillière.'],
  71: ['Serpillières bloquées', 'Vérifie qu\'elles tournent librement.'], 72: ['Serpillières bloquées', 'Vérifie qu\'elles tournent librement.'], 74: ['Serpillières mal posées', 'Remets-les en place.'], 75: ['Batterie vide', 'Remets-le sur sa base.'], 76: ['Bac d\'eau sale absent', 'Remets le bac d\'eau sale.'],
  78: ['Robot dans une pièce masquée', 'Déplace-le.'], 82: ['Sol glissant', 'Sèche le sol.'], 85: ['Serpillières à vérifier', 'Vérifie leur mise en place.'], 86: ['Bac d\'eau sale plein', 'Vide le bac d\'eau sale.'],
  101: ['Sac à poussière plein', 'Change le sac ou dégage le conduit.'], 102: ['Couvercle de la base ouvert', 'Referme le couvercle.'], 103: ['Couvercle de la base ouvert', 'Referme le couvercle.'], 104: ['Sac à poussière plein', 'Change le sac ou dégage le conduit.'],
  105: ['Bac d\'eau propre absent', 'Remets le bac d\'eau propre.'], 106: ['Bac d\'eau sale plein ou absent', 'Vide-le et remets-le.'], 107: ['Plus d\'eau propre', 'Remplis le bac d\'eau propre.'], 108: ['Bac d\'eau sale plein ou absent', 'Vide-le et remets-le.'],
  109: ['Évacuation bouchée', 'Nettoie le bac d\'eau sale.'], 110: ['Pompe d\'eau sale en défaut', 'Nettoie le bac d\'eau sale.'], 111: ['Planche de lavage mal posée', 'Remets-la en place.'], 112: ['Planche de lavage à vérifier', ''], 114: ['Base à nettoyer', 'Nettoie la planche de lavage.'],
  116: ['Niveau d\'eau propre anormal', 'Vérifie le bac.'], 117: ['Base débranchée', 'Vérifie la prise.'], 118: ['Niveau d\'eau sale anormal', 'Vérifie le bac.'], 119: ['Eau dans la planche de lavage', 'Nettoie la planche de lavage.'], 120: ['Serpillières absentes de la base', ''], 121: ['Sac à poussière plein', 'Change le sac.'],
  124: ['Lavage des serpillières en défaut', 'Vérifie la planche de lavage.'], 125: ['Vidange impossible', 'Vérifie l\'évacuation.'], 128: ['Base en défaut', 'Débranche-la dix secondes.'], 129: ['Lavage des serpillières échoué', 'Vérifie la base.'], 1000: ['Retour à la base échoué', 'Ramène-le à sa base.'],
};
// Ces avertissements se referment depuis l'application ; les autres disparaissent quand le problème est réglé.
const EFFACABLES = [20, 68, 70, 82, 84, 114, 117, 121, 123];
export function erreurDe(code) {
  const c = Number(code);
  if (!Number.isFinite(c) || c <= 0) return null;
  const [titre, aide] = ERREURS[c] || (c >= 80 && c <= 99 ? ['Robot coincé', 'Dégage-le et pose-le sur un sol libre.'] : [`Erreur ${c}`, 'Le détail est dans l\'application Dreamehome.']);
  return { code: c, titre, aide, effacable: EFFACABLES.includes(c) };
}

// Mode général (4.23) : bits 0-1 le mode, octet 1 le lavage des serpillières, puis l'humidité. Ces deux derniers sont gardés tels quels.
const MODE_BRUT = { aspirer: 2, laver: 1, les_deux: 0 };
export const modeGlobal = (v) => (v == null ? null : ['les_deux', 'laver', 'aspirer', 'puis'][Number(v) & 3]);
export const changerMode = (v, mode) => ((Number(v) || 0) & ~3) | MODE_BRUT[mode];

const commutateurs = (v) => { const l = enObjet(v); return Array.isArray(l) ? Object.fromEntries(l.map((x) => [x.k, x.v])) : l?.k ? { [l.k]: l.v } : {}; };

// Tâche en cours : 4.7 vaut 0 quand tout est fini, 11 quand seul le retour à la base est en pause.
export const enTache = (p) => { const t = Number(p['4.7'] ?? 0); return (t > 0 && t !== 11) || Number(p['4.17']) === 1; };

// Ce que fait la tâche en cours, pause et retours compris ; null pour une cartographie ou un point isolé.
const GENRES = { tout: [1, 6, 12, 15, 16, 31], zones: [2, 7, 14, 18], pieces: [3, 8, 13, 17] };
const genreDe = (t) => Object.keys(GENRES).find((g) => GENRES[g].includes(Number(t))) || null;

// Propriétés brutes → état lisible par l'appli.
export function lireEtat(p) {
  const code = Number(p['2.1'] ?? -1);
  let [libelle, phase] = ETATS[code] || ['État inconnu', 'inconnu'];
  const tache = enTache(p);
  const lavage = Number(p['4.25'] ?? 0);
  const erreur = erreurDe(p['2.2']);
  if (code === 2 && tache) [libelle, phase] = ['En pause', 'pause'];
  else if (code === 2 && lavage === 1) [libelle, phase] = ETATS[9];
  else if (code === 2 && lavage === 2) [libelle, phase] = ETATS[8];
  else if (code === 2 && Number(p['3.2']) === 1) [libelle, phase] = ETATS[6];
  else if (code === 2 && Number(p['3.2']) === 3) [libelle, phase] = ETATS[13];
  const alertes = [];
  const alerte = (cle, titre, aide) => { if (!alertes.some((a) => a.titre === titre) && erreur?.titre !== titre) alertes.push({ cle, titre, aide }); };
  const eau = Number(p['4.41'] ?? 0), propre = Number(p['27.1'] ?? 0);
  if (propre === 1 || eau === 6) alerte('propre-absent', 'Bac d\'eau propre absent', 'Remets le bac d\'eau propre.');
  else if (eau >= 2 && eau <= 4) alerte('propre-vide', 'Plus d\'eau propre', 'Remplis le bac d\'eau propre.');
  else if (propre === 2 || eau === 5) alerte('propre-bas', 'Bientôt plus d\'eau propre', 'Remplis le bac d\'eau propre.');
  if (Number(p['27.2']) === 1) alerte('sale', 'Bac d\'eau sale plein ou absent', 'Vide-le et remets-le.');
  if (Number(p['27.3']) === 1) alerte('sac', 'Sac à poussière absent', 'Mets un sac.');
  if (Number(p['27.3']) === 2) alerte('sac-verifier', 'Sac à poussière à vérifier', 'Change-le s\'il est plein.');
  if (Number(p['27.4']) === 2) alerte('detergent', 'Bientôt plus de détergent', 'Prévois une recharge.');
  const humidite = p['28.1'] != null ? Number(p['28.1']) : null;
  return {
    code, libelle, phase, tache, erreur, alertes,
    genre: tache ? genreDe(p['4.7']) : null,
    pause: phase === 'pause' || (tache && phase === 'erreur'),
    batterie: p['3.1'] ?? null, charge: [1].includes(Number(p['3.2'])), aLaBase: [1, 3].includes(Number(p['3.2'])) || lavage === 1 || lavage === 2,
    minutes: p['4.2'] ?? null, m2: p['4.3'] ?? null, progres: tache ? p['4.63'] ?? null : null, sechage: lavage === 2, lavage: lavage === 1, sechageProgres: lavage === 2 ? p['4.64'] ?? null : null,
    global: { mode: modeGlobal(p['4.23']), aspiration: p['4.4'] ?? null, eau: humidite != null ? (humidite < 6 ? 1 : humidite > 26 ? 3 : 2) : p['4.5'] ?? null, parPiece: Number(p['4.26']) === 1 },
  };
}

// Réglages modifiables depuis Tribu. « sw » : interrupteur rangé dans la propriété 4.50. Seuls ceux que le robot annonce sont montrés.
export const REGLAGES = {
  volume: { nom: 'Volume de la voix', p: '7.1', min: 0, max: 100, pas: 10, unite: ' %' },
  tapis: { nom: 'Tapis pendant le lavage', p: '4.36', choix: { 1: 'Éviter les tapis', 2: 'Relever les serpillières' } },
  tapisForce: { nom: 'Aspirer plus fort sur les tapis', p: '4.12', oui: true },
  reprise: { nom: 'Reprendre après une recharge', p: '4.11', oui: true },
  vidage: { nom: 'Vider le bac tout seul', p: '15.1', oui: true },
  niveauLavage: { nom: 'Lavage des serpillières', p: '4.46', choix: { 0: 'Économe en eau', 1: 'Normal', 2: 'Profond' } },
  // Règle et valeur en un seul choix : 1xx tous les xx m², 2xx toutes les xx min, 300 à chaque pièce (4.50 BackWashType + octet 1 de 4.23).
  // Au-delà de 20, le robot n'accepte que les serpillières peu mouillées : on s'arrête à 20.
  frequenceLavage: { nom: 'Rincer les serpillières', sw: 'BackWashType', choix: { 110: 'Tous les 10 m²', 115: 'Tous les 15 m²', 120: 'Tous les 20 m²', 210: 'Toutes les 10 min', 215: 'Toutes les 15 min', 220: 'Toutes les 20 min', 300: 'Après chaque pièce' } },
  eauChaude: { nom: 'Laver les serpillières à l\'eau chaude', sw: 'HotWash', oui: true },
  sechageAuto: { nom: 'Sécher les serpillières après le ménage', sw: 'AutoDry', oui: true },
  sechageDuree: { nom: 'Durée du séchage', p: '4.40', choix: { 2: '2 h', 3: '3 h', 4: '4 h' } },
  repasser: { nom: 'Repasser la serpillière si le sol est très sale', sw: 'SmartAutoMop', oui: true },
  collisions: { nom: 'Éviter de toucher les meubles', sw: 'LessColl', oui: true },
  enfant: { nom: 'Verrou enfant sur le robot', p: '4.27', oui: true },
};
export function lireReglages(p) {
  const sw = commutateurs(p['4.50']);
  const l = [];
  for (const [cle, r] of Object.entries(REGLAGES)) {
    let v = r.sw ? sw[r.sw] : p[r.p];
    if (cle === 'frequenceLavage' && v != null) { if (p['4.23'] == null) continue; v = Number(v) === 3 ? 300 : Number(v) * 100 + ((Number(p['4.23']) >> 8) & 0xff); }
    if (v == null || Number(v) < 0) continue;
    const { p: _p, sw: _sw, ...reste } = r;
    l.push({ cle, ...reste, valeur: Number(v) });
  }
  const dnd = enObjet(p['5.4']);
  const calme = Array.isArray(dnd) && dnd.length ? { actif: !!dnd[0].en, debut: dnd[0].st, fin: dnd[0].et } : p['5.2'] ? { actif: !!Number(p['5.1']) || p['5.1'] === true || p['5.1'] === 'true', debut: p['5.2'], fin: p['5.3'] } : null;
  return { liste: l, calme, genie: sw.SmartHost != null, trajet: sw.CleanRoute != null };
}
// Écriture à envoyer pour un réglage → { '4.50': valeur }.
export function ecritureReglage(cle, valeur, p) {
  const r = Object.hasOwn(REGLAGES, cle) ? REGLAGES[cle] : null;
  const v = Number(valeur);
  if (!r || !Number.isInteger(v)) throw new ErreurRobot('Réglage inconnu.');
  if (r.oui ? ![0, 1].includes(v) : r.choix ? !(v in r.choix) : v < r.min || v > r.max) throw new ErreurRobot('Valeur de réglage invalide.');
  if (cle === 'frequenceLavage') {
    if (p['4.23'] == null) throw new ErreurRobot('Le mode actuel du robot est illisible : réessaie.', 'reseau');
    return { '4.50': JSON.stringify({ k: r.sw, v: Math.floor(v / 100) }), '4.23': (Number(p['4.23']) & ~0xff00) | ((v % 100) << 8) };
  }
  if (r.sw) return { '4.50': JSON.stringify({ k: r.sw, v }) };
  return { [r.p]: typeof p[r.p] === 'boolean' ? !!v : v };
}
const HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
export function ecritureCalme({ actif, debut, fin }, p) {
  if (!HEURE.test(debut) || !HEURE.test(fin) || debut === fin) throw new ErreurRobot('Heures invalides.');
  const l = enObjet(p['5.4']);
  if (Array.isArray(l)) {
    const t = l.length ? l.map((x, i) => (i ? x : { ...x, en: !!actif, st: debut, et: fin })) : [{ id: 1, en: !!actif, st: debut, et: fin, wk: 127, ss: 0 }];
    return { '5.4': JSON.stringify(t) };
  }
  return { '5.1': !!actif, '5.2': debut, '5.3': fin };
}

const PIECES_USURE = { principale: ['Brosse principale', '9.2', '9.1', [9, 1]], laterale: ['Brosse latérale', '10.2', '10.1', [10, 1]], filtre: ['Filtre', '11.1', '11.2', [11, 1]], serpillieres: ['Serpillières', '18.1', '18.2', [18, 1]], capteurs: ['Capteurs (à essuyer)', '16.1', '16.2', [16, 1]], detergent: ['Détergent', '20.1', null, [20, 1]] };
export const lireUsure = (p) => Object.entries(PIECES_USURE).filter(([, [, pct]]) => Number(p[pct]) >= 0).map(([cle, [nom, pct, h]]) => ({ cle, nom, pct: Number(p[pct]), heures: h && p[h] != null ? Number(p[h]) : null }));

// Programmes enregistrés dans le robot par l'application Dreamehome : « id-actif-HH:MM-jours-répété-… » séparés par « ; ».
export function lireProgrammesRobot(v) {
  return String(v ?? '').split(';').map((x) => x.split('-')).filter((c) => c.length >= 5 && HEURE.test(c[2]) && c[1] !== '3')
    .map((c) => ({ id: c[0], actif: c[1] === '1' || c[1] === '2', heure: c[2], jours: /^[01]{7}$/.test(c[3]) ? [...c[3]].flatMap((b, i) => (b === '1' ? [i] : [])) : [], repete: c[4] === '1' }));
}

export function lireHistorique(liste) {
  const l = [];
  for (const x of Array.isArray(liste) ? liste : []) {
    const d = enObjet(x.history ?? x.value);
    if (!Array.isArray(d)) continue;
    const v = Object.fromEntries(d.map((e) => [e.piid, e.value ?? e.val]));
    if (!v[8] || l.some((y) => y.debut === v[8] * 1000)) continue;
    l.push({ debut: v[8] * 1000, minutes: Number(v[2]) || 0, m2: Number(v[3]) || 0, fini: v[13] == null ? null : Number(v[13]) === 1 || v[13] === true });
  }
  return l.sort((a, b) => b.debut - a.debut).slice(0, 30);
}

// --- Nettoyages --------------------------------------------------------------------
// Demande de l'appli ou d'un programme :
//   { type: 'pieces', pieces: [{ id, mode, aspiration, eau, passages, trajet }] }   un mode différent par pièce est possible
//   { type: 'zones', zones: [[x0, y0, x1, y1]], mode, aspiration, eau, passages }
//   { type: 'tout', mode, aspiration, eau } ou { type: 'tout', mode: 'auto' }       « auto » : CleanGenius, le robot choisit
const MODES = ['aspirer', 'laver', 'les_deux'];
const MODE_PIECE = { aspirer: 0, laver: 1, les_deux: 2 }; // par pièce, le codage n'est pas celui du mode général
const entre = (v, a, b, def) => { const n = Number(v); return Number.isInteger(n) && n >= a && n <= b ? n : def; };
const manieres = (r) => ({ mode: r.mode, aspiration: entre(r.aspiration, 0, 3, 1), eau: entre(r.eau, 1, 3, 2), passages: entre(r.passages, 1, 3, 1), trajet: entre(r.trajet, 1, 3, 1) });

// « carte » (facultatif) : numéro de la carte pour laquelle la demande a été faite ; sur une autre carte, les numéros de pièces ne veulent plus rien dire.
export function validerNettoyage(n) {
  const r = nettoyageValide(n);
  return r.type !== 'tout' && Number.isInteger(n.carte) ? { ...r, carte: n.carte } : r;
}
function nettoyageValide(n) {
  const mode = (m, auto) => { if (!MODES.includes(m) && !(auto && m === 'auto')) throw new ErreurRobot('Mode de nettoyage inconnu.'); };
  if (n?.type === 'pieces') {
    const vues = new Set();
    const pieces = (Array.isArray(n.pieces) ? n.pieces : []).map((p) => {
      const id = Number(p?.id);
      if (!Number.isInteger(id) || id < 1 || id > 62 || vues.has(id)) throw new ErreurRobot('Pièce invalide.');
      vues.add(id); mode(p.mode);
      return { id, ...manieres(p) };
    });
    if (!pieces.length) throw new ErreurRobot('Choisis au moins une pièce.');
    return { type: 'pieces', pieces };
  }
  if (n?.type === 'zones') {
    mode(n.mode);
    const zones = zonesValides(n.zones, 'Dessine une zone d\'au moins 30 cm de côté.', 300);
    if (!zones.length || zones.length > 5) throw new ErreurRobot('Dessine entre une et cinq zones.');
    return { type: 'zones', zones, ...manieres(n) };
  }
  if (n?.type === 'tout') { mode(n.mode, true); return { type: 'tout', ...manieres(n) }; }
  throw new ErreurRobot('Nettoyage inconnu.');
}
export function zonesValides(l, message = 'Zone trop petite.', cote = 100, angles = false) {
  return (Array.isArray(l) ? l : []).map((z) => {
    const c = (Array.isArray(z) ? z : []).slice(0, 4).map((v) => Math.round(Number(v)));
    if (c.length !== 4 || c.some((v) => !Number.isFinite(v) || Math.abs(v) > 32000)) throw new ErreurRobot('Zone invalide.');
    const r = [Math.min(c[0], c[2]), Math.min(c[1], c[3]), Math.max(c[0], c[2]), Math.max(c[1], c[3])];
    if (r[2] - r[0] < cote || r[3] - r[1] < cote) throw new ErreurRobot(message);
    return angles && Number(z[4]) ? [...r, Number(z[4])] : r; // zones inclinées dessinées dans Dreamehome : angle conservé
  });
}

const HUMIDITE = { 1: 5, 2: 16, 3: 27 };
// Réglages par pièce à envoyer : le robot attend TOUTES les pièces de la carte ; celles qu'on ne nettoie pas gardent les leurs.
// Ligne lue sur la carte : [aspiration, eau, passages, ordre, mode, détail, …] ; ligne envoyée : [pièce, aspiration, eau, passages, mode, détail, …].
export function reglagesPieces(carte, choisies, { humidite = true, trajet = true } = {}) {
  const parId = new Map(choisies.map((p) => [p.id, p]));
  for (const id of parId.keys()) if (!carte.pieces.some((p) => p.id === id)) throw new ErreurRobot('Une des pièces n\'existe plus sur la carte du robot : refais la sélection.');
  const defaut = [1, humidite ? 16 : 3, 1, 0, 2, ...(trajet ? [humidite ? 1 : 33] : [])];
  return carte.pieces.map(({ id }) => {
    const lu = carte.reglages?.[id];
    const c = Array.isArray(lu) && lu.length >= 5 ? [...lu] : [...defaut];
    const p = parId.get(id);
    if (p) {
      c[0] = p.aspiration; c[1] = humidite ? HUMIDITE[p.eau] : p.eau + 1; c[2] = p.passages; c[4] = MODE_PIECE[p.mode];
      if (c.length > 5) c[5] = humidite ? p.trajet : p.trajet | (p.eau << 4);
    }
    return [id, c[0], c[1], c[2], c[4], ...c.slice(5)];
  });
}

// Prépare puis lance un nettoyage. Rien ne démarre si un réglage n'est pas confirmé : mieux vaut un robot à l'arrêt
// qu'une serpillière dans la mauvaise pièce. Le démarrage, lui, n'est jamais envoyé deux fois.
export async function lancer(nuage, robot, demande, { carteConnue = null } = {}) {
  const n = validerNettoyage(demande);
  let p;
  try { p = await nuage.lire(robot, ['2.1', '2.2', '3.1', '4.4', '4.5', '4.7', '4.17', '4.23', '4.26', '4.50', '28.1']); } catch (e) {
    if (e.type !== 'incertain') throw e;
    throw new ErreurRobot('Le robot ne répond pas. Vérifie qu\'il est allumé et connecté au Wi-Fi ; rien n\'a été lancé.', 'reseau');
  }
  if (enTache(p)) throw new ErreurRobot('Un nettoyage est déjà en cours : arrête-le avant d\'en lancer un autre.');
  if (p['3.1'] != null && p['3.1'] < BATTERIE_MIN) throw new ErreurRobot(`Batterie trop faible (${p['3.1']} %) : laisse-le charger.`);
  const sw = commutateurs(p['4.50']);
  const humidite = p['28.1'] != null;
  const regler = async (fait, quoi) => {
    for (let essai = 0; ; essai++) {
      try { return await fait(); } catch (e) {
        if (e.type === 'incertain' && !essai) continue;
        if (e.type !== 'incertain') throw e;
        throw new ErreurRobot(`Le robot n'a pas confirmé ${quoi} : rien n'a été lancé. Réessaie.`, 'reseau');
      }
    }
  };
  const genie = async (v) => { if (sw.SmartHost != null && Number(sw.SmartHost) !== v) await regler(() => nuage.ecrire(robot, { '4.50': JSON.stringify({ k: 'SmartHost', v }) }), 'le mode'); };

  let depart, carte = null;
  if (n.type === 'pieces' || n.carte != null) {
    carte = await nuage.carte(robot) || carteConnue;
    if (!carte?.pieces?.length) throw new ErreurRobot('La carte du robot est illisible pour le moment : rien n\'a été lancé.', 'reseau');
    if (n.carte != null && carte.id !== n.carte) throw new ErreurRobot('Ce nettoyage a été préparé sur une autre carte : refais la sélection.');
  }
  if (n.type === 'pieces') {
    const lignes = reglagesPieces(carte, n.pieces, { humidite, trajet: sw.CleanRoute != null });
    await genie(0);
    if (Number(p['4.26']) !== 1) await regler(() => nuage.ecrire(robot, { '4.26': 1 }), 'le réglage par pièce');
    await regler(() => nuage.majCarte(robot, { customeClean: lignes }), 'les réglages des pièces');
    depart = [4, 1, [[1, 18], [10, JSON.stringify({ selects: n.pieces.map((x) => [x.id, x.passages, x.aspiration, x.eau, 1]) })]]];
  } else {
    if (n.mode === 'auto') {
      if (sw.SmartHost == null) throw new ErreurRobot('Ce robot n\'annonce pas le mode automatique CleanGenius.');
      await genie(1);
    } else {
      await genie(0);
      const v = { '4.4': n.aspiration };
      if (p['4.23'] == null) throw new ErreurRobot('Le mode actuel du robot est illisible : rien n\'a été lancé.', 'reseau');
      v['4.23'] = changerMode(p['4.23'], n.mode);
      if (humidite) v['28.1'] = HUMIDITE[n.eau]; else v['4.5'] = n.eau;
      if (Number(p['4.26']) !== 0) v['4.26'] = 0;
      await regler(() => nuage.ecrire(robot, v), 'les réglages');
    }
    depart = n.type === 'tout' ? [2, 1, []] : [4, 1, [[1, 19], [10, JSON.stringify({ areas: n.zones.map((z) => [...z, n.passages, n.aspiration, n.eau]) })]]];
  }
  try { await nuage.action(robot, ...depart); return { confirme: true }; } catch (e) {
    if (e.type === 'incertain') return { confirme: false };
    throw e;
  }
}

// Commandes simples.
export const COMMANDES = {
  reprendre: [2, 1], pause: [2, 2], arreter: [4, 2], base: [3, 1], localiser: [7, 1], vider: [15, 1],
  laver: [4, 4, [[10, '2,1']]], laverPause: [4, 4, [[10, '1,0']]], laverReprise: [4, 4, [[10, '1,1']]], secher: [4, 4, [[10, '3,1']]], secherStop: [4, 4, [[10, '3,0']]],
};
export async function commander(nuage, robot, nom, arg) {
  let a = Object.hasOwn(COMMANDES, nom) ? COMMANDES[nom] : null;
  if (nom === 'usure' && Object.hasOwn(PIECES_USURE, arg)) a = PIECES_USURE[arg][3];
  if (nom === 'effacer' && EFFACABLES.includes(Number(arg))) a = [4, 3, [[10, `[${Number(arg)}]`]]];
  if (nom === 'programmeRobot' && /^\d{1,6}$/.test(String(arg))) a = [8, 1, [[3, Number(arg)]]];
  if (!a) throw new ErreurRobot('Commande inconnue.');
  try { await nuage.action(robot, ...a); return { confirme: true }; } catch (e) {
    if (e.type === 'incertain') return { confirme: false };
    throw e;
  }
}

// Zones interdites, zones sans serpillière et murs : la liste complète remplace celle du robot.
export function ecritureInterdits({ murs, interdits, sansSerpillere }) {
  const line = (Array.isArray(murs) ? murs : []).map((m) => {
    const c = (Array.isArray(m) ? m : []).slice(0, 4).map((v) => Math.round(Number(v)));
    if (c.length !== 4 || c.some((v) => !Number.isFinite(v) || Math.abs(v) > 32000) || Math.hypot(c[2] - c[0], c[3] - c[1]) < 100) throw new ErreurRobot('Mur trop court.');
    return c;
  });
  const zones = (l) => zonesValides(l, 'Zone trop petite.', 100, true);
  const rect = zones(interdits), mop = zones(sansSerpillere);
  if (line.length + rect.length + mop.length > 40) throw new ErreurRobot('Trop de zones.');
  return { vw: { line, rect, mop } };
}
// Nom d'une pièce : le robot attend les noms de toutes les pièces nommées.
export function ecritureNom(carte, id, nom) {
  const propre = String(nom || '').trim().slice(0, 20);
  if (!propre || !carte.pieces.some((p) => p.id === Number(id))) throw new ErreurRobot('Nom ou pièce invalide.');
  const nsr = {};
  for (const p of carte.pieces) {
    const uid = p.uid != null ? { roomID: p.uid } : {};
    if (p.id === Number(id)) nsr[p.id] = { name: Buffer.from(propre, 'utf8').toString('base64'), type: 0, index: 0, ...uid };
    else if (p.perso) nsr[p.id] = { name: Buffer.from(p.nom, 'utf8').toString('base64'), type: 0, index: 0, ...uid };
    else if (p.type) nsr[p.id] = { type: p.type, index: p.index, ...uid };
  }
  return { nsr, mapid: carte.id };
}

// --- Carte : refaire, couper, réunir, supprimer, ordre des pièces ------------------
const PLACE_CARTE = 4096; // garde-fou du parcours d'une ligne sur la grille
const pieceDe = (carte, id) => { const p = carte.pieces.find((x) => x.id === Number(id)); if (!p) throw new ErreurRobot('Pièce introuvable sur la carte.'); return p; };
// Le robot veut une coupe de mur à mur : le trait du doigt est prolongé, ou raccourci, jusqu'aux bords de la pièce.
export function ligneDeCoupe(carte, id, trait) {
  pieceDe(carte, id);
  const c = (Array.isArray(trait) ? trait : []).slice(0, 4).map(Number);
  const d = Math.hypot(c[2] - c[0], c[3] - c[1]);
  if (c.length !== 4 || !(d >= 200)) throw new ErreurRobot('Trace un trait plus long en travers de la pièce.');
  const cases = [];
  for (let i = 0; i < carte.px.length; i += 2) for (let k = 0; k < carte.px[i + 1]; k++) cases.push(carte.px[i]);
  const dedans = (x, y) => { const i = Math.floor((x - carte.x0) / carte.pas), j = Math.floor((y - carte.y0) / carte.pas); return i >= 0 && j >= 0 && i < carte.l && j < carte.h && cases[j * carte.l + i] === Number(id); };
  const ux = (c[2] - c[0]) / d, uy = (c[3] - c[1]) / d, pas = carte.pas / 2;
  const point = (t) => [c[0] + ux * t, c[1] + uy * t];
  // Milieu de la partie du trait qui est dans la pièce, puis marche vers chaque mur.
  let depart = null;
  for (let t = 0; t <= d && depart == null; t += pas) if (dedans(...point(d / 2 + t / 2))) depart = d / 2 + t / 2; else if (dedans(...point(d / 2 - t / 2))) depart = d / 2 - t / 2;
  if (depart == null) throw new ErreurRobot('Le trait ne traverse pas la pièce choisie.');
  const bord = (sens) => { let t = depart; for (let n = 0; n < PLACE_CARTE && dedans(...point(t)); n++) t += sens * pas; return point(t).map(Math.round); };
  return [...bord(-1), ...bord(1)];
}
// Demande de l'appli → données à envoyer au robot. Les codes de refus viennent de Valetudo (robots Dreame).
export function modificationCarte(action, corps, carte) {
  if (carte.nouvelle && action !== 'carteNouvelle') throw new ErreurRobot('Le robot attend une réponse sur sa nouvelle carte : garde-la ou jette-la d\'abord.');
  if (action === 'couper') {
    const p = pieceDe(carte, corps.id);
    if (carte.pieces.length >= 29) throw new ErreurRobot('La carte a déjà le nombre maximal de pièces.');
    return { donnees: { dsrid: [...ligneDeCoupe(carte, p.id, corps.trait), p.id], mapid: carte.id }, touchees: [p.id], refus: { 5: 'La coupe doit aller d\'un mur à l\'autre : retrace le trait.', 6: 'Une des deux pièces serait trop petite.' } };
  }
  if (action === 'reunir') {
    const ids = [...new Set((Array.isArray(corps.ids) ? corps.ids : []).map((x) => pieceDe(carte, x).id))];
    if (ids.length !== 2) throw new ErreurRobot('Choisis deux pièces voisines.');
    return { donnees: { msr: ids, mapid: carte.id }, touchees: ids, refus: { 1: 'Ces deux pièces ne se touchent pas : le robot ne peut pas les réunir.' } };
  }
  if (action === 'ordre') {
    const ids = [...new Set((Array.isArray(corps.ids) ? corps.ids : []).map((x) => pieceDe(carte, x).id))];
    if (!ids.length) {
      if (carte.ordre2) throw new ErreurRobot('Ce robot suit toujours un ordre : modifie-le au lieu de le retirer.');
      return { donnees: { cleanOrder: [] } };
    }
    return { donnees: carte.ordre2 ? { cleanareaorder: ids.map((id, i) => ({ [id]: i + 1 })) } : { cleanOrder: ids } };
  }
  throw new ErreurRobot('Modification inconnue.');
}
export async function modifierCarte(nuage, robot, { donnees, refus = {} }) {
  const out = await nuage.majCarte(robot, donnees);
  const code = out.length === 1 ? Number(out[0].value) : 0;
  if (code) throw new ErreurRobot(refus[code] || `Le robot a refusé cette modification (code ${code}).`);
}
// Première étape d'une carte refaite : le robot parcourt le logement sans nettoyer.
export async function cartographier(nuage, robot) {
  const p = await nuage.lire(robot, ['3.1', '4.7', '4.17', '4.25']);
  if (enTache(p)) throw new ErreurRobot('Un nettoyage est en cours : arrête-le d\'abord.');
  if (Number(p['4.25']) === 1) throw new ErreurRobot('Le robot lave ses serpillières : attends la fin.');
  if (p['3.1'] != null && p['3.1'] < BATTERIE_MIN) throw new ErreurRobot(`Batterie trop faible (${p['3.1']} %) : laisse-le charger.`);
  try { await nuage.action(robot, 4, 1, [[1, 21]]); return { confirme: true }; } catch (e) {
    if (e.type === 'incertain') return { confirme: false };
    throw e;
  }
}

// --- Suivi par pièce ----------------------------------------------------------------
// suivi : { depuis, encours, passages: [{ le, fini, pieces: [[id, mode]], m2, minutes, carte }], cartes: { [carte]: { [pièce]: { aspire, lave, jours } } } }
// Une pièce n'est comptée que si l'historique du robot dit que le ménage est allé au bout. Les zones dessinées ne comptent pour aucune pièce.
export const JOURS_RETARD = 7; // sans choix du foyer
export const DELAIS_PIECE = [0, 2, 3, 5, 7, 14, 30]; // 0 : jamais en retard
const MIN = 60e3, JOUR = 1440 * MIN;
const vide = (t) => ({ depuis: new Date(t).toISOString(), encours: null, passages: [], cartes: {} });
const uniforme = (carte, mode) => carte.pieces.map((p) => [p.id, mode]);

// Ménage lancé par Tribu : les pièces et leurs modes sont connus.
export function suiviDepart(suivi, nettoyage, carte, t = Date.now()) {
  const n = nettoyage;
  const pieces = n.type === 'pieces' ? n.pieces.map((p) => [p.id, p.mode]) : n.type === 'zones' ? [] : carte?.pieces ? uniforme(carte, n.mode === 'auto' ? 'les_deux' : n.mode) : null;
  return { ...(suivi || vide(t)), encours: { debut: t, vu: false, progres: 0, pieces, carte: n.carte ?? carte?.id ?? null } };
}
// À chaque lecture de l'état → { suivi, besoin } ; besoin : 'pieces' (lire la carte), 'historique' (ménage fini) ou null.
export function suiviEtat(suivi, etat, t = Date.now()) {
  let s = suivi || vide(t), e = s.encours;
  if (etat.tache) {
    if ((!e || e.fin) && etat.genre) e = { debut: t - (Number(etat.minutes) || 0) * MIN, vu: true, progres: 0, genre: etat.genre, pieces: etat.genre === 'zones' ? [] : null, carte: null };
    else if (e && !e.fin) e = { ...e, vu: true, progres: Math.max(e.progres, Number(etat.progres) || 0) };
  } else if (e && !e.fin && (e.vu || t - e.debut > 20 * MIN)) e = { ...e, fin: t };
  if (e !== s.encours) s = { ...s, encours: e };
  return { suivi: s, besoin: e?.fin ? (!e.lu || t - e.lu >= MIN ? 'historique' : null) : e?.vu && !e.pieces ? 'pieces' : null };
}
// Ménage lancé depuis Dreamehome ou par le bouton du robot : pièces actives lues sur la carte.
export function suiviPieces(suivi, carte, global) {
  const e = suivi.encours;
  const mode = MODES.includes(global?.mode) ? global.mode : 'les_deux';
  const modeDe = (id) => (global?.parPiece && ['aspirer', 'laver', 'les_deux'][carte.reglages?.[id]?.[4]]) || mode;
  const ids = e.genre === 'pieces' ? carte.actives : carte.pieces.map((p) => p.id);
  return ids.length ? { ...suivi, encours: { ...e, pieces: ids.map((id) => [id, modeDe(id)]), carte: carte.id } } : suivi;
}
// Fin d'un ménage, vérifiée dans l'historique du robot (qui peut mettre quelques minutes à l'écrire).
export function suiviFin(suivi, historique, t = Date.now()) {
  const { encours: e, ...reste } = suivi;
  const dernier = suivi.passages[0] ? Date.parse(suivi.passages[0].le) : 0; // un ménage déjà noté ne sert pas deux fois
  const h = historique.find((x) => x.debut > dernier && x.debut >= e.debut - 10 * MIN && x.debut <= e.fin);
  if (!h && t - e.fin < 20 * MIN) return { ...suivi, encours: { ...e, lu: t } };
  if (!h && !e.vu) return { ...reste, encours: null }; // le robot n'est jamais parti
  const fini = h?.fini ?? e.progres >= 95;
  const le = new Date(h?.debut ?? e.debut).toISOString();
  const s = { ...reste, encours: null, passages: [{ le, fini, pieces: e.pieces || [], m2: h?.m2 ?? null, minutes: h?.minutes ?? null, carte: e.carte }, ...suivi.passages].slice(0, 60) };
  if (!fini || e.carte == null || !e.pieces?.length) return s;
  const c = { ...s.cartes[e.carte] };
  for (const [id, mode] of e.pieces) c[id] = { ...c[id], ...(mode !== 'laver' ? { aspire: le } : {}), ...(mode !== 'aspirer' ? { lave: le } : {}) };
  return { ...s, cartes: { ...s.cartes, [e.carte]: c } };
}
export function suiviDelai(suivi, carte, id, jours, t = Date.now()) {
  if (!DELAIS_PIECE.includes(Number(jours))) throw new ErreurRobot('Délai invalide.');
  const p = pieceDe(carte, id), s = suivi || vide(t), c = s.cartes[carte.id] || {};
  return { ...s, cartes: { ...s.cartes, [carte.id]: { ...c, [p.id]: { ...c[p.id], jours: Number(jours) } } } };
}
// Pièces dont le numéro a changé de sens (coupées, réunies), ou carte entière : leurs dates ne valent plus rien.
export function suiviOublier(suivi, carteId, ids = null) {
  if (!suivi?.cartes?.[carteId]) return suivi;
  const cartes = { ...suivi.cartes };
  if (ids) cartes[carteId] = Object.fromEntries(Object.entries(cartes[carteId]).filter(([id]) => !ids.includes(Number(id)))); else delete cartes[carteId];
  return { ...suivi, cartes };
}
// → [{ id, nom, jours }] : pièces à faire, la plus ancienne d'abord. Sans ménage connu, on compte depuis le début du suivi.
export function piecesEnRetard(suivi, carte, t = Date.now()) {
  if (!suivi || !carte) return [];
  return carte.pieces.map((p) => {
    const x = suivi.cartes[carte.id]?.[p.id] || {};
    const der = Math.max(Date.parse(x.aspire || suivi.depuis), Date.parse(x.lave || suivi.depuis));
    return { id: p.id, nom: p.nom, jours: Math.floor((t - der) / JOUR), seuil: x.jours ?? JOURS_RETARD };
  }).filter((p) => p.seuil && p.jours >= p.seuil).sort((a, b) => b.jours - a.jours).map(({ seuil: _s, ...p }) => p);
}
// Bilan du dimanche 18 h, ou null s'il n'y a rien à dire.
export const heureBilan = (d = new Date()) => { const { jour, minutes } = heureParis(d); return jour === 6 && minutes >= 1080 && minutes < 1095; };
export function bilanSemaine(suivi, carte, t = Date.now()) {
  if (!suivi) return null;
  const l = suivi.passages.filter((p) => t - Date.parse(p.le) < 7 * JOUR);
  const retard = piecesEnRetard(suivi, carte, t);
  if (!l.length && !retard.length) return null;
  const n = l.filter((p) => p.fini).length, m2 = l.reduce((a, p) => a + (p.m2 || 0), 0), coupes = l.length - n;
  const phrases = [`${n} ménage${n > 1 ? 's' : ''} terminé${n > 1 ? 's' : ''}${m2 ? `, ${m2} m²` : ''}${coupes ? `, ${coupes} interrompu${coupes > 1 ? 's' : ''}` : ''}.`];
  phrases.push(retard.length ? `À faire : ${retard.map((p) => `${p.nom} (${p.jours} j)`).join(', ')}.` : 'Toutes les pièces sont à jour.');
  return { cle: 'bilan', type: 'robot_bilan', titre: 'Robot : bilan de la semaine', corps: phrases.join(' ') };
}

// --- Pilotage manuel ----------------------------------------------------------------
// Chaque envoi fait avancer le robot un court instant : sans nouvel ordre, il s'arrête. Vitesses reprises de Valetudo.
const MOUVEMENTS = { debut: [0, 0], stop: [0, 0], avant: [250, 0], arriere: [-250, 0], gauche: [0, 45], droite: [0, -45] };
export async function piloter(nuage, robot, sens) {
  if (!Object.hasOwn(MOUVEMENTS, sens)) throw new ErreurRobot('Mouvement inconnu.');
  if (sens === 'debut') {
    const p = await nuage.lire(robot, ['2.1', '4.7', '4.17', '4.25']);
    if (enTache(p)) throw new ErreurRobot('Un nettoyage est en cours : arrête-le avant de piloter le robot.');
    if (Number(p['2.1']) === 11) throw new ErreurRobot('Le robot fait sa carte : attends la fin.');
    if (Number(p['4.25']) === 1) throw new ErreurRobot('Le robot lave ses serpillières : attends la fin.');
  }
  const [spdv, spdw] = MOUVEMENTS[sens];
  await nuage.ecrire(robot, { '4.15': JSON.stringify({ spdv, spdw, audio: sens === 'debut' ? 'true' : 'false', random: Math.floor(Math.random() * 65535) }) });
}

// --- Programmes de Tribu et alertes ----------------------------------------------
export function heureParis(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { jour: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
}
// Un programme est dû pendant les 15 minutes qui suivent son heure (la tâche planifiée passe toutes les 5 min), une seule fois.
export const FENETRE_MIN = 15;
export function programmeDu(prog, d = new Date()) {
  if (!prog.actif || !HEURE.test(String(prog.heure || '').slice(0, 5))) return false;
  const { jour, minutes } = heureParis(d);
  const [h, m] = prog.heure.split(':').map(Number);
  const du = (prog.jours || []).some((j) => { const e = (((jour - j) * 1440 + minutes - (h * 60 + m)) % 10080 + 10080) % 10080; return e < FENETRE_MIN; });
  return du && !(prog.dernier_le && d.getTime() - Date.parse(prog.dernier_le) < 20 * 60e3);
}

// Notifications à envoyer entre deux états : nouvelle erreur, bac ou sac à voir, ménage terminé.
export function nouveautes(avant, apres) {
  const l = [];
  if (!avant) return l;
  if (apres.erreur && apres.erreur.code !== avant.erreur?.code) l.push({ cle: `e${apres.erreur.code}`, type: 'robot_alerte', titre: `Robot : ${apres.erreur.titre.toLowerCase()}`, corps: apres.erreur.aide });
  const vues = new Set((avant.alertes || []).map((a) => a.cle));
  for (const a of apres.alertes || []) if (!vues.has(a.cle)) l.push({ cle: a.cle, type: 'robot_alerte', titre: `Robot : ${a.titre.toLowerCase()}`, corps: a.aide });
  if (avant.tache && !apres.tache && !apres.erreur) l.push({ cle: 'fini', type: 'robot_fini', titre: 'Le robot a terminé', corps: apres.m2 ? `${apres.m2} m² en ${apres.minutes ?? '?'} min.` : '' });
  return l;
}
export const perime = (quand, s) => !quand || Date.now() - Date.parse(quand) > s * 1000;
