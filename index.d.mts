import mongoGuard = require('./index.js');

export type Options = mongoGuard.Options;
export type SanitizeOptions = mongoGuard.SanitizeOptions;
export type RequestPart = mongoGuard.RequestPart;
export type Middleware = mongoGuard.Middleware;
export declare const sanitize: typeof mongoGuard.sanitize;
export declare const has: typeof mongoGuard.has;
export { mongoGuard };
export default mongoGuard;
