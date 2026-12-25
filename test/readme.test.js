'use strict';

// Every claim of the README that can be run is run here, from the text of the README itself.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const mongoGuard = require('../index.js');

const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8').replaceAll('\r\n', '\n');
const example = (text) => {
  const found = [...readme.matchAll(/```js\n(.*?)```/gs)].map(([, code]) => code);
  const [code, ...more] = found.filter((block) => block.includes(text));
  assert.ok(code && more.length === 0, `one example with ${text}`);
  return code;
};
const load = (name) => {
  if (name === 'express-mongo-guard') return mongoGuard;
  assert.equal(name, 'express');
  return require('express5');
};
const run = (code, names, values) => new Function(...names, code)(...values);

test('the table "What it does"', () => {
  const rows = [...readme.matchAll(/^\| `(\{.*?\})`\s*\| (.*?)\s*\|$/gm)];
  assert.equal(rows.length, 5);
  for (const [, sent, received] of rows) {
    const input = JSON.parse(sent);
    const expected = received === 'the same' ? JSON.parse(sent) : JSON.parse(received.slice(1, -1));
    assert.deepEqual(mongoGuard.sanitize(input), expected);
  }
});

test('the setup, with the attack and the login of the README', async (t) => {
  const app = run(`${example('after the body parsers')}\nreturn app;`, ['require'], [load]);
  app.post('/', (req, res) => res.json(req.body));
  app.get('/find', (req, res) => res.json(req.query));
  const server = app.listen(0, '127.0.0.1');
  // Not at the end: a failed check would leave the server open, and the test run would never end.
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const [login, attack] = [...readme.matchAll(/```json\n(.*?)```/gs)].map(([, text]) => text);
  const post = async (body) => {
    const headers = { 'content-type': 'application/json' };
    return (await fetch(base, { method: 'POST', headers, body })).json();
  };
  assert.deepEqual(await post(login), JSON.parse(login));
  assert.deepEqual(await post(attack), { email: 'asma@example.com', password: {} });
  const query = async () => (await fetch(`${base}/find?age[$gt]=1`)).json();
  assert.deepEqual(await query(), { 'age[$gt]': '1' });
  app.set('query parser', 'extended');
  assert.deepEqual(await query(), { age: {} });
});

test('the example with onSanitize', () => {
  const lines = [];
  let middleware;
  run(
    example('Operator removed from'),
    ['app', 'mongoGuard', 'console'],
    [{ use: (used) => (middleware = used) }, mongoGuard, { warn: (line) => lines.push(line) }],
  );
  middleware({ method: 'POST', path: '/login', body: { $a: 1 } }, {}, () => {});
  assert.deepEqual(lines, ['Operator removed from body: POST /login']);
});

test('the examples with has() and sanitize()', () => {
  const [, hasLine, sanitizeLine] = example("require('express-mongo-guard');\n\nhas(").match(
    /^(has\(.*?\)); .*?\n(sanitize\(.*?\)); /m,
  );
  const call = (line) =>
    run(`return ${line}`, ['has', 'sanitize'], [mongoGuard.has, mongoGuard.sanitize]);
  assert.equal(call(hasLine), true);
  assert.deepEqual(call(sanitizeLine), { age: {}, city: 'Dhaka' });
});

test('the NestJS examples are the ones that scripts/runtimes.mjs runs', () => {
  const tested = readFileSync(join(__dirname, '..', 'scripts', 'runtimes.mjs'), 'utf8');
  const lines = [...readme.matchAll(/```ts\n(.*?)```/gs)].flatMap(([, code]) => code.split('\n'));
  const calls = lines.map((line) => line.trim()).filter((line) => /^(app\.|transform:)/.test(line));
  assert.ok(calls.length >= 5);
  // Without this the parser of NestJS runs after the guard, and nothing is checked.
  assert.match(
    readme,
    /NestFactory\.create<NestExpressApplication>\(AppModule, \{ bodyParser: false \}\)/,
  );
  for (const call of calls) assert.ok(tested.includes(call), call);
});

test('every option and default in the README is in the types, and the other way round', () => {
  const types = readFileSync(join(__dirname, '..', 'index.d.ts'), 'utf8');
  const inTypes = [...types.matchAll(/^ {4}(\w+)\?:/gm)].map(([, name]) => name);
  const inReadme = [...readme.matchAll(/^\| `(\w+)`\s+\| (?:none|`false`)/gm)].map(
    ([, name]) => name,
  );
  assert.deepEqual(inReadme.sort(), inTypes.sort());
});

test('every link inside the README leads somewhere', () => {
  for (const [, target] of readme.matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
    readFileSync(join(__dirname, '..', target));
  }
});
