const { test } = require('node:test');
const assert = require('node:assert/strict');
const app = require('./_app');

test('rayons devinés d\'après le nom de l\'article', () => {
  assert.equal(app.guessAisle('Carottes'), app.guessAisle('Courgettes'));
  assert.notEqual(app.guessAisle('Carottes'), app.guessAisle('Steak haché'));
  assert.notEqual(app.guessAisle('Lait demi-écrémé'), app.guessAisle('Farine'));
  assert.equal(app.guessAisle('Objet inconnu xyz'), 'Autres');
});

test('âge d\'un membre : calculé depuis la date de naissance, absent sinon', () => {
  assert.equal(Math.floor(app.ageOf({ naissance: '2000-01-01' }, new Date(2026, 0, 2))), 26);
  assert.equal(app.ageOf({ naissance: '' }), null);
  assert.equal(app.ageOf({}), null);
});
