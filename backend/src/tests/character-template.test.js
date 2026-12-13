// Character prompt templates: {{var}} and {{#if flag}}..{{else}}..{{/if}} only. Run: node backend/src/tests/character-template.test.js
const assert = require('assert');
const { render, variablesIn, validate } = require('../utils/characterTemplate');

// plain substitution
assert.strictEqual(render('Hi {{name}}!', { name: 'Sam' }), 'Hi Sam!');
assert.strictEqual(render('{{a}}{{b}}', { a: 1, b: 'x' }), '1x');
// if / else, both ways, and without else
assert.strictEqual(render('{{#if on}}yes{{else}}no{{/if}}', { on: true }), 'yes');
assert.strictEqual(render('{{#if on}}yes{{else}}no{{/if}}', { on: false }), 'no');
assert.strictEqual(render('a{{#if on}}B{{/if}}c', { on: false }), 'ac');
assert.strictEqual(render('a{{#if on}}B{{/if}}c', { on: true }), 'aBc');
// variables inside an if branch are substituted
assert.strictEqual(render('{{#if on}}[{{x}}]{{else}}({{y}}){{/if}}', { on: true, x: 'X', y: 'Y' }), '[X]');
// unknown variable throws
assert.throws(() => render('{{nope}}', {}), /Unknown variable: nope/);
assert.throws(() => render('{{#if nope}}a{{/if}}', {}), /Unknown variable: nope/);
// single braces untouched (JSON examples in prompts)
assert.strictEqual(render('Output {"a":1} and [{"x":"y"}]', {}), 'Output {"a":1} and [{"x":"y"}]');
// values are never re-expanded
assert.strictEqual(render('{{a}}', { a: '{{b}}', b: 'no' }), '{{b}}');
// multi-line branches
assert.strictEqual(render('x\n{{#if on}}\nA\n{{else}}\nB\n{{/if}}\ny', { on: false }), 'x\n\nB\n\ny');
// variablesIn / validate
assert.deepStrictEqual(variablesIn('{{a}} {{#if b}}{{c}}{{else}}{{a}}{{/if}}').sort(), ['a', 'b', 'c']);
assert.deepStrictEqual(validate('{{a}} {{zzz}}', ['a']), ['zzz']);
assert.deepStrictEqual(validate('{{a}}', ['a']), []);
// malformed: unclosed if
assert.throws(() => render('{{#if a}}x', { a: true }), /Unclosed/);
assert.deepStrictEqual(validate('{{#if a}}x', ['a']).length > 0, true);
console.log('character-template: all passed');
