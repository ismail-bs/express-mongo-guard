import mongoGuard from 'express-mongo-guard';

const options: mongoGuard.Options = { onSanitize: async () => {} };
export const middleware = mongoGuard(options);
export const found: boolean = mongoGuard.has(mongoGuard.sanitize({ a: 1 }));
