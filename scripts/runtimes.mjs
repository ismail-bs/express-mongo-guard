// Runtime and bundler test: installs the packed tarball into fresh projects and
// runs it through every tool users run it with. Each tool has its own way to mix
// ES modules and CommonJS: an import can work in Node.js and be `undefined` in Bun
// or Next.js. So each tool is run, not assumed.
//
//   node scripts/runtimes.mjs                       # packs this folder first
//   node scripts/runtimes.mjs --from-registry 1.0.0 # a published version
//   node scripts/runtimes.mjs --only bun,webpack    # some targets
//   node scripts/runtimes.mjs --express 4           # another Express version
//   node scripts/runtimes.mjs --all                 # also the early-warning targets
//
// Needs no database. Install scripts are disabled in the projects, so Bun and
// Deno run from their platform packages. Used by: ci.yml, canary.yml,
// release.yml, gates.sh.
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const option = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
// The real name of the folder: on Windows runners the temporary folder has a
// short name (RUNNER~1). Vite then sees one file under two names and bundles
// the package twice.
const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'guard-runtimes-'));

// Resolves with the output; rejects, with the start and end of it, on failure.
function run(cmd, args, cwd, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5 * 60 * 1000,
      // On Windows npm and npx are .cmd files, which only a shell can start.
      shell: process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx'),
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', DENO_NO_UPDATE_CHECK: '1', ...env },
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve(output);
      const lines = output.split('\n').map((line) => line.slice(0, 300));
      const shown = lines.length > 60 ? [...lines.slice(0, 20), '…', ...lines.slice(-40)] : lines;
      reject(new Error(`${cmd} ${args.join(' ')}\n${shown.join('\n')}`));
    });
  });
}

let spec;
if (option('--from-registry')) {
  spec = `express-mongo-guard@${option('--from-registry')}`;
} else {
  const packed = await run(
    'npm',
    ['pack', '--silent', '--ignore-scripts', '--pack-destination', work],
    root,
  );
  spec = join(work, packed.trim().split('\n').pop());
}

const express = option('--express') ?? '5';

// What every target runs: a real Express server, an attack, normal values, and
// every way to get the functions. A bundler that mixes up the default import
// would give an object instead of the middleware here.
const body = `
async function check() {
  const failed = [];
  if (guard !== mongoGuard) failed.push('default and named import differ');
  if (JSON.stringify(sanitize({ $a: 1, b: 'pa$$word' })) !== '{"b":"pa$$word"}') failed.push('sanitize');
  if (has({ a: { $b: 1 } }) !== true || has({ a: '$b' }) !== false) failed.push('has');
  const app = express();
  app.set('query parser', 'extended');
  app.use(express.json());
  app.use(guard());
  app.post('/', (req, res) => res.json({ body: req.body, query: req.query }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/?a[$gt]=1&c=2', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"password":{"$ne":null},"text":"$5 a.b"}',
    });
    const got = await response.text();
    if (got !== '{"body":{"password":{},"text":"$5 a.b"},"query":{"a":{},"c":"2"}}') failed.push(got);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
  if (failed.length) throw new Error('RUNTIME CHECK FAILED: ' + failed.join('; '));
  console.log('RUNTIME CHECK OK');
  return 'ok';
}
`;
const app = {
  'esm.mjs': `import express from 'express';\nimport guard, { has, mongoGuard, sanitize } from 'express-mongo-guard';\n${body}export { check };\n`,
  'cjs.cjs': `const express = require('express');\nconst guard = require('express-mongo-guard');\nconst { has, mongoGuard, sanitize } = guard;\n${body}module.exports = { check };\n`,
  'main.mjs': `import { check } from './esm.mjs';\nexport default await check();\n`,
  // For CommonJS output, which has no top-level await.
  'entry.mjs': `import { check } from './esm.mjs';\ncheck().catch((error) => { console.error(error); process.exit(1); });\n`,
  'cjs-main.cjs': `require('./cjs.cjs').check().catch((error) => { console.error(error); process.exit(1); });\n`,
};

const bundle = (config) =>
  `module.exports = { mode: 'production', target: 'node', entry: './entry.mjs', output: { path: __dirname + '/out', filename: 'out.cjs' }${config} };\n`;

const nextApp = {
  'app/layout.tsx':
    'export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n',
  'app/page.tsx':
    "// @ts-ignore plain JavaScript\nimport ok from '../main.mjs';\nexport default function Page() { return <p>{ok}</p>; }\n",
  'app/api/check/route.ts':
    "// @ts-ignore plain JavaScript\nimport ok from '../../../main.mjs';\nexport async function GET() { return new Response(ok); }\n",
};
const nextDeps = (major, react) => [
  `next@${major}`,
  `react@${react}`,
  `react-dom@${react}`,
  'typescript@5',
  `@types/react@${react}`,
  '@types/node@22',
];

// The binary of a tool that ships one package per platform.
function platformBinary(dir, scope, prefix, file) {
  const base = join(dir, 'node_modules', scope);
  for (const name of existsSync(base) ? readdirSync(base) : []) {
    const path = join(base, name, file);
    if (name.startsWith(prefix) && existsSync(path)) return path;
  }
  throw new Error(`no ${scope}/${prefix}* binary was installed for this platform`);
}
const bun = (dir) => platformBinary(dir, '@oven', 'bun-', 'bin/bun');
const deno = (dir) => platformBinary(dir, '@deno', '', 'deno');
const expectOk = (output) => {
  if (!output.includes('RUNTIME CHECK OK')) throw new Error(`the check did not run\n${output}`);
};

const targets = {
  node: { run: async (dir) => expectOk(await run('node', ['main.mjs'], dir)) },
  'node-require': { run: async (dir) => expectOk(await run('node', ['cjs-main.cjs'], dir)) },
  // The setup of the README, compiled by the TypeScript compiler.
  ...Object.fromEntries(
    [10, 11, 12].map((major) => [
      `nest${major}`,
      {
        deps: [
          ...['common', 'core', 'platform-express'].map((name) => `@nestjs/${name}@${major}`),
          ...[
            'reflect-metadata@0.2',
            'rxjs@7',
            'typescript@5',
            '@types/node@22',
            '@types/express@5',
          ],
        ],
        noExpress: true,
        files: {
          'nest.ts': `import 'reflect-metadata';
import { Body, Controller, Module, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import mongoGuard, { sanitize } from 'express-mongo-guard';

@Controller()
class AppController {
  @Post()
  echo(@Req() req: any) {
    return { body: req.body, raw: req.rawBody?.toString() };
  }
  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  upload(@Body() body: any, @Body('password') password: any, @UploadedFile() file: any) {
    return { body, password, file: file.buffer.toString() };
  }
}
@Module({ controllers: [AppController] })
class AppModule {}

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    rawBody: true,
    logger: ['error'],
  });
  app.useBodyParser('json');
  app.useBodyParser('urlencoded', { extended: true });
  app.use(mongoGuard());
  app.useGlobalPipes({
    transform: (value, { type }) => (type === 'body' ? sanitize(value) : value),
  });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const send = async (path: string, body: any, type?: string) => {
    const headers: Record<string, string> = type ? { 'content-type': type } : {};
    return (await fetch(url + path, { method: 'POST', headers, body })).text();
  };
  const upload = new FormData();
  upload.set('password[$ne]', 'x');
  upload.set('text', '$5');
  upload.set('file', new Blob(['$ne']), 'a.txt');
  const sent = '{"password":{"$ne":null},"text":"$5"}';
  const got = [
    JSON.parse(await send('/', sent, 'application/json')),
    JSON.parse(await send('/', 'password[$ne]=&text=$5', 'application/x-www-form-urlencoded')).body,
    JSON.parse(await send('/upload', upload)),
  ];
  await app.close();
  const clean = { password: {}, text: '$5' };
  const expected = [{ body: clean, raw: sent }, clean, { body: clean, password: {}, file: '$ne' }];
  if (JSON.stringify(got) !== JSON.stringify(expected)) throw new Error(JSON.stringify(got));
  console.log('RUNTIME CHECK OK');
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
`,
          'tsconfig.json': JSON.stringify({
            compilerOptions: {
              module: 'nodenext',
              target: 'es2022',
              strict: true,
              skipLibCheck: true,
              experimentalDecorators: true,
              emitDecoratorMetadata: true,
              outDir: 'out',
            },
            files: ['nest.ts'],
          }),
        },
        run: async (dir) => {
          await run('npx', ['tsc'], dir);
          expectOk(await run('node', ['out/nest.js'], dir));
        },
      },
    ]),
  ),
  tsx: {
    deps: ['tsx@4'],
    run: async (dir) => expectOk(await run('npx', ['tsx', 'main.mjs'], dir)),
  },
  bun: { deps: ['bun@1'], run: async (dir) => expectOk(await run(bun(dir), ['main.mjs'], dir)) },
  'bun-build': {
    deps: ['bun@1'],
    run: async (dir) => {
      const args = ['build', 'entry.mjs', '--target=node', '--minify'];
      await run(bun(dir), [...args, '--outfile=out/out.mjs'], dir);
      expectOk(await run('node', ['out/out.mjs'], dir));
    },
  },
  deno: {
    // Another version for the day on which a new one is broken on npm.
    deps: [`deno@${process.env.DENO_VERSION ?? 2}`],
    run: async (dir) =>
      expectOk(await run(deno(dir), ['run', '-A', '--node-modules-dir=manual', 'main.mjs'], dir)),
  },
  webpack: {
    deps: ['webpack@5', 'webpack-cli@6'],
    files: { 'webpack.config.cjs': bundle(', optimization: { minimize: false }') },
    run: async (dir) => {
      await run('npx', ['webpack'], dir);
      expectOk(await run('node', ['out/out.cjs'], dir));
    },
  },
  // Early warning only: webpack 5.114 replaced Terser with a minifier of its
  // own that gives two variables one name in some code. 5.113 works.
  'webpack-minified': {
    early: true,
    deps: ['webpack@5', 'webpack-cli@6'],
    files: { 'webpack.config.cjs': bundle('') },
    run: async (dir) => {
      await run('npx', ['webpack'], dir);
      expectOk(await run('node', ['out/out.cjs'], dir));
    },
  },
  rspack: {
    deps: ['@rspack/core@2', '@rspack/cli@2'],
    files: { 'rspack.config.cjs': bundle('') },
    run: async (dir) => {
      await run('npx', ['rspack', 'build'], dir);
      expectOk(await run('node', ['out/out.cjs'], dir));
    },
  },
  rollup: {
    deps: [
      'rollup@4',
      '@rollup/plugin-node-resolve@16',
      '@rollup/plugin-commonjs@28',
      '@rollup/plugin-json@6',
    ],
    files: {
      'rollup.config.mjs': `import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import json from '@rollup/plugin-json';
export default { input: 'main.mjs', output: { file: 'out/out.mjs', format: 'es' }, plugins: [resolve(), commonjs(), json()] };
`,
    },
    run: async (dir) => {
      await run('npx', ['rollup', '-c'], dir);
      expectOk(await run('node', ['out/out.mjs'], dir));
    },
  },
  'vite-ssr': {
    deps: ['vite@7'],
    files: {
      'vite.config.mjs':
        "export default { build: { ssr: 'main.mjs', outDir: 'out' }, ssr: { noExternal: true } };\n",
    },
    run: async (dir) => {
      await run('npx', ['vite', 'build'], dir);
      expectOk(await run('node', ['out/main.mjs'], dir));
    },
  },
  esbuild: {
    deps: ['esbuild@0'],
    run: async (dir) => {
      const args = ['entry.mjs', '--bundle', '--platform=node', '--minify', '--tree-shaking=true'];
      await run('npx', ['esbuild', ...args, '--format=cjs', '--outfile=out/out.cjs'], dir);
      expectOk(await run('node', ['out/out.cjs'], dir));
      // Express cannot be bundled as an ES module (it uses require), so it stays outside.
      const esm = ['--format=esm', '--external:express', '--outfile=out/out.mjs'];
      await run('npx', ['esbuild', ...args, ...esm], dir);
      expectOk(await run('node', ['out/out.mjs'], dir));
    },
  },
  jest: {
    deps: ['jest@30'],
    files: {
      'esm.test.mjs':
        "import { check } from './esm.mjs';\ntest('loads', async () => expect(await check()).toBe('ok'));\n",
      'cjs.test.cjs':
        "test('loads', async () => expect(await require('./cjs.cjs').check()).toBe('ok'));\n",
    },
    run: async (dir) =>
      await run('npx', ['jest', '--testMatch', '**/*.test.?js'], dir, {
        NODE_OPTIONS: '--experimental-vm-modules',
      }),
  },
  vitest: {
    deps: ['vitest@4'],
    files: {
      'app.test.mjs':
        "import { expect, test } from 'vitest';\nimport ok from './main.mjs';\ntest('loads', () => expect(ok).toBe('ok'));\n",
      'inline.config.mjs':
        "export default { test: { server: { deps: { inline: ['express-mongo-guard'] } } } };\n",
    },
    run: async (dir) => {
      await run('npx', ['vitest', 'run'], dir);
      await run('npx', ['vitest', 'run', '-c', 'inline.config.mjs'], dir);
    },
  },
  // Next.js 14 has Turbopack only in `next dev`; its build uses webpack.
  next14: {
    deps: nextDeps(14, 18),
    files: nextApp,
    run: async (dir) => run('npx', ['next', 'build'], dir),
  },
  next15: {
    deps: nextDeps(15, 19),
    files: nextApp,
    run: async (dir) => {
      await run('npx', ['next', 'build', '--turbopack'], dir);
      await run('npx', ['next', 'build'], dir);
    },
  },
  next16: {
    deps: nextDeps(16, 19),
    files: nextApp,
    run: async (dir) => {
      await run('npx', ['next', 'build'], dir);
      await run('npx', ['next', 'build', '--webpack'], dir);
    },
  },
};

const all = process.argv.includes('--all');
const names =
  option('--only')?.split(',') ??
  Object.keys(targets).filter((name) => all || !targets[name].early);
for (const name of names) {
  if (!targets[name]) {
    throw new Error(`Unknown target "${name}": ${Object.keys(targets).join(', ')}`);
  }
}

async function test(name) {
  const target = targets[name];
  const dir = join(work, name);
  const files = { 'package.json': '{ "private": true }\n', ...app, ...target.files };
  for (const [file, code] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), code);
  }
  // --legacy-peer-deps: npm's resolver crashes on Vitest's optional peers
  // ("Cannot read properties of null (reading 'edgesOut')").
  const install = ['install', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund'];
  const peers = target.noExpress ? [] : [`express@${express}`];
  await run('npm', [...install, ...peers, spec, ...(target.deps ?? [])], dir);
  await target.run(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

// A few at a time: each target is an install and a build of its own.
const failures = [];
const queue = [...names];
async function worker() {
  for (let name = queue.shift(); name; name = queue.shift()) {
    const started = Date.now();
    try {
      await test(name);
      console.log(`✔ ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
    } catch (error) {
      failures.push(name);
      console.error(`✘ ${name}\n${error.message}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(3, availableParallelism()) }, worker));
rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(
  failures.length
    ? `failed: ${failures.join(', ')}`
    : `all ${names.length} runtimes and bundlers load the package (Express ${express}, node ${process.version})`,
);
process.exit(failures.length ? 1 : 0);
