import mongoGuard = require('express-mongo-guard');

const options: mongoGuard.Options = { replaceWith: '_', onSanitize: ({ key }) => key === 'body' };
const middleware: mongoGuard.Middleware = mongoGuard(options);
const same: mongoGuard.Middleware = mongoGuard.default();
const value: { a: number } = mongoGuard.sanitize({ a: 1 }, { allowDots: true });
const sameFunctions: boolean = mongoGuard.default.has({});
const found: boolean = mongoGuard.has(value, true);
// @ts-expect-error replaceWith is text
mongoGuard({ replaceWith: 5 });
export = { middleware, same, sameFunctions, found };
