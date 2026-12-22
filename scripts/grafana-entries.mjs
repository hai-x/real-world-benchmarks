import assert from 'node:assert/strict';
import ts from 'typescript';
import { parse } from './config/source.mjs';

export function grafanaEntries(read) {
  const config = (name) => {
    const file = 'scripts/rspack/rspack.' + name + '.ts';
    return parse(file, read(file));
  };
  const common = config('common')
    .defaultExport()
    .body.statements.find(ts.isReturnStatement).expression;
  const swagger = config('swagger').variable('config');
  const boot = config('boot').defaultExport().body.expression;
  const field = (object, name) =>
    object.properties.find((p) => p.name?.getText() === name).initializer;
  const entries = (object) =>
    Object.fromEntries(
      field(object, 'entry').properties.map((p) => {
        assert(
          ts.isStringLiteral(p.initializer),
          'Review the upstream Grafana entry ' + p.name.getText(),
        );
        return [p.name.text, p.initializer.text];
      }),
    );
  const compilers = {
    [field(config('prod').variable('prodConfig'), 'name').text]: entries(common),
    [field(swagger, 'name').text]: entries(swagger),
    [field(boot, 'name').text]: entries(boot),
  };
  const file = 'public/app/features/plugins/built_in_plugins.ts';
  const registry = parse(file, read(file)).variable('builtInPlugins');
  const ids = registry.properties.map((p) => p.name.text);
  const imports = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      assert(ts.isStringLiteral(node.arguments[0]), 'Review the Grafana plugin import');
      imports.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(registry.getSourceFile());
  assert(ids.length && imports.length, 'Missing Grafana built-in plugins');
  return { compilers, builtInPlugins: { ids, imports } };
}
