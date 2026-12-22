import { adapt, parse, projectObject, selectPlugins } from './source.mjs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export function gitlabConfig({ read, write, emit }, root) {
  const require = createRequire(join(root, 'package.json'));
  const { IS_EE, IS_JH, RSPACK_PUBLIC_PATH } = require('./config/rspack.constants');
  const { autoEntriesCount } = require('./config/rspack/entries');
  const { define } = require('./config/rspack/define');
  const from = (file) => read('config/' + file);
  for (const name of [
    'rspack/define.js',
    'rspack/entries.js',
    'rspack.constants.js',
    'rspack/vue_loader_plugin.js',
    'vue3migration/compilers/vue3_template.js',
    'tailwind.config.js',
  ])
    from(name);
  const helper = (file, source = from(file)) => write('fixture/config/' + file, source);
  const main = parse('rspack.config.mjs', from('rspack.config.mjs'));
  const config = projectObject(main.defaultExport(), {
    entry: "require('./fixture/entries.json')",
    devServer: null,
    cache: 'false',
  });
  const list = main.variable('plugins').expression.expression;
  const plugins = selectPlugins(
    list,
    [
      'vue.VueLoaderPlugin',
      'rspack.ProvidePlugin',
      'rspack.ContextReplacementPlugin',
      'rspack.DefinePlugin',
      'MonacoWebpackPlugin',
      'rspack.IgnorePlugin',
      ...list.elements
        .filter((n) => n.getText().includes('replaceWithEmptyComponent('))
        .map((n) => n.getText()),
    ],
    [
      /^slimManifest\(\)/,
      /^rspack.CopyRspackPlugin$/,
      /^GraphqlKnownOperationsPlugin$/,
      /^IS_PRODUCTION && COMPRESSION/,
      /^DEV_SERVER_WRITES_TO_DISK &&/,
      /^RSDOCTOR &&/,
    ],
  );
  const css = parse('stylesheets.mjs', from('rspack/stylesheets.mjs'));
  const loadPaths = parse('compile_css.mjs', read('scripts/frontend/lib/compile_css.mjs'));
  const resolve = parse('resolve.js', from('rspack/resolve.js'));
  for (const file of [
    'rspack/settings.js',
    'rspack/vue.js',
    'rspack/worker_loader.js',
    'rspack/worker_url.js',
    'helpers/output.js',
    'helpers/patched_crypto.js',
    'helpers/entry_points.js',
    'rspack/cache_groups.js',
  ])
    helper(file);
  helper(
    'helpers/vendor_dll_hash.js',
    adapt(from('helpers/vendor_dll_hash.js'), [["'../..', file", "'../../..', file"]]),
  );
  helper(
    'rspack/loader_rules.js',
    adapt(from('rspack/loader_rules.js'), [
      [
        "path.join(ROOT_PATH, 'node_modules/@gitlab/ui/src')",
        "path.join(ROOT_PATH, '../node_modules/@gitlab/ui/src')",
      ],
      ["path.join(ROOT_PATH, 'node_modules')", "path.join(ROOT_PATH, '../node_modules')"],
    ]),
  );
  helper('rspack/entries.js', 'module.exports = ' + JSON.stringify({ autoEntriesCount }) + ';\n');
  helper(
    'rspack.constants.js',
    `const path = require('node:path');
    module.exports = {
      ...${JSON.stringify({ IS_EE, IS_JH, RSPACK_PUBLIC_PATH })},
      IS_PRODUCTION:true, ROOT_PATH:path.resolve(__dirname,'..'), RSPACK_OUTPUT_PATH:path.resolve(__dirname,'../../dist')
    };\n`,
  );
  write('fixture/.browserslistrc', read('.browserslistrc'));
  const styles = adapt(from('rspack/stylesheets.mjs'), [
    [
      /import \{\s*resolveCompilationTargetsForVite,[^;]+;/,
      `
      const BASE_PATH=${loadPaths.variable('BASE_PATH').getText()};
      const EE_BASE_PATH=${loadPaths.variable('EE_BASE_PATH').getText()};
      const JH_BASE_PATH=${loadPaths.variable('JH_BASE_PATH').getText()};
      ${loadPaths.function('resolveLoadPaths')}
    `,
    ],
    [
      "import { IS_EE, IS_JH, ROOT_PATH } from '../rspack.constants.js';",
      "import constants from '../rspack.constants.js'; const {IS_EE,IS_JH,ROOT_PATH}=constants;",
    ],
    [css.function('buildStylesheetEntries'), ''],
    ['export { buildStylesheetEntries,', 'export {'],
    [
      'path.resolve(ROOT_PATH, p)',
      "path.resolve(ROOT_PATH, p.startsWith('node_modules')?'..':'.',p)",
    ],
    [
      "path.join(ROOT_PATH, 'node_modules/@gitlab/svgs/dist')",
      "path.join(ROOT_PATH, '../node_modules/@gitlab/svgs/dist')",
    ],
    [
      "path.join(ROOT_PATH, 'node_modules/@gitlab/fonts')",
      "path.join(ROOT_PATH, '../node_modules/@gitlab/fonts')",
    ],
    [
      'tailwindcss(tailwindConfig)',
      `tailwindcss({...tailwindConfig,content:tailwindConfig.content.map(pattern=>pattern.replace('./{ee,jh,}/','./fixture/{ee,jh,}/').replace('./app/','./fixture/app/'))})`,
    ],
  ]);
  emit('fixture/config/rspack/stylesheets.mjs', styles);
  emit(
    'rspack.config.mjs',
    `
    import './fixture/config/helpers/patched_crypto.js';
    import path from 'node:path';
    import {createRequire} from 'node:module';
    import rspack from '@rspack/core';
    import gqlTag from 'graphql-tag';
    import {buildOutput} from './fixture/config/helpers/output.js';
    import {cacheGroups} from './fixture/config/rspack/cache_groups.js';
    import {buildLoaderRules, LIGHTNINGCSS_OPTIONS} from './fixture/config/rspack/loader_rules.js';
    import {buildStylesheetRules,urlResolve} from './fixture/config/rspack/stylesheets.mjs';
    import {DEVTOOL,HASHED_CHUNKS,MINIFY} from './fixture/config/rspack/settings.js';
    import vue from './fixture/config/rspack/vue.js';
    const require=createRequire(import.meta.url);
    const {ROOT_PATH,IS_PRODUCTION,IS_EE,IS_JH}=require('./fixture/config/rspack.constants');
    const IS_DEV_SERVER=false,DEV_SERVER_WRITES_TO_DISK=false;
    const aliases=Object.fromEntries(Object.entries(require('./fixture/aliases.json')).map(([key,value])=>[key,value.startsWith('./')?path.resolve(import.meta.dirname,value):value]));
    const resolve=${resolve.variable('resolve').getText()};
    const MonacoWebpackPlugin = ${main.variable('MonacoWebpackPlugin').getText()};
    gqlTag.disableFragmentWarnings();
    const define=${JSON.stringify(define)};
    const replaceWithEmptyComponent=${main.variable('replaceWithEmptyComponent').getText()};
    const plugins=${plugins}.filter(Boolean);
    const minimize=${main.variable('minimize').getText()};
    const output=${main.variable('output').getText()};
    export default ${config};
  `,
  );
}
