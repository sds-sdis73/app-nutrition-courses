// Module « Électroménager » : ce que chaque modèle sait faire, tiré de ce que la marque déclare pour l'appareil relié.
// Rien n'est supposé : programmes, bornes, commandes et réglages viennent des « capabilities » d'Electrolux et du « profile » de LG.
// Forme commune, gardée dans electro_appareils.fonctions et lue par l'écran :
//   { cavite, programmes: [{ code, nom, t, d, s, sd, surPlace }], differe, reglages: [{ cle, nom, chemin, type, valeurs, plage, unite }] }
//   t, d, s, sd = [min, max, pas, défaut] : température (°C), durée (s), départ différé (s), sonde (°C). type : bool | choix | nombre.

const objet = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
export const nombre = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
// Code inconnu : rendu lisible plutôt que caché.
export const lisible = (code) => { const t = String(code).replace(/_/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

export const PROGRAMMES_FOUR = {
  AIR_FRY: 'Friture à air', AIR_SOUS_VIDE: 'Sous vide à l\'air', ASSIST_PIZZA_EXPERT_REHEAT: 'Pizza expert : réchauffage', AUGRATIN: 'Gratin', BAKE: 'Voûte et sole', BAKE_BROIL: 'Voûte, sole et gril',
  BAKE_BROIL_FAN: 'Voûte, sole, gril et ventilation', BAKE_TRUE_FAN: 'Sole et chaleur tournante', BOTTOM: 'Sole', BOTTOM_GRILL: 'Sole et gril', BOTTOM_TRUE_FAN: 'Sole et chaleur tournante',
  BREAD_BAKING: 'Pain', BREAD_STEAMED: 'Pain à la vapeur', BROIL: 'Gril', BROIL_FAN: 'Gril ventilé', CATALYTIC_CLEANING: 'Nettoyage catalyse', CHEESE_BREAD_AIRFRY: 'Pain au fromage, friture à air',
  CHIPS_AIRFRY: 'Chips, friture à air', CONVENTIONAL_BAKE: 'Chaleur tournante', CONVENTIONAL_COOKING: 'Cuisson traditionnelle', CONVENTIONAL_ROAST: 'Rôtissage chaleur tournante',
  DEFROST: 'Décongélation', DEHYDRATE: 'Déshydratation', DESCALING: 'Détartrage', DIRECT_STEAM_REGENERATE: 'Réchauffage vapeur', DIRECT_STEAM_STEAM_BAKE: 'Cuisson avec vapeur', DOUGH_PROOFING: 'Levée de pâte',
  DOUGH_PROVING: 'Levée de pâte', DRYING: 'Séchage', FROZEN_FOOD: 'Plats surgelés', FROZEN_FOODS: 'Plats surgelés', FROZEN_FRENCH_FRIES_AIRFRY: 'Frites surgelées, friture à air', FULL_STEAM: 'Tout vapeur',
  GRILL: 'Gril', GRILL_FAN: 'Turbo gril', GUIDED_AIRFRY: 'Friture à air', GUIDED_AIRFRY_PLUS: 'Friture à air plus', GUIDED_BAKE_BREAD: 'Pain', GUIDED_BAKE_CAKE_MULTIPLE: 'Gâteaux sur plusieurs niveaux',
  GUIDED_BAKE_CAKE_SINGLE: 'Gâteau sur un niveau', GUIDED_BAKE_QUICHE_AND_PIZZA: 'Quiche et pizza', GUIDED_BAKE_READY_TO_BAKE: 'Produits prêts à cuire', GUIDED_DEFROST_BREAD_AND_BAKERY: 'Décongeler pain et viennoiseries',
  GUIDED_DEFROST_FRUIT_AND_VEGETABLES: 'Décongeler fruits et légumes', GUIDED_DEFROST_MEAT_FISH_POULTRY: 'Décongeler viande, poisson, volaille', GUIDED_DEHYDRATE: 'Déshydratation', GUIDED_DOUGH_PROVE: 'Levée de pâte',
  GUIDED_GRILL_THICK: 'Griller, pièces épaisses', GUIDED_GRILL_THIN: 'Griller, pièces fines', GUIDED_KEEP_WARM: 'Maintien au chaud', GUIDED_PLATE_WARM: 'Chauffe-plats', GUIDED_PRESERVE: 'Stérilisation',
  GUIDED_REFRESH: 'Rafraîchir', GUIDED_REHEAT_CRISP: 'Réchauffer, croustillant', GUIDED_REHEAT_MOIST: 'Réchauffer, moelleux', GUIDED_ROAST_MEAT_MEDIUM: 'Rôti, à point', GUIDED_ROAST_MEAT_WELL_DONE: 'Rôti, bien cuit',
  GUIDED_ROAST_VEGETABLES: 'Légumes rôtis', GUIDED_SLOW_COOK: 'Cuisson basse température', GUIDED_SOUS_VIDE: 'Sous vide', GUIDED_STANDARD_COOKING_FROZEN: 'Plats surgelés', GUIDED_STANDARD_FRESH_MULTIPLE: 'Plats frais, plusieurs niveaux',
  GUIDED_STANDARD_FRESH_SINGLE: 'Plat frais, un niveau', GUIDED_STEAM: 'Vapeur', GUIDED_STEW_CLOSED_CONTAINER: 'Mijoter, plat couvert', GUIDED_STEW_OPEN_CONTAINER: 'Mijoter, plat ouvert',
  HOT_AIR_BOTTOM: 'Air chaud et sole', HOT_AIR_BROIL: 'Air chaud et gril', HOT_AIR_TOP_BOTTOM: 'Air chaud, voûte et sole', HUMIDITY_HIGH: 'Humidité forte', HUMIDITY_LOW: 'Humidité faible', HUMIDITY_MEDIUM: 'Humidité moyenne',
  KEEP_WARM: 'Maintien au chaud', MANUAL_AIRFRY: 'Friture à air, manuel', MEAT_AND_FISH_STEAMED: 'Viande et poisson à la vapeur', MICROWAVE: 'Micro-ondes', MOIST_FAN_BAKE: 'Chaleur tournante humide',
  MOIST_FAN_BAKING: 'Chaleur tournante humide', MULTI_RACK: 'Plusieurs niveaux', NUGGETS_AIRFRY: 'Nuggets, friture à air', PASTA: 'Pâtes', PASTA_AND_PIZZA_STEAMED: 'Pâtes et pizza à la vapeur', PIES: 'Tartes',
  PIES_AND_CAKES_STEAMED: 'Tartes et gâteaux à la vapeur', PIZZA: 'Pizza', PIZZA_EXPERT_EXTENSION: 'Pizza expert : prolongation', PIZZA_EXPERT_MAIN: 'Pizza expert : cuisson', PIZZA_EXPERT_PREHEAT: 'Pizza expert : préchauffage',
  PLATE_WARMING: 'Chauffe-plats', POTATO_NATURA_AIRFRY: 'Pommes de terre, friture à air', PRE_HEAT: 'Préchauffage', PRESERVING: 'Stérilisation', PYRO_CLEAN_INTENSE: 'Pyrolyse intense', PYRO_CLEAN_LIGHT: 'Pyrolyse rapide',
  PYRO_CLEAN_NORMAL: 'Pyrolyse', SELF_CLEAN: 'Autonettoyage', SLOW_COOK: 'Cuisson basse température', SLOW_COOKER: 'Mijoteuse', SLOW_COOKING: 'Cuisson basse température', SOUS_VIDE: 'Sous vide', STEAM_BAKE: 'Cuisson vapeur',
  STEAM_CLEAN: 'Nettoyage vapeur', STEAM_CLEAN_DESCALE: 'Détartrage', STEAM_CLEAN_INTENSE: 'Nettoyage vapeur intense', STEAM_CLEAN_LIGHT: 'Nettoyage vapeur rapide', STEAM_CLEAN_PLUS: 'Nettoyage vapeur renforcé',
  STEAM_HIGH: 'Vapeur forte', STEAM_LOW: 'Vapeur douce', STEAM_MEDIUM: 'Vapeur moyenne', STEAM_REGENERATING: 'Réchauffage vapeur', STEAM_ROAST: 'Rôtissage vapeur', STEAM_SYSTEM_CLEAN_DRY: 'Séchage du circuit vapeur',
  STEAM_SYSTEM_CLEAN_RINSE: 'Rinçage du circuit vapeur', STEAMIFY: 'Steamify', TOP_BOTTOM: 'Voûte et sole', TRUE_FAN: 'Chaleur tournante', TURBO_GRILL: 'Turbo gril', VEGETABLES_STEAMED: 'Légumes à la vapeur',
  WATER_BATH: 'Bain-marie', YOGHURT: 'Yaourts',
};
export const nomProgramme = (code) => PROGRAMMES_FOUR[String(code).toUpperCase()] || lisible(code);
export const COURSES_LV = {
  AUTO: 'Auto', DELICATE: 'Délicat', DOWNLOAD_CYCLE: 'Programme téléchargé', ECO: 'Éco', EXPRESS: 'Express', HEAVY: 'Intensif', MACHINE_CLEAN: 'Nettoyage de la machine', NORMAL: 'Normal',
  QUICK: 'Rapide', REFRESH: 'Rafraîchir', RINSE: 'Rinçage', SHORT_MODE: 'Court', SPRAY: 'Jets', STEAM: 'Vapeur', TURBO: 'Turbo',
};
const NOMS_REGLAGES = {
  cavityLight: 'Lumière du four', childLock: 'Sécurité enfants', clockStyle: 'Style de l\'horloge', displayLight: 'Luminosité de l\'écran', keySoundTone: 'Son des touches', language: 'Langue',
  localTimeAutomaticMode: 'Mise à l\'heure', soundVolume: 'Volume', waterHardness: 'Dureté de l\'eau', fastHeatUpFeature: 'Préchauffage rapide', reminderTime: 'Minuteur', targetDurationEndAction: 'À la fin de la durée',
  targetFoodProbeTemperatureEndAction: 'Quand la sonde atteint sa température', targetMicrowavePower: 'Puissance du micro-ondes',
  currentDishWashingCourse: 'Programme', rinseLevel: 'Dose de liquide de rinçage', softeningLevel: 'Niveau d\'adoucisseur', mCReminder: 'Rappel de nettoyage de la machine', signalLevel: 'Volume du signal', cleanLReminder: 'Voyant de nettoyage',
};
const NOMS_VALEURS = {
  ON: 'Oui', OFF: 'Non', ENABLED: 'Activé', DISABLED: 'Désactivé', ECO: 'Éco', ANALOG: 'Aiguilles', DIGITAL: 'Chiffres', NOT_SELECTED: 'Non choisi', BEEP: 'Bip', CLICK: 'Clic', NONE: 'Aucun', AUTOMATIC: 'Automatique', MANUAL: 'Manuelle',
  HARD: 'Dure', MEDIUM: 'Moyenne', SOFT: 'Douce', FRENCH: 'Français', ENGLISH: 'Anglais', GERMAN: 'Allemand', ITALIAN: 'Italien', SPANISH: 'Espagnol', LOW: 'Faible', HIGH: 'Fort', MUTE: 'Muet', NORMAL: 'Normal',
  END_ACTION_NONE: 'Rien', END_ACTION_JUST_SHOW_TEMP: 'Afficher la température', END_ACTION_SILENT_NOTIFICATION: 'Message sans son', END_ACTION_SOUND_ALARM: 'Sonner', END_ACTION_SOUND_ALARM_STOP_COOKING: 'Sonner et arrêter',
  END_ACTION_SOUND_ALARM_WARM_HOLD: 'Sonner et maintenir au chaud', END_ACTION_START_COOKING: 'Commencer la cuisson', END_ACTION_STOP_COOKING: 'Arrêter la cuisson',
};
const nomValeur = (prop, v) => (prop === 'currentDishWashingCourse' && COURSES_LV[v]) || NOMS_VALEURS[v] || lisible(String(v).replace(/^(DISPLAY_LIGHT|STEP|LEVEL)_/, 'Niveau '));
const reglage = (chemin, reste) => ({ cle: chemin.join('.'), nom: NOMS_REGLAGES[chemin.at(-1)] || lisible(chemin.at(-1).replace(/([a-z])([A-Z])/g, '$1_$2')), chemin, ...reste });

// --- Four Electrolux ----------------------------------------------------------------
const ecrit = (c) => /write/.test(objet(c).access || '');
// [min, max, pas, défaut], ou null si le programme n'offre pas ce réglage.
function plage(c) {
  const min = nombre(c?.min), max = nombre(c?.max);
  if (!ecrit(c) || c.disabled === true || min === null || max === null) return null;
  return [min, max, nombre(c.step) ?? 1, nombre(c.default)];
}
// Déjà offerts par le formulaire de cuisson, doublons en °F, ou réservés au service de la marque (réseau, favoris, horloge).
const HORS_REGLAGES = /^(program|targetTemperature[CF]|targetFoodProbeTemperature[CF]|targetDuration|startTime|executeCommand|hideExecuteCommand|foodProbeSupported|networkInterface|favorite.*|applianceLocalTimeOffset|upperOven|bottomOven)$/;
export function fonctionsFour(capacites) {
  const c = objet(capacites);
  const cavite = ['upperOven', 'bottomOven'].find((k) => objet(c[k]).program) || null; // four à deux cavités : la première se pilote, l'autre se lit et s'arrête
  const four = cavite ? c[cavite] : c;
  const programmes = Object.entries(objet(objet(four.program).values)).filter(([, v]) => objet(v).disabled !== true).map(([code, v]) => {
    const p = (nom) => objet(v)[cavite ? `${cavite}/${nom}` : nom] ?? objet(v)[nom];
    return {
      code, nom: nomProgramme(code), t: plage(p('targetTemperatureC')), d: plage(p('targetDuration')), s: plage(p('startTime')), sd: plage(p('targetFoodProbeTemperatureC')),
      surPlace: nombre(p('hideExecuteCommand')?.default) === 1, // Electrolux interdit le lancement à distance (pyrolyse, détartrage…)
    };
  }).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  // Deux codes au même nom français : le code les départage.
  const doubles = programmes.filter((p) => programmes.some((x) => x !== p && x.nom === p.nom));
  for (const p of doubles) p.nom += ` (${lisible(p.code).toLowerCase()})`;
  const reglages = [];
  for (const base of cavite ? [cavite, null] : [null]) {
    for (const [k, v] of Object.entries(base ? c[base] : c)) {
      if (HORS_REGLAGES.test(k) || k.includes('/') || !ecrit(v) || !/read/.test(v.access) || v.disabled === true) continue;
      const chemin = base ? [base, k] : [k], valeurs = Object.keys(objet(v.values)).filter((x) => v.values[x]?.disabled !== true);
      if (v.type === 'boolean') reglages.push(reglage(chemin, { type: 'bool' }));
      else if (valeurs.length) reglages.push(reglage(chemin, { type: 'choix', valeurs: valeurs.map((x) => [/number|int/.test(v.type || '') ? Number(x) : x, nomValeur(k, x)]) }));
      else if (plage(v)) reglages.push(reglage(chemin, { type: 'nombre', plage: plage(v), ...(/time|duration/i.test(k) ? { unite: 's' } : /temperature/i.test(k) ? { unite: '°C' } : {}) }));
    }
  }
  const ordres = Object.keys(objet(objet(four.executeCommand).values));
  return { commandes: ordres.map((o) => (o === 'STOPRESET' ? 'STOP' : o)), fonctions: { cavite, programmes, differe: null, reglages } };
}


// Demande de cuisson vérifiée contre ce que le four accepte : { valeurs } prêtes à envoyer, dans l'ordre, ou { erreur }.
// Le four a-t-il bien ce réglage ? Compare une valeur envoyée à l'état relu.
const CHAMPS = { program: 'code', targetTemperatureC: 'cible', targetDuration: 'duree', targetFoodProbeTemperatureC: 'consigneSonde', startTime: 'attente' };
export function pris([champ, v], etat) {
  const lu = etat?.[CHAMPS[champ]];
  if (champ === 'program') return lu === v;
  if (v === 0) return !(lu > 0);
  return champ === 'startTime' ? Math.abs(lu - v) <= 120 && lu > 0 : lu === v; // le départ différé se décompte dès qu'il est réglé
}
export function preparerCuisson(fonctions, d, sondeBranchee = false) {
  const p = (fonctions?.programmes || []).find((x) => x.code === d?.programme);
  if (!p) return { erreur: 'Ce four n\'a pas ce mode de cuisson.' };
  if (p.surPlace) return { erreur: `« ${p.nom} » ne se lance que sur le four : Electrolux l'interdit à distance.` };
  const sonde = sondeBranchee && !!p.sd; // sonde branchée : c'est elle qui arrête la cuisson, pas la durée
  const valeurs = [['program', p.code]];
  const poser = (champ, limites, brut, nom, texte) => {
    if (brut === null || brut === undefined || brut === '') return null;
    const v = nombre(brut);
    if (!limites) return `« ${p.nom} » n'accepte pas de ${nom}.`;
    const [min, max, pas] = limites;
    if (v === null || v < min || v > max || (pas > 0 && Math.abs((v - min) / pas - Math.round((v - min) / pas)) > 1e-6)) return `${nom.charAt(0).toUpperCase()}${nom.slice(1)} : entre ${texte(min)} et ${texte(max)}${pas > 0 ? `, par pas de ${texte(pas)}` : ''}.`;
    valeurs.push([champ, v]);
    return null;
  };
  const degres = (v) => `${v} °C`, temps = (v) => (v % 60 ? `${v} s` : `${v / 60} min`);
  if (p.t && nombre(d.temperature) === null) return { erreur: 'Choisis une température.' };
  if (p.d && p.d[0] > 0 && !sonde && nombre(d.duree) === null) return { erreur: 'Ce mode demande une durée.' };
  if (sonde && nombre(d.sonde) === null) return { erreur: 'La sonde est branchée : choisis la température à cœur.' };
  const erreur = poser('targetTemperatureC', p.t, d.temperature, 'température', degres)
    || (sonde ? poser('targetFoodProbeTemperatureC', p.sd, d.sonde, 'température de sonde', degres) : poser('targetDuration', p.d, d.duree, 'durée', temps))
    || (d.depart ? poser('startTime', p.s, d.depart, 'départ différé', temps) : null);
  if (erreur) return { erreur };
  // Pas de durée demandée : celle d'une cuisson précédente est effacée.
  if (p.d && !sonde && p.d[0] === 0 && nombre(d.duree) === null) valeurs.push(['targetDuration', 0]);
  return { programme: p, valeurs };
}

// --- Lave-vaisselle LG ----------------------------------------------------------------
const premier = (x) => objet(Array.isArray(x) ? x[0] : x);
export function fonctionsLV(profil) {
  const reglages = [];
  let commandes = [], differe = null;
  for (const [ressource, props] of Object.entries(premier(objet(profil).property))) {
    for (const [prop, d] of Object.entries(objet(props))) {
      if (!Array.isArray(d?.mode) || !d.mode.includes('w')) continue;
      const w = d.value?.w;
      if (prop === 'dishWasherOperationMode') { commandes = Array.isArray(w) ? w.map(String) : []; continue; }
      const limites = nombre(w?.min) !== null && nombre(w?.max) !== null ? [nombre(w.min), nombre(w.max), nombre(w.step) || 1, null] : null;
      if (prop === 'relativeHourToStart') { differe = limites; continue; }
      if (d.type === 'boolean') reglages.push(reglage([ressource, prop], { type: 'bool' }));
      else if (Array.isArray(w) && w.length) reglages.push(reglage([ressource, prop], { type: 'choix', valeurs: w.map((x) => [x, nomValeur(prop, x)]) }));
      else if (limites) reglages.push(reglage([ressource, prop], { type: 'nombre', plage: limites }));
    }
  }
  return { commandes, fonctions: { cavite: null, programmes: [], differe, reglages } };
}

// --- Réglages, communs aux deux ---------------------------------------------------------
const au = (o, chemin) => chemin.reduce((x, k) => objet(x)[k], o);
export const imbriquer = (chemin, v) => chemin.reduceRight((x, k) => ({ [k]: x }), v);
// Valeurs actuelles des réglages, par clé ; un réglage que l'appareil ne communique pas est absent. Les durées négatives d'Electrolux veulent dire « aucune ».
export function valeursReglages(fonctions, etat) {
  const l = {};
  for (const r of fonctions?.reglages || []) {
    const v = au(etat, r.chemin);
    if (v === undefined || v === null || typeof v === 'object') continue;
    l[r.cle] = r.type === 'nombre' && Number(v) < 0 ? null : v;
  }
  return l;
}
export function verifierReglage(fonctions, cle, valeur) {
  const r = (fonctions?.reglages || []).find((x) => x.cle === cle);
  if (!r) return { erreur: 'Cet appareil n\'a pas ce réglage.' };
  const bon = r.type === 'bool' ? typeof valeur === 'boolean' : r.type === 'choix' ? r.valeurs.some(([v]) => v === valeur) : typeof valeur === 'number' && valeur >= r.plage[0] && valeur <= r.plage[1];
  return bon ? { reglage: r } : { erreur: `« ${r.nom} » : valeur refusée.` };
}
