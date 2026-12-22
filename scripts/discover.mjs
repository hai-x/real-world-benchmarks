import { resolve } from 'node:path';
import { rspack } from '@rspack/core';

export async function discover(root, targets, aliases, kibana) {
  const requests = new Set();
  const packageName = (key) =>
    key
      .split('/')
      .slice(0, key.startsWith('@') ? 2 : 1)
      .join('/');
  const workspaces = new Set(
    Object.keys(aliases).map((key) => packageName(key.replace(/\$$/, ''))),
  );
  const compiler = rspack({
    context: root,
    mode: 'production',
    devtool: false,
    entry: targets.filter((file) => !file.endsWith('.css')).map((file) => resolve(root, file)),
    resolve: {
      alias: Object.fromEntries(
        Object.entries(aliases).map(([key, file]) => [key, resolve(root, file)]),
      ),
      modules: [],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json', '.mjs', '.svg'],
    },
    module: {
      parser: { javascript: { exportsPresence: false } },
      rules: [
        {
          test: /\.[jt]sx?$/,
          loader: 'builtin:swc-loader',
          options: {
            swcrc: false,
            jsc: {
              parser: { syntax: 'typescript', tsx: true, decorators: true },
              transform: {
                react: { runtime: 'automatic', importSource: kibana ? '@emotion/react' : 'react' },
              },
            },
          },
        },
      ],
    },
    optimization: { minimize: false, concatenateModules: false },
  });
  compiler.hooks.shouldEmit.tap('Discover', () => false);
  compiler.hooks.normalModuleFactory.tap('Discover', (factory) => {
    factory.hooks.beforeResolve.tap('Discover', ({ request }) => {
      if (!request) return;
      const name = packageName(request);
      if (!/^[./]/.test(request) && !workspaces.has(name)) {
        requests.add(name);
        return false;
      }
      if (/\.(css|scss|peggy|txt|hjson|webp|gif|png|svg|md|html|jpe?g)(\?|$)/.test(request))
        return false;
    });
  });
  const stats = await new Promise((ok, fail) =>
    compiler.run((error, result) => (error ? fail(error) : ok(result))),
  );
  await new Promise((ok, fail) => compiler.close((error) => (error ? fail(error) : ok())));
  if (stats.hasErrors())
    throw new Error(stats.toString({ all: false, errors: true, errorsSpace: 40 }));
  return { requests, workspaces };
}
