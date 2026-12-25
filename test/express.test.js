'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { after, before, describe, test } = require('node:test');
const multer = require('multer');
const mongoGuard = require('../index.js');

const attack = { email: 'a.b@example.com', password: { $ne: null } };

for (const name of ['express4', 'express5']) {
  const express = require(name);
  const { version } = require(`${name}/package.json`);

  describe(`Express ${version}`, () => {
    const servers = [];
    after(() => servers.forEach((server) => server.close()));

    async function start(setUp) {
      const app = express();
      app.set('query parser', 'extended');
      setUp(app);
      // Express needs four arguments to see an error handler.
      // eslint-disable-next-line no-unused-vars
      app.use((error, req, res, next) => res.status(500).json({ error: error.message }));
      const server = app.listen(0, '127.0.0.1');
      servers.push(server);
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${server.address().port}`;
      return async (path, init) => {
        const response = await fetch(base + path, init);
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
      };
    }
    const json = (body) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    let call;
    before(async () => {
      call = await start((app) => {
        app.use(express.json(), express.urlencoded({ extended: true }));
        app.use(mongoGuard());
        app.post('/body', (req, res) => res.json(req.body));
        app.get('/query', (req, res) => res.json({ first: req.query, again: req.query }));
        app.get('/user/:id', (req, res) => res.json(req.params));
      });
    });

    test('JSON body: the operator goes, the values stay', async () => {
      assert.deepEqual(await call('/body', json(attack)), {
        email: 'a.b@example.com',
        password: {},
      });
      const normal = { password: 'pa$$word', text: 'a\nb', n: 0, tags: ['$x'] };
      assert.deepEqual(await call('/body', json(normal)), normal);
    });

    test('form body', async () => {
      const body = await call('/body', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'email=a.b%40example.com&password[$ne]=',
      });
      assert.deepEqual(body, { email: 'a.b@example.com', password: {} });
    });

    test('query: stays clean each time it is read', async () => {
      for (const path of ['/query?age[$gt]=1&city=Dhaka', '/query?age%5B%24gt%5D=1&city=Dhaka']) {
        const expected = { age: {}, city: 'Dhaka' };
        assert.deepEqual(await call(path), { first: expected, again: expected });
      }
      assert.deepEqual(await call('/query'), { first: {}, again: {} });
    });

    test('route parameters are text and stay as they are', async () => {
      assert.deepEqual(await call('/user/$ne'), { id: '$ne' });
    });

    test('query stays clean with the simple query parser', async () => {
      const get = await start((app) => {
        app.set('query parser', 'simple');
        app.use(mongoGuard());
        app.get('/', (req, res) => res.json(req.query));
      });
      assert.deepEqual(await get('/?$where=1&a[$ne]=1&b=2'), { 'a[$ne]': '1', b: '2' });
    });

    test('later middleware can still set its own query', async () => {
      const get = await start((app) => {
        app.use(mongoGuard());
        app.use((req, res, next) => {
          req.query = { page: Number(req.query.page) };
          next();
        });
        app.get('/', (req, res) => res.json(req.query));
      });
      assert.deepEqual(await get('/?page=2'), { page: 2 });
    });

    test('query stays clean in a router and after the URL is rewritten', async () => {
      const get = await start((app) => {
        app.use(mongoGuard());
        const router = express.Router();
        router.get('/new', (req, res) => res.json(req.query));
        app.use('/api', (req, res, next) => {
          req.url = '/new?a[$ne]=1';
          next();
        });
        app.use('/api', router);
      });
      assert.deepEqual(await get('/api/old?b[$ne]=1'), { b: {} });
    });

    test('files and fields sent with multer: guard after multer', async () => {
      const post = await start((app) => {
        app.post('/', multer().single('file'), mongoGuard(), (req, res) =>
          res.json({ body: req.body, file: req.file.buffer.toString() }),
        );
      });
      const form = new FormData();
      form.set('password[$ne]', 'x');
      form.set('name', 'Asma $');
      form.set('file', new Blob(['$ne . content']), 'a.txt');
      assert.deepEqual(await post('/', { method: 'POST', body: form }), {
        body: { password: {}, name: 'Asma $' },
        file: '$ne . content',
      });
    });

    test('onSanitize and dryRun', async () => {
      const found = [];
      const post = await start((app) => {
        app.use(express.json());
        app.use(
          mongoGuard({ dryRun: true, onSanitize: ({ req, key }) => found.push([req.path, key]) }),
        );
        app.post('/', (req, res) => res.json({ body: req.body, query: req.query }));
      });
      assert.deepEqual(await post('/?a[$ne]=1', json(attack)), {
        body: attack,
        query: { a: { $ne: '1' } },
      });
      assert.deepEqual(found, [
        ['/', 'body'],
        ['/', 'query'],
      ]);
      await post('/?a=1', json({ a: 1 }));
      assert.equal(found.length, 2);
    });
  });
}

// Correct order, and nothing to parse: no warning may come.
for (const name of ['express4', 'express5']) {
  const empty = {
    'an empty body in chunks': ['POST', { 'transfer-encoding': 'chunked' }],
    'an empty body': ['POST', { 'content-length': '0' }],
    'no body, but a content type': ['GET', {}],
  };
  for (const [title, [method, extra]] of Object.entries(empty)) {
    test(`no too early warning, ${name}, ${title}`, async (t) => {
      const express = require(name);
      const path = require.resolve('../index.js');
      delete require.cache[path];
      const freshGuard = require(path);
      const codes = [];
      const listen = (warning) => codes.push(warning.code);
      process.on('warning', listen);
      t.after(() => process.off('warning', listen));
      const app = express();
      app.use(express.json(), express.urlencoded({ extended: true }), freshGuard());
      app.use((req, res) => res.end());
      const server = app.listen(0, '127.0.0.1');
      t.after(() => server.close());
      await new Promise((resolve) => server.once('listening', resolve));
      await new Promise((resolve, reject) => {
        const headers = { 'content-type': 'application/json', ...extra };
        const { port } = server.address();
        const request = http.request({ port, host: '127.0.0.1', method, headers });
        request.on('response', (response) => response.resume().on('end', resolve));
        request.on('error', reject).end();
      });
      await new Promise(setImmediate);
      assert.deepEqual(codes, []);
    });
  }
}

test('no too early warning when other code already reads the body as a stream', async () => {
  const path = require.resolve('../index.js');
  delete require.cache[path];
  const freshGuard = require(path);
  const codes = [];
  const listen = (warning) => codes.push(warning.code);
  process.on('warning', listen);
  const headers = { 'content-type': 'application/json', 'content-length': '9' };
  freshGuard()({ readableDidRead: true, readableEnded: false, headers }, {}, () => {});
  await new Promise(setImmediate);
  process.off('warning', listen);
  assert.deepEqual(codes, []);
});

// A serverless platform puts the raw content in req.body before Express runs.
for (const body of [Buffer.from('{"$ne":1}'), '{"$ne":1}', undefined, {}, { a: 1 }]) {
  const raw = body === undefined || typeof body === 'string' || Buffer.isBuffer(body);
  const expected = raw || Object.keys(body).length === 0 ? 1 : 0;
  test(`too early warning, body set to ${JSON.stringify(body)}: ${expected}`, async () => {
    const path = require.resolve('../index.js');
    delete require.cache[path];
    const freshGuard = require(path);
    const codes = [];
    const listen = (warning) => codes.push(warning.code);
    process.on('warning', listen);
    const headers = { 'content-type': 'application/json', 'content-length': '9' };
    freshGuard()({ readableDidRead: false, headers, body }, {}, () => {});
    await new Promise(setImmediate);
    process.off('warning', listen);
    assert.deepEqual(codes, Array(expected).fill('EXPRESS_MONGO_GUARD_TOO_EARLY'));
  });
}

// The warning is given once per process, so each case loads a fresh copy of the package.
for (const name of ['express4', 'express5']) {
  const express = require(name);
  const form = () => express.urlencoded({ extended: true });
  const cases = [
    ['guard, json: JSON', (guard) => [guard, express.json()], 'application/json', 1],
    ['form, guard, json: JSON', (guard) => [form(), guard, express.json()], 'application/json', 1],
    ['json, guard: JSON', (guard) => [express.json(), guard], 'application/json', 0],
    ['json, form, guard: JSON', (guard) => [express.json(), form(), guard], 'application/json', 0],
    ['guard, json: text', (guard) => [guard, express.json()], 'text/plain', 0],
    ['guard, form: form', (guard) => [guard, form()], 'application/x-www-form-urlencoded', 1],
    [
      'guard, json: JSON in chunks',
      (guard) => [guard, express.json()],
      'application/json',
      1,
      true,
    ],
  ];
  for (const [title, order, type, expected, chunked] of cases) {
    test(`too early warning, ${name}, ${title}`, async () => {
      const path = require.resolve('../index.js');
      delete require.cache[path];
      const freshGuard = require(path);
      const codes = [];
      const listen = (warning) => codes.push(warning.code);
      process.on('warning', listen);
      const app = express();
      app.use(...order(freshGuard()));
      app.use((req, res) => res.json({}));
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      const url = `http://127.0.0.1:${server.address().port}/`;
      await fetch(url);
      for (const body of ['{}', '{"a":1}']) {
        const init = { method: 'POST', headers: { 'content-type': type }, body };
        // A stream has no known length: it is sent with transfer-encoding instead.
        if (chunked) Object.assign(init, { body: new Blob([body]).stream(), duplex: 'half' });
        await fetch(url, init);
      }
      await new Promise(setImmediate);
      process.off('warning', listen);
      server.close();
      assert.deepEqual(codes, Array(expected).fill('EXPRESS_MONGO_GUARD_TOO_EARLY'));
    });
  }
}
