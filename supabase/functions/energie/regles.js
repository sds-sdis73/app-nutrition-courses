// Règles pures du module « Énergie » (sans accès réseau), utilisées par la fonction energie
// et vérifiées par les tests unitaires (tests/unit/energie.test.js).
// Source des données : conso.boris.sh, qui relaie l'API Enedis « Data Connect » après le consentement du titulaire.
//   GET https://conso.boris.sh/api/<type>?pointId=<PRM>&dateDebut=AAAA-MM-JJ&dateFin=AAAA-MM-JJ (fin exclue)
//   consommation_quotidienne      → grandeur[0].points [{ v: '9271', d: '2026-04-01' }]               (Wh par jour)
//   courbe_de_charge_consommation → grandeur[0].points [{ v: '110', d: '2026-04-01 00:30:00' }]      (W moyens, fin de la demi-heure)
// Le jeton est un JWT dont le champ « sub » liste les numéros de compteur (PRM) autorisés.

export const API = 'https://conso.boris.sh/api';
export const JOURS_MAX = 365;   // une requête quotidienne : un an au plus
export const COURBE_JOURS = 7;  // une requête de courbe : 7 jours au plus
export const COURBE_GARDE = 60; // jours de courbe gardés

const b64urlEnTexte = (s) => {
  const b = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const plein = b + '='.repeat((4 - (b.length % 4)) % 4);
  return typeof atob === 'function' ? atob(plein) : Buffer.from(plein, 'base64').toString('binary');
};

// Jeton → numéros de compteur autorisés (14 chiffres), ou [] s'il est illisible.
export function prmsDuJeton(jeton) {
  const parts = String(jeton || '').trim().split('.');
  if (parts.length !== 3) return [];
  try {
    const sub = JSON.parse(b64urlEnTexte(parts[1])).sub;
    return (Array.isArray(sub) ? sub : [sub]).map(String).filter((p) => /^\d{14}$/.test(p));
  } catch { return []; }
}

const pad = (n) => String(n).padStart(2, '0');
export const isoJour = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const plusJours = (iso, n) => { const [a, m, j] = iso.split('-').map(Number); return isoJour(new Date(Date.UTC(a, m - 1, j + n))); };
// Date du jour à Paris (AAAA-MM-JJ).
export function aujourdhuiParis(maintenant = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(maintenant).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// Périodes à demander (fin exclue) : les jours manquants depuis le dernier connu (un an au plus),
// et la courbe des 7 derniers jours (Enedis publie la veille le lendemain matin).
export function periodes(aujourdhui, dernierJour = null) {
  const auPlusTot = plusJours(aujourdhui, -JOURS_MAX);
  let debut = dernierJour ? plusJours(dernierJour, 1) : auPlusTot;
  if (debut < auPlusTot) debut = auPlusTot;
  return {
    jours: debut < aujourdhui ? { debut, fin: aujourdhui } : null,
    courbe: { debut: plusJours(aujourdhui, -COURBE_JOURS), fin: aujourdhui },
  };
}

const points = (rep) => (Array.isArray(rep?.grandeur) ? rep.grandeur[0]?.points || [] : []);
// Réponse quotidienne → [{ jour, wh }] (valeurs absentes ignorées).
export const lireJours = (rep) => points(rep)
  .filter((p) => p && p.v != null && p.v !== '' && /^\d{4}-\d{2}-\d{2}/.test(p.d || ''))
  .map((p) => ({ jour: String(p.d).slice(0, 10), wh: Math.max(0, Math.round(Number(p.v))) }))
  .filter((p) => Number.isFinite(p.wh));
// Réponse de courbe → [{ instant: 'AAAA-MM-JJ HH:MM:SS', w }].
export const lireCourbe = (rep) => points(rep)
  .filter((p) => p && p.v != null && p.v !== '' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(p.d || ''))
  .map((p) => ({ instant: String(p.d).slice(0, 19), w: Math.max(0, Math.round(Number(p.v))) }))
  .filter((p) => Number.isFinite(p.w));

// Message d'erreur lisible à partir du code HTTP de conso.boris.sh.
export function messageErreur(statut) {
  if (statut === 401 || statut === 403) return 'Le jeton a été refusé : il a peut-être expiré ou été révoqué. Demande-en un nouveau sur conso.boris.sh.';
  if (statut === 404) return 'Pas de données pour ce compteur sur la période.';
  if (statut === 429) return 'Trop de demandes pour le moment : réessaie dans quelques minutes.';
  if (statut >= 500) return 'Le service de données Enedis ne répond pas pour le moment.';
  return `Lecture impossible (code ${statut}).`;
}
