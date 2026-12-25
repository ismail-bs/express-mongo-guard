import express from 'express5';
import mongoGuard, { has, mongoGuard as named, sanitize, type Options } from 'express-mongo-guard';

const options: Options = { dryRun: true, onSanitize: ({ req, key }) => console.log(req.path, key) };
const app = express();
app.use(mongoGuard(options));
app.post('/', named(), (req, res) => {
  res.json({ clean: sanitize(req.body), found: has(req.query) });
});
// @ts-expect-error unknown option
mongoGuard({ replace: '_' });
