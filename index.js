'use strict';

/**
 * express-mongo-guard: removes MongoDB operators from the keys of a request.
 *
 * MongoDB reads an object such as { $ne: null } as an instruction. A request that
 * sends { "password": { "$ne": null } } can therefore pass a login check that
 * expected text. In a filter the operators are always keys, so only keys are checked:
 * values such as "pa$$word" or "a.b@example.com" always stay as they were sent.
 */

const OPERATOR = /^\$/;
const OPERATOR_OR_DOT = /^\$|\./;
const FORBIDDEN_CHARACTERS = /^\$|\./g;
// Setting one of these on an object can change how the object itself behaves.
const UNSAFE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const PARTS = ['body', 'params', 'headers', 'query'];
const OPTIONS = ['replaceWith', 'allowDots', 'dryRun', 'onSanitize'];

let warnedAboutOrder = false;

function readOptions(options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('express-mongo-guard: options must be an object');
  }
  // A typing mistake such as `onsanitize` would otherwise never be noticed.
  for (const name of Object.keys(options)) {
    if (!OPTIONS.includes(name)) throw new TypeError(`express-mongo-guard: unknown option ${name}`);
  }
  const { replaceWith, onSanitize, allowDots, dryRun } = options;
  if (replaceWith !== undefined && replaceWith !== null && typeof replaceWith !== 'string') {
    throw new TypeError('express-mongo-guard: replaceWith must be a string');
  }
  if (onSanitize !== undefined && onSanitize !== null && typeof onSanitize !== 'function') {
    throw new TypeError('express-mongo-guard: onSanitize must be a function');
  }
  // The text 'false' from an environment variable would switch the protection off.
  for (const [name, value] of Object.entries({ allowDots, dryRun })) {
    if (value !== undefined && value !== null && typeof value !== 'boolean') {
      throw new TypeError(`express-mongo-guard: ${name} must be true or false`);
    }
  }
  const pattern = allowDots ? OPERATOR : OPERATOR_OR_DOT;
  // A replacement that is forbidden itself would put an operator back: remove instead.
  const usable = replaceWith && replaceWith !== '.' && !pattern.test(replaceWith);
  return { pattern, replaceWith: usable ? replaceWith : null, onSanitize, dryRun: Boolean(dryRun) };
}

function isSearchable(value) {
  // The indexes of a Buffer are keys too: checking them is slow and finds nothing.
  return typeof value === 'object' && value !== null && !ArrayBuffer.isView(value);
}

/**
 * Visits every key of every nested object and array. A list instead of recursion:
 * deep nesting sent by an attacker cannot overflow the stack. `seen` stops cycles.
 */
function visitKeys(root, onKey) {
  if (!isSearchable(root)) return;
  const seen = new Set([root]);
  const waiting = [root];
  while (waiting.length > 0) {
    const object = waiting.pop();
    for (const key of Object.keys(object)) {
      const next = onKey(object, key);
      if (isSearchable(next) && !seen.has(next)) {
        seen.add(next);
        waiting.push(next);
      }
    }
  }
}

/** Cleans `target` in place. Returns true when a forbidden key was found. */
function clean(target, { pattern, replaceWith, dryRun }) {
  let found = false;
  visitKeys(target, (object, key) => {
    const value = object[key];
    if (!pattern.test(key)) return value;
    found = true;
    if (dryRun) return value;
    // On a frozen object this throws (strict mode), so an operator never stays unnoticed.
    delete object[key];
    if (replaceWith === null) return undefined;
    const newKey = key.replace(FORBIDDEN_CHARACTERS, () => replaceWith);
    // "$role" renamed to "_role" must not replace a "_role" that is already there.
    if (UNSAFE_NAMES.has(newKey) || Object.prototype.hasOwnProperty.call(object, newKey)) {
      return undefined;
    }
    object[newKey] = value;
    return value;
  });
  return found;
}

/** Express 5 parses the query again on every read, so the clean object must be stored. */
function keepQuery(req, query) {
  const own = Object.getOwnPropertyDescriptor(req, 'query');
  if (own && 'value' in own) return;
  Object.defineProperty(req, 'query', {
    value: query,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Mounted before the body parser, the guard sees no body and protects nothing: say so. */
function warnWhenTooEarly(req) {
  // Nobody has read the request yet. Express 4 parsers set `body` to {} even when they skip a
  // request, so `body` alone does not tell.
  if (warnedAboutOrder || req.readableDidRead !== false) return;
  // A parser read it to the end and found nothing: an empty body sent in chunks.
  if (req.readableEnded) return;
  const headers = req.headers || {};
  const hasBody =
    headers['transfer-encoding'] !== undefined || Number(headers['content-length']) > 0;
  if (!hasBody || !/[/+]json|x-www-form-urlencoded/i.test(headers['content-type'] || '')) return;
  // Serverless platforms put the raw content (a Buffer or text) here before any parser runs: that
  // is not parsed yet either. Do not list its indexes: that would take seconds.
  if (isSearchable(req.body) && Object.keys(req.body).length > 0) return;
  warnedAboutOrder = true;
  warn(
    'EXPRESS_MONGO_GUARD_TOO_EARLY',
    'a JSON or form request arrived and its body was not parsed yet, so the body was not checked. ' +
      'If your app parses it later, add express-mongo-guard after that parser.',
  );
}

function warn(code, message) {
  process.emitWarning(message, { type: 'ExpressMongoGuardWarning', code });
}

function report(onSanitize, req, key) {
  const result = onSanitize({ req, key });
  // An unhandled rejection ends the process: a client could stop the app while a logger is down.
  if (result && typeof result.then === 'function') {
    result.then(undefined, (error) =>
      warn(
        'EXPRESS_MONGO_GUARD_CALLBACK',
        `onSanitize failed: ${(error && error.message) || error}`,
      ),
    );
  }
}

function mongoGuard(options) {
  const settings = readOptions(options);
  return function mongoGuardMiddleware(req, res, next) {
    warnWhenTooEarly(req);
    const found = [];
    for (const key of PARTS) {
      const part = req[key];
      if (!part) continue;
      if (clean(part, settings)) found.push(key);
      if (key === 'query' && !settings.dryRun) keepQuery(req, part);
    }
    // Only now: a callback that throws must not leave a part unchecked.
    if (settings.onSanitize) for (const key of found) report(settings.onSanitize, req, key);
    next();
  };
}

function sanitize(target, options) {
  clean(target, readOptions(options));
  return target;
}

function has(target, allowDots) {
  return clean(target, readOptions({ allowDots, dryRun: true }));
}

module.exports = mongoGuard;
module.exports.default = mongoGuard;
module.exports.mongoGuard = mongoGuard;
module.exports.sanitize = sanitize;
module.exports.has = has;
