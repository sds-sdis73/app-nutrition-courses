// ---------------------------------------------------------------------------
// Grand écran (ordinateur) : même appli, mise en page dédiée
// ---------------------------------------------------------------------------
// Ordinateur = fenêtre d'au moins 1024 px ET souris ou pavé tactile (une tablette au doigt garde la version téléphone).
// La classe « ordi » posée sur <html> active src/css/80-ordinateur.css ; les écrans qui changent de structure
// (Accueil, Repas + Courses, Agenda, Tâches) lisent Ecran.ordi() pendant leur rendu.
const Ecran = {
  requete: '(min-width: 1024px) and (hover: hover) and (pointer: fine)',
  mq: null,
  ordi() { return !!this.mq?.matches; },
  // Écrans affichés côte à côte sur ordinateur : [gauche, droite, libellé dans la colonne de navigation].
  DUOS: [['planning', 'courses', 'Repas et courses']],
  duo(id) { return this.ordi() ? this.DUOS.find((d) => d.includes(id)) || null : null; },
  installer() {
    if (typeof window.matchMedia !== 'function') return;
    this.mq = window.matchMedia(this.requete);
    const appliquer = () => {
      document.documentElement.classList.toggle('ordi', this.ordi());
      // Changement de taille de fenêtre (ou écran débranché) : l'écran courant est redessiné dans l'autre mise en page.
      if (state.loaded && !document.body.classList.contains('logged-out')) render();
    };
    document.documentElement.classList.toggle('ordi', this.ordi());
    this.mq.addEventListener?.('change', appliquer);
  },
};
Ecran.installer();
