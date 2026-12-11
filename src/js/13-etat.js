// ---------------------------------------------------------------------------
// État global
// ---------------------------------------------------------------------------
const state = {
  user: null,
  foyer: null,
  compte: null,
  comptes: [],
  authMode: 'login',
  // Une seule fois : l'Accueil s'ouvre désormais sur la journée de la famille (« Aujourd'hui ») et non plus sur « Moi ».
  tab: store.get('tab', ECRAN_OUVERTURE),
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

