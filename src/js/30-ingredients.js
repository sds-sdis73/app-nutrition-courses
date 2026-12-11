// ---------------------------------------------------------------------------
// Rayons : rangement d'un article d'après son nom (guessAisle)
// ---------------------------------------------------------------------------
const AISLE_WORDS = {
  'Fruits & légumes': 'oignon, echalote, ail, carotte, courgette, tomate, poivron, aubergine, pomme, poire, banane, citron, orange, salade, laitue, epinard, brocoli, chou, poireau, celeri, concombre, champignon, pomme de terre, patate, avocat, fraise, framboise, myrtille, kiwi, mangue, ananas, radis, navet, betterave, potiron, butternut, courge, haricot vert, petit pois, mais, fenouil, artichaut, asperge, raisin, peche, abricot, gingembre, citron vert',
  'Boucherie & poissonnerie': 'boeuf, veau, porc, poulet, cuisse de poulet, dinde, canard, agneau, steak, hache, viande, escalope, filet, saumon, cabillaud, thon, crevette, poisson, moule, lardon, jambon, chorizo, saucisse, bacon, merguez',
  'Crèmerie & œufs': 'lait, beurre, creme, oeuf, yaourt, fromage blanc, skyr, margarine',
  'Fromages': 'fromage, emmental, gruyere, comte, parmesan, mozzarella, feta, chevre, reblochon, raclette, beaufort, tomme, cheddar, ricotta, mascarpone',
  'Boulangerie': 'pain, baguette, brioche, tortilla, wrap, pain de mie, pita',
  'Épicerie salée': 'pate, spaghetti, coquillette, tagliatelle, riz, quinoa, semoule, boulgour, lentille, pois chiche, farine, huile, vinaigre, moutarde, sauce soja, bouillon, chapelure, fecule, maizena, olive, cornichon',
  'Épicerie sucrée': 'sucre, chocolat, miel, confiture, levure, cacao, vanille, sirop, biscuit, cereale, flocon, avoine, amande, noisette, noix',
  'Conserves': 'conserve, coulis, concentre de tomate, tomate pelee, pulpe de tomate, haricot rouge, lait de coco',
  'Surgelés': 'surgele, glace',
  'Boissons': 'eau, jus, vin, biere, soda, cafe, the',
  'Entretien & maison': 'lessive, adoucissant, liquide vaisselle, pastille lave vaisselle, tablette lave vaisselle, eponge, essuie tout, sopalin, papier toilette, sac poubelle, nettoyant, javel, vinaigre blanc, desinfectant, serpilliere, aluminium, film alimentaire, papier cuisson, ampoule, pile, allumette, bougie, mouchoir',
  'Hygiène & beauté': 'shampoing, apres shampoing, gel douche, dentifrice, brosse a dent, savon, deodorant, coton, coton tige, rasoir, mousse a raser, creme hydratante, serviette hygienique, tampon, protege slip, maquillage, demaquillant, creme solaire',
  'Bébé & animaux': 'couche, lingette, lait infantile, petit pot, croquette, patee, litiere',
  'Herbes & épices': 'sel, poivre, persil, basilic, coriandre, ciboulette, thym, laurier, romarin, cumin, curry, paprika, muscade, cannelle, piment, herbes de provence, origan, curcuma, estragon, menthe',
};
const AISLE_INDEX = Object.entries(AISLE_WORDS)
  .flatMap(([aisle, words]) => words.split(',').map((w) => [ingKey(w), aisle]))
  .sort((a, b) => b[0].length - a[0].length);

function guessAisle(name) {
  const n = ` ${ingKey(name)} `;
  for (const [w, aisle] of AISLE_INDEX) if (n.includes(` ${w} `)) return aisle;
  for (const [w, aisle] of AISLE_INDEX) if (w.length >= 4 && n.includes(` ${w}`)) return aisle;
  return 'Autres';
}

