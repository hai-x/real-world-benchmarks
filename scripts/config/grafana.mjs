import { adapt, parse, projectObject, selectPlugins } from './source.mjs';

export function grafanaConfig({ read, write, emit }) {
  const from = (file) => read('scripts/rspack/' + file);
  const prod = from('rspack.prod.ts');
  const base = from('rspack.common.ts');
  const common = parse('rspack.common.ts', base).defaultExport();
  const settings = common.body.statements.find((s) => s.expression?.properties)?.expression;
  if (!settings) throw new Error('Review the Grafana common configuration factory');
  const baseConfig = projectObject(settings, {
    plugins: (array) =>
      selectPlugins(
        array,
        ['rspack.ProvidePlugin', 'rspack.CssExtractRspackPlugin', 'rspack.EnvironmentPlugin'],
        [/^E2ESelectorsPlugin$/, /^rspack.CopyRspackPlugin$/, /^\.\.\.\(hmr/],
      ),
  });
  const source = base.slice(0, settings.getStart()) + baseConfig + base.slice(settings.end);
  emit(
    'scripts/rspack/rspack.common.mjs',
    adapt(source, [
      [/import \{ ReactRefreshRspackPlugin \} .*;/, ''],
      [/import E2ESelectorsPlugin .*;/, ''],
      ["'../cli/env-util.ts'", "'../cli/env-util.mjs'"],
      ["path.resolve('node_modules')", "path.resolve(grafanaRoot,'node_modules')"],
    ]),
  );
  emit('scripts/cli/env-util.mjs', read('scripts/cli/env-util.ts'));
  const section = read('conf/defaults.ini').match(/^\[frontend_dev\][\s\S]*?(?=^\[|(?![\s\S]))/m);
  if (!section) throw new Error('Missing Grafana frontend defaults');
  write('conf/defaults.ini', section[0].replace(/^#.*$/gm, '').trim() + '\n');
  write('fixture/.browserslistrc', read('.browserslistrc'));
  write(
    'scripts/rspack/loaders/textPanelRuntime.cjs',
    adapt(from('loaders/textPanelRuntime.cjs'), [
      [
        'absWorkingDir: this.rootContext,',
        "absWorkingDir: this.rootContext,\n    nodePaths: [path.resolve(__dirname,'../../../node_modules')],",
      ],
    ]),
  );
  emit(
    'scripts/rspack/plugins/FeatureFlaggedSriPlugin.mjs',
    from('plugins/FeatureFlaggedSriPlugin.ts'),
  );
  emit('scripts/rspack/plugins/assetsManifest.mjs', from('plugins/assetsManifest.ts'));
  const links = (source) => adapt(source, [[/\.ts';/g, ".mjs';"]]);
  emit('scripts/rspack/rspack.prod.mjs', links(prod));
  emit('scripts/rspack/rspack.boot.mjs', links(from('rspack.boot.ts')));
  emit(
    'scripts/rspack/rspack.swagger.mjs',
    links(
      adapt(from('rspack.swagger.ts'), [
        ["import WebpackBar from 'webpackbar';", ''],
        [/  if \(env\.develop\) \{[\s\S]+?\n  \}/, ''],
      ]),
    ),
  );
  emit(
    'rspack.config.mjs',
    `
    import production from './scripts/rspack/rspack.prod.mjs';
    import {relative,resolve} from 'node:path';
    import {readFileSync} from 'node:fs';
    const project=import.meta.dirname;
    const {aliases}=JSON.parse(readFileSync(resolve(project,'fixture.json')));
    export function configure(root) {
      const configs=production();
      for(const config of configs) {
        config.context=root;
        config.cache=false;
        const output=relative(resolve(project,'public'),config.output.path);
        if(!output || output.startsWith('..')) throw new Error('Unexpected Grafana build path');
        config.output.path=resolve(project,'dist',output);
        config.resolve.modules=config.resolve.modules.map(dir=>dir===resolve('public')?resolve(root,'public'):dir);
        if(!config.resolve.modules.includes(resolve(project,'node_modules'))) config.resolve.modules.push(resolve(project,'node_modules'));
        config.resolveLoader={modules:[resolve(project,'node_modules')]};
        config.resolve.alias ??= {};
        for(const [key,file] of Object.entries(aliases)) config.resolve.alias[key]=resolve(root,file);
      }
      return configs;
    }
    export default configure(resolve(project,'fixture'));
  `,
  );
}
