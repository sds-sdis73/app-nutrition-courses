// ---------------------------------------------------------------------------
// État global
// ---------------------------------------------------------------------------
const state = {
  user: null,
  foyer: null,
  compte: null,
  comptes: [],
  authMode: 'login',
  // Tribu s'ouvre toujours sur l'Accueil (résumé de la maison), quel que soit le dernier onglet visité.
  tab: ECRAN_OUVERTURE,
  offline: false,
  push: null,
  settings: { store_name: '', store_slug: '' },
  links: {},
  week: mondayOf(new Date()),
  extras: [],
  members: [],
  placards: [],
  moving: null,
};

