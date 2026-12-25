'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoGuard = require('../index.js');
const { sanitize, has } = mongoGuard;

test('removes operators at every depth, also inside arrays', () => {
  const input = {
    password: { $ne: null },
    $where: '1',
    list: [{ $gt: '' }, [{ deep: { $regex: '.*', ok: 1 } }]],
  };
  assert.deepEqual(sanitize(input), { password: {}, list: [{}, [{ deep: { ok: 1 } }]] });
});

test('removes keys with a dot, keeps them with allowDots', () => {
  assert.deepEqual(sanitize({ 'user.role': 'admin', a: 1 }), { a: 1 });
  assert.deepEqual(sanitize({ 'user.role': 'x', $set: 1 }, { allowDots: true }), {
    'user.role': 'x',
  });
});

test('allowDots allows only the dot: every key that starts with $ goes', () => {
  const input = { $1: 1, $: 1, '$.a': 1, $_: 1, $$: 1, 'a.$b': 1 };
  assert.deepEqual(sanitize(input, { allowDots: true }), { 'a.$b': 1 });
});

test('never changes a value', () => {
  const values = {
    password: 'pa$$word',
    price: '$5.00',
    email: 'a.b@example.com',
    text: 'line 1\nline 2\ttab',
    operator: '$ne',
    empty: '',
    zero: 0,
    no: false,
    nothing: null,
    a$b: 'dollar in the middle of a key',
    bangla: 'আমার সোনার বাংলা',
    list: ['$a', 'b.c', null, 0],
  };
  const copy = structuredClone(values);
  assert.deepEqual(sanitize(values), copy);
  assert.equal(has(values), false);
});

test('returns the same object, and leaves simple values alone', () => {
  const input = { $a: 1 };
  assert.equal(sanitize(input), input);
  for (const value of ['$ne', 5, true, null, undefined]) assert.equal(sanitize(value), value);
});

test('replaceWith renames the key and still cleans the value', () => {
  assert.deepEqual(sanitize({ $ne: { $gt: 1 }, 'a.b.c': 2, $$x: 3 }, { replaceWith: '_' }), {
    _ne: { _gt: 1 },
    a_b_c: 2,
    _$x: 3,
  });
});

test('a renamed key never overwrites another key', () => {
  for (const text of ['{"_role":"user","$role":"admin"}', '{"$role":"admin","_role":"user"}']) {
    assert.deepEqual(sanitize(JSON.parse(text), { replaceWith: '_' }), { _role: 'user' });
  }
});

test('a replacement that is an operator itself is ignored: the key is removed', () => {
  for (const replaceWith of ['$', '$x', '.', 'a.b', '']) {
    assert.deepEqual(sanitize({ $ne: 1, a: 1 }, { replaceWith }), { a: 1 });
  }
  assert.deepEqual(sanitize({ $ne: 1 }, { replaceWith: '.', allowDots: true }), {});
  // The text is used as it is: "$&" does not bring the removed "$" back.
  assert.deepEqual(sanitize({ $ne: 1 }, { replaceWith: 'x$&' }), { 'x$&ne': 1 });
});

test('renaming cannot build __proto__, constructor or prototype', () => {
  const cases = [
    ['{"$_proto__":{"admin":true}}', '_'],
    ['{"$onstructor":{"admin":true}}', 'c'],
    ['{"$rototype":{"admin":true}}', 'p'],
  ];
  for (const [text, replaceWith] of cases) {
    const result = sanitize(JSON.parse(text), { replaceWith });
    assert.deepEqual(Object.getOwnPropertyNames(result), []);
    assert.equal(result.admin, undefined);
  }
});

test('cleans operators hidden under an own __proto__ key', () => {
  const input = JSON.parse('{"__proto__":{"$ne":1,"ok":1}}');
  sanitize(input);
  assert.equal(JSON.stringify(input), '{"__proto__":{"ok":1}}');
});

test('cleans named keys on arrays and objects without a prototype', () => {
  const list = Object.assign([1, 2], { $ne: 1 });
  assert.equal(has(list), true);
  assert.equal(has(sanitize(list)), false);
  assert.equal(list.length, 2);
  const bare = Object.assign(Object.create(null), { $ne: 1, a: 1 });
  assert.deepEqual(Object.keys(sanitize(bare)), ['a']);
});

test('survives very deep nesting and cycles', () => {
  const depth = 200_000;
  const root = {};
  let object = root;
  for (let i = 0; i < depth; i++) object = object.a = {};
  object.$ne = 1;
  assert.equal(has(root), true);
  assert.equal(has(sanitize(root)), false);

  const cycle = { $ne: 1 };
  cycle.self = cycle;
  assert.deepEqual(Object.keys(sanitize(cycle)), ['self']);
});

test('leaves binary data alone', () => {
  const file = Buffer.from('$ne');
  assert.equal(sanitize({ file }).file, file);
  assert.equal(file.toString(), '$ne');
  // Reading the content key by key would make a large upload slow.
  Object.defineProperty(file, 'searched', {
    enumerable: true,
    get: () => assert.fail('the content was searched'),
  });
  sanitize({ file });
});

test('fails loudly instead of leaving an operator on a frozen object', () => {
  assert.throws(() => sanitize(Object.freeze({ $ne: 1 })), TypeError);
});

test('has() and dryRun change nothing', () => {
  const input = { a: { $ne: 1 }, 'b.c': 1 };
  const copy = structuredClone(input);
  assert.equal(has(input), true);
  assert.equal(sanitize(input, { dryRun: true }), input);
  assert.deepEqual(input, copy);
  assert.equal(has({ 'b.c': 1 }, true), false);
  assert.equal(has({ $b: 1 }, true), true);
});

test('wrong options fail at start', () => {
  assert.throws(() => mongoGuard({ replaceWith: 5 }), /replaceWith must be a string/);
  assert.throws(() => mongoGuard({ onSanitize: true }), /onSanitize must be a function/);
  for (const name of ['dryRun', 'allowDots']) {
    assert.throws(() => mongoGuard({ [name]: 'false' }), /must be true or false/);
    assert.throws(() => sanitize({}, { [name]: 0 }), /must be true or false/);
    mongoGuard({ [name]: undefined });
  }
  assert.throws(() => mongoGuard({ onsanitize() {} }), /unknown option onsanitize/);
  assert.throws(() => mongoGuard('x'), /options must be an object/);
  assert.throws(() => mongoGuard(null), /options must be an object/);
});

test('random objects: no forbidden key survives, everything else is unchanged', () => {
  let state = 7;
  const random = (n) => (state = (state * 48271) % 2147483647) % n;
  const names = ['a', 'b$', 'c d', '$ne', '$', 'x.y', '.', '$$x', 'মূল্য', '0'];
  const make = (depth) => {
    const kind = random(depth > 4 ? 3 : 6);
    if (kind < 3) return ['$ne', 'a.b', 3][kind];
    if (kind === 3) return Array.from({ length: random(4) }, () => make(depth + 1));
    return Object.fromEntries(
      Array.from({ length: random(5) }, () => [names[random(names.length)], make(depth + 1)]),
    );
  };
  // Written differently from the package on purpose: a copy, by recursion.
  const expected = (value) => {
    if (Array.isArray(value)) return value.map(expected);
    if (typeof value !== 'object') return value;
    const kept = Object.entries(value).filter(([key]) => key[0] !== '$' && !key.includes('.'));
    return Object.fromEntries(kept.map(([key, inner]) => [key, expected(inner)]));
  };
  for (let i = 0; i < 20_000; i++) {
    const input = make(0);
    const want = expected(input);
    assert.deepEqual(sanitize(input), want);
  }
});

test('raw content set by a platform is not read byte by byte', () => {
  for (const type of ['image/png', 'application/json', 'application/x-www-form-urlencoded']) {
    const headers = { 'content-type': type, 'content-length': '9' };
    for (const body of [Buffer.alloc(30_000_000), 'x'.repeat(30_000_000)]) {
      const started = performance.now();
      mongoGuard()({ readableDidRead: false, headers, body }, {}, () => {});
      assert.ok(performance.now() - started < 500, `${type}: slow`);
    }
  }
});

test('import and require give the same functions', async () => {
  const esm = await import('../index.mjs');
  assert.equal(esm.default, mongoGuard);
  assert.equal(esm.mongoGuard, mongoGuard);
  assert.equal(esm.sanitize, sanitize);
  assert.equal(esm.has, has);
  assert.equal(mongoGuard.default, mongoGuard);
});

test('checks params and headers, and dryRun does not touch the request', () => {
  const request = () => ({ params: { $a: 1, id: '5' }, headers: { 'x.y': 'z', host: 'h' } });
  const req = request();
  let calls = 0;
  mongoGuard()(req, {}, () => calls++);
  assert.equal(calls, 1);
  assert.deepEqual(req, { params: { id: '5' }, headers: { host: 'h' } });

  // Express 5 makes the query with a getter on the prototype.
  const express5 = Object.create({
    get query() {
      return { $a: 1 };
    },
  });
  mongoGuard({ dryRun: true })(express5, {}, () => {});
  assert.deepEqual(Object.keys(express5), []);
  mongoGuard()(express5, {}, () => {});
  assert.deepEqual(express5.query, {});
});

test('every part is clean before onSanitize runs, even when it throws', () => {
  const req = { body: { $a: 1 }, params: {}, headers: {}, query: { $b: 1 } };
  const seen = [];
  const onSanitize = ({ key }) => {
    seen.push([key, structuredClone(req.query)]);
    throw new Error('logger failed');
  };
  assert.throws(() => mongoGuard({ onSanitize })(req, {}, assert.fail), /logger failed/);
  assert.deepEqual(req, { body: {}, params: {}, headers: {}, query: {} });
  assert.deepEqual(seen, [['body', {}]]);
});

test('an async onSanitize that fails gives a warning and does not stop the process', async () => {
  const warned = new Promise((resolve) => {
    const listen = (warning) => {
      if (warning.code !== 'EXPRESS_MONGO_GUARD_CALLBACK') return;
      process.off('warning', listen);
      resolve(warning);
    };
    process.on('warning', listen);
  });
  let calls = 0;
  const onSanitize = async () => {
    throw new Error('log service is down');
  };
  mongoGuard({ onSanitize })({ body: { $a: 1 } }, {}, () => calls++);
  assert.equal(calls, 1);
  const warning = await warned;
  assert.equal(warning.code, 'EXPRESS_MONGO_GUARD_CALLBACK');
  assert.match(warning.message, /log service is down/);
});

test('README: what the guard cannot see', () => {
  const body = sanitize({ field: '$where', value: '1', filter: '{"$ne":1}' });
  assert.deepEqual({ [body.field]: body.value }, { $where: '1' });
  assert.deepEqual(sanitize(JSON.parse(body.filter)), {});
});

test('a body of 100 kB, the default limit of Express, is no problem in any shape', () => {
  for (const unit of ['0,', '{},', '{"a":{}},', '[],', '{"$a":1},']) {
    const body = JSON.parse(`[${unit.repeat(100_000 / unit.length)}0]`);
    const started = performance.now();
    sanitize(body);
    assert.ok(performance.now() - started < 500, unit);
  }
});

test('README: removing the only key leaves an empty object, renaming does not', () => {
  assert.deepEqual(sanitize({ $anything: 1 }), {});
  assert.deepEqual(sanitize({ $anything: 1 }, { replaceWith: '_' }), { _anything: 1 });
});
