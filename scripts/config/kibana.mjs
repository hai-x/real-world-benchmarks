import { adapt, parse, projectObject, selectPlugins } from './source.mjs';

export function kibanaConfig({ read, emit, write }) {
  const from = (file) => read('packages/kbn-rspack-optimizer/src/' + file + '.ts');
  const configFile = 'config/create_single_compile_config';
  const main = parse(configFile + '.ts', from(configFile));
  const production = projectObject(main.variable('config'), {
    externals: null,
    cache: 'false',
    plugins: (array) =>
      selectPlugins(
        array,
        [
          'NodeLibsBrowserPlugin',
          'rspack.NormalModuleReplacementPlugin',
          'rspack.DefinePlugin',
          'ChunkPreloadManifestPlugin',
        ],
        [
          /^rspack.DllReferencePlugin$/,
          /^\.\.\.\((dist|hmr|watch|profile)\b/,
          /^createLogProgressPlugin\(/,
        ],
      ),
  });
  const shared = from('config/shared_config');
  const rules = adapt(shared, [
    ["'@kbn/transpiler-config'", "'./transpiler'"],
    ["'@kbn/core-ui-settings-common'", "'./theme'"],
    ["'../rspack_runtime'", "'@rspack/core'"],
    ["'../loaders/require_interop_loader.ts'", "'./require_interop_loader.js'"],
    ["'../loaders/theme_loader'", "'./theme_loader'"],
    ["'@kbn/peggy-loader'", "'./peggy_loader'"],
    [
      /buffer: \[[\s\S]*?punycode: \[[\s\S]*?\],/,
      `buffer: require('node-stdlib-browser').buffer, punycode: require('node-stdlib-browser').punycode,`,
    ],
    ["tsConfig: Path.resolve(repoRoot, 'tsconfig.base.json'),", ''],
    [
      "Path.resolve(repoRoot, 'node_modules')",
      "Path.resolve(__dirname,'..'), Path.resolve(__dirname, '../node_modules')",
    ],
  ]);
  emit('config/shared_config.js', rules);
  emit('config/split_chunks.js', from('config/split_chunks'));
  emit('config/theme.js', read('src/core/packages/ui-settings/common/src/theme.ts'));
  emit('config/constants.js', read('packages/kbn-transpiler-config/src/constants.ts'));
  emit('config/transpiler.js', read('packages/kbn-transpiler-config/src/shared_config.ts'));
  write(
    'config/styled_components_files.js',
    read('packages/kbn-babel-preset/styled_components_files.js'),
  );
  write('config/peggy.js', read('src/platform/packages/private/kbn-peggy/index.js'));
  write(
    'config/node_libs.js',
    read('src/platform/packages/private/kbn-node-libs-browser-webpack-plugin/index.js'),
  );
  emit(
    'config/peggy_loader.js',
    adapt(read('packages/kbn-peggy-loader/index.js'), [["'@kbn/peggy'", "'./peggy'"]]),
  );
  emit(
    'config/theme_loader.js',
    adapt(from('loaders/theme_loader'), [["'@kbn/core-ui-settings-common'", "'./theme'"]]),
  );
  emit('config/require_interop_loader.js', from('loaders/require_interop_loader'));
  emit('config/paths.js', from('paths'));
  emit(
    'config/preload.js',
    adapt(from('plugins/chunk_preload_manifest_plugin'), [
      ["'../rspack_runtime'", "'@rspack/core'"],
      ["'../paths'", "'./paths'"],
    ]),
  );
  const kea = parse('externals.ts', from('config/externals')).function('isKeaReactReduxImport');
  emit(
    'rspack.config.mjs',
    `
    import {rspack} from '@rspack/core';
    import Path from 'node:path';
    import {readFileSync} from 'node:fs';
    import {createRequire} from 'node:module';
    const require=createRequire(import.meta.url);
    const {getSharedResolveConfig,getSharedResolveFallback,getSharedModuleRules,getSharedModuleParserConfig,
      getSharedIgnoreWarnings,SHARED_PERFORMANCE_CONFIG,getMinimizer}=require('./config/shared_config');
    const {getSplitChunksCacheGroups}=require('./config/split_chunks');
    const {NodeLibsBrowserPlugin}=require('./config/node_libs');
    const {ChunkPreloadManifestPlugin}=require('./config/preload');
    const {DEFAULT_THEME_TAGS:themeTags}=require('./config/theme');
    const project=import.meta.dirname;
    const {aliases}=JSON.parse(readFileSync(Path.join(project,'fixture.json')));
    ${kea}
    export function configure(repoRoot) {
      const dist=true,watch=false,hmr=false;
      const bundlesDir=Path.join(project,'dist');
      const unifiedEntryPath=Path.join(project,'kibana-unified-entry.js');
      const config=${production};
      config.resolve.fallback['async_hooks$']=false;
      config.resolve.fallback['util/types$']=require.resolve(require('node-stdlib-browser').util);
      config.resolve.modules=['node_modules',Path.join(project,'node_modules')];
      for (const [key,file] of Object.entries(aliases)) config.resolve.alias[key]=Path.resolve(repoRoot,file);
      return config;
    }
    export default configure(Path.resolve(project,'fixture'));
  `,
  );
}
