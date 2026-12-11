// ---------------------------------------------------------------------------
// Écrans du cœur rangés dans les onglets, et analyseur « séance » du bouton « + ».
// Poêle : écran d'attente, remplacé dès qu'un module s'enregistre dans l'onglet « poele ».
// Cuisine : Repas et Courses (rendus par le module cuisine-mc, reliés à Monsieur Cuisine).
// Plus : Forme, réglages et outils (les autres écrans sont des modules de src/js/modules/).
// ---------------------------------------------------------------------------
Modules.register({ id: 'planning', onglet: 'cuisine', segment: 'Repas', ordre: 10, libelle: 'Ma semaine', rendu: () => '' });
Modules.register({ id: 'courses', onglet: 'cuisine', segment: 'Courses', ordre: 20, libelle: 'Liste de courses', rendu: () => '' });

Modules.register({ id: 'poele', onglet: 'poele', segment: 'Poêle', ordre: 99, libelle: 'Poêle',
  visible: () => !Modules.liste.some((x) => x.onglet === 'poele' && x.id !== 'poele'),
  rendu: () => Modules.bientot('Poêle à granulés', 'Le pilotage du poêle arrive ici avec son module.') });

Modules.register({ id: 'forme', onglet: 'plus', segment: 'Forme', ordre: 5, libelle: 'Forme', description: 'Séances, plan de la semaine et suivi',
  icone: I('<path d="m3 20 6.5-11 4 6.5L16 12l5 8z"/><path d="m8 11.5 1.5 1.5 1.6-1.6"/><circle cx="17.5" cy="5" r="1.8"/>'), rendu: () => renderForme() });

Modules.register({ id: 'plus', onglet: 'plus', libelle: 'Plus', rendu: () => Nav.menuPlus() });
Modules.register({ id: 'reglages', onglet: 'plus', segment: 'Réglages', ordre: 10, icone: I('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'), description: 'Compte, foyer, magasin, rappels', ouvrir: () => openSettings() });
Modules.register({ id: 'monsieur-cuisine', onglet: 'plus', segment: 'Monsieur Cuisine', ordre: 40, icone: ICON.chef, description: 'Planning, courses et recettes du robot', ouvrir: () => mcSheet() });
// Sauvegarde (Plus › Sauvegarde) : module univers-securite (src/js/modules/univers-securite.js).

// Analyseurs du cœur : séance. L'article de courses vient du module cuisine-mc, les événements et les tâches des modules agenda et taches.
// analyseArticles (phrase → articles) est partagée avec cuisine-mc.
const ARTICLE_VERBE = /^\s*(?:acheter|achète|achete|ajoute[rz]?|prendre|racheter|il (?:faut|manque)|plus de|courses?\s*:?)\s+/i;
// Article en tête : mot entier suivi d'une espace (« la », « les »…), ou élision (« l' », « d' ») : « lait » et « levure » restent entiers.
const ARTICLE_DET = /^(?:(?:de l|d|l)['’]\s*|(?:du|de la|des|de|un|une|le|la|les)\s+)/i;
function analyseArticles(texte) {
  const verbe = ARTICLE_VERBE.test(texte);
  const items = texte.replace(ARTICLE_VERBE, '').split(/\s*(?:,|;|\n|\bet\b|\+)\s*/i).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|cl|ml|x)?)\s+(.*)$/i);
    const nom = (m ? m[2] : x).replace(ARTICLE_DET, '').trim();
    return { nom: nom.charAt(0).toUpperCase() + nom.slice(1), qte: m ? m[1].replace(/\s+/g, ' ') : '' };
  }).filter((a) => a.nom.length > 1);
  return { verbe, items };
}
AjoutRapide.ajouter({
  module: 'forme', type: 'seance', libelle: 'Séance',
  analyser(texte) {
    const t = sansAccents(texte);
    if (!/\b(course|courir|footing|jogging|trail|renfo|renforcement|seance|velo|natation|nage|yoga|muscu|marche|rando)\b/.test(t)) return null;
    return { score: 0.6, resume: 'ouvrir Forme', donnees: texte };
  },
  ouvrir() { switchTab('forme'); },
});
