# express-mongo-guard

Stops NoSQL injection in Express 4 and 5. It removes MongoDB operators such as `$ne` and `$gt` from
the request, and **never changes your values**: the password `pa$$word`, the email `a.b@example.com`
and line breaks stay exactly as they were sent.

No dependencies, no build step: the whole package is one short file that you can read.

## The attack

A normal login sends text:

```json
{ "email": "asma@example.com", "password": "1234" }
```

An attacker sends an object instead of the password:

```json
{ "email": "asma@example.com", "password": { "$ne": null } }
```

If the app passes `req.body.password` straight to `findOne`, MongoDB reads it as "the password is not
null", and the attacker is logged in without knowing it. With the guard, your code gets
`"password": {}` and the login fails.

## Install

```bash
npm install express-mongo-guard
```

## Use

```js
const express = require('express');
const mongoGuard = require('express-mongo-guard');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(mongoGuard()); // after the body parsers, before the routes
```

With `import`:

```js
import mongoGuard from 'express-mongo-guard';
```

The order matters: before the body parsers there is no body to check. When a JSON or
URL-encoded request arrives and its body is not parsed yet, the guard prints one warning
(`EXPRESS_MONGO_GUARD_TOO_EARLY`).

## What it does

| Sent by the client                     | Your code gets       |
| -------------------------------------- | -------------------- |
| `{ "password": { "$ne": null } }`      | `{ "password": {} }` |
| `{ "$where": "1", "name": "Asma" }`    | `{ "name": "Asma" }` |
| `{ "user.role": "admin" }`             | `{}`                 |
| `/find?age[$gt]=1` (see the note)      | `{ age: {} }`        |
| `{ "password": "pa$$word" }`           | the same             |
| `{ "price": "$5.00", "text": "a\nb" }` | the same             |

It checks the keys of `req.body`, `req.query`, `req.params` and `req.headers`, in objects and arrays at
every depth. A key is removed when it starts with `$` or contains a dot.

Note: `age[$gt]` becomes an object only with the `extended` query parser, the default in Express 4. The
default in Express 5 is `simple`: your code gets the harmless key `'age[$gt]'` with the text `'1'`.

## Options

| Option        | Default | Meaning                                                                              |
| ------------- | ------- | ------------------------------------------------------------------------------------ |
| `replaceWith` | none    | Rename the key instead of removing it: with `'_'`, `$ne` becomes `_ne`               |
| `allowDots`   | `false` | Allow keys with a dot, such as `address.city`                                        |
| `dryRun`      | `false` | Change nothing, only report. Good for a first try in production                      |
| `onSanitize`  | none    | Called with `{ req, key }` when something was found; `key` is `'body'`, `'query'`, … |

```js
app.use(
  mongoGuard({
    onSanitize: ({ req, key }) =>
      console.warn(`Operator removed from ${key}: ${req.method} ${req.path}`),
  }),
);
```

For data that does not come through Express, such as a WebSocket message:

```js
const { sanitize, has } = require('express-mongo-guard');

has({ age: { $gt: 1 } }); // true, changes nothing
sanitize({ age: { $gt: 1 }, city: 'Dhaka' }); // { age: {}, city: 'Dhaka' }, changes the object itself
```

## NestJS

NestJS adds its own body parser **after** your `app.use(...)`, so a guard added the usual way never
sees the body. Turn that parser off and add the parsers yourself:

```ts
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import mongoGuard, { sanitize } from 'express-mongo-guard';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
app.useBodyParser('json');
app.useBodyParser('urlencoded', { extended: true });
app.use(mongoGuard());
```

The option `rawBody: true` keeps working with this setup.

If you use file uploads (`FileInterceptor`), also add this. NestJS reads the form fields of an upload
after every middleware, so the guard cannot see them, but a pipe can. It cleans what you read with
`@Body()`, not `req.body`:

```ts
app.useGlobalPipes({
  transform: (value, { type }) => (type === 'body' ? sanitize(value) : value),
});
```

## File uploads

`multer` fills `req.body` inside the route, so add the guard again after it (NestJS: see above):

```js
app.post('/profile', upload.single('photo'), mongoGuard(), saveProfile);
```

## Switching from express-mongo-sanitize

`express-mongo-sanitize` 2.2.0 fails on Express 5, because it assigns `req.query`, which is read-only
there. The options here have the same names and the same defaults:

```diff
- const mongoSanitize = require('express-mongo-sanitize');
+ const mongoSanitize = require('express-mongo-guard');
```

These cases are different on purpose:

- With `replaceWith`, a renamed key never overwrites a key that is already there.
- A wrong option type, such as `dryRun: 'false'`, or an unknown option throws an error when the app
  starts.
- Binary data (`Buffer`) is not searched.
- On Express 5, `req.query` keeps its checked content when later middleware changes `req.url`, as it
  always did on Express 4.

## What it does not do

This is a second wall, not the only one.

- It does not check types. `{ "password": {} }` still reaches your code as an object. Check that a
  password is text, for example with `zod`, `joi` or `typeof`.
- It does not make `req.body` or `req.query` safe as a whole filter. When the only key is removed, `{}`
  is left, and `deleteMany({})` deletes everything. Pick the fields yourself:
  `deleteMany({ owner: String(req.body.owner) })`.
- It does not check bodies that are parsed later, such as in a route.
- It does not look inside text. If your code reads JSON from a text, such as
  `JSON.parse(req.query.filter)`, clean the result with `sanitize()`.
- It does not help when your code uses a value as a key, such as
  `{ [req.body.field]: req.body.value }`: the client can send `"field": "$where"`. Allow only the
  names that you expect.
- It does not limit the size of a request. Its time and memory grow with the body. With the default
  limit of Express (100 kB) that is usually a few milliseconds, but with a limit of many megabytes one request
  can block the app or use up its memory. Keep the `limit` of the body parsers small.
- It does not check cookies. If you use JSON cookies with `cookie-parser`, clean the ones you read:
  `sanitize(req.cookies.settings)`.
- It does not make `$where` or an aggregation safe when your own code builds it from user text.
- It does not stop XSS or SQL injection.

Your own queries are not affected: you can use `$gt` and every other operator in your code.

## Requirements

Node.js 18 or newer, and Express 4.16 or newer or Express 5, also inside NestJS 10 to 12. TypeScript types
are included.

## Security

Found a way around it? Please report it privately: see [SECURITY.md](SECURITY.md).

## License

MIT
