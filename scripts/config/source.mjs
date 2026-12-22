import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import ts from 'typescript';

export function upstream(root, out, revision) {
  const files = new Map();
  function read(path) {
    if (!files.has(path)) {
      files.set(
        path,
        execFileSync('git', ['show', revision + ':' + path], { cwd: root, encoding: 'utf8' }),
      );
    }
    return files.get(path);
  }
  function write(path, content) {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  function emit(path, source) {
    const { outputText, diagnostics } = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: path.endsWith('.mjs') ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
        esModuleInterop: true,
        removeComments: true,
      },
    });
    if (diagnostics.length)
      throw new Error(
        path +
          ': ' +
          diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'),
      );
    write(path, outputText);
  }
  return { read, write, emit, sources: () => [...files.keys()].sort() };
}

export function adapt(source, replacements) {
  for (const [pattern, replacement] of replacements) {
    const next = source.replace(pattern, () => replacement);
    if (next === source) throw new Error('Upstream configuration changed. Review ' + pattern);
    source = next;
  }
  return source;
}

export function parse(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function find(match, description) {
    const visit = (node) => (match(node) ? node : ts.forEachChild(node, visit));
    const found = visit(tree);
    if (!found) throw new Error('Review ' + file + ' for missing ' + description);
    return found;
  }
  return {
    variable: (name) =>
      find((n) => ts.isVariableDeclaration(n) && n.name.getText() === name, name).initializer,
    function: (name) =>
      find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name, name).getText(),
    defaultExport: () => find(ts.isExportAssignment, 'default export').expression,
  };
}

export function projectObject(node, changes) {
  const missing = new Set(Object.keys(changes));
  const properties = [];
  for (const property of node.properties) {
    const key = property.name?.getText();
    if (!Object.hasOwn(changes, key)) properties.push(property.getText());
    else {
      missing.delete(key);
      const change = changes[key];
      if (change !== null)
        properties.push(
          key + ': ' + (typeof change === 'function' ? change(property.initializer) : change),
        );
    }
  }
  if (missing.size) throw new Error('Missing configuration fields: ' + [...missing].join(', '));
  return '{\n' + properties.join(',\n') + '\n}';
}

export function selectPlugins(array, keep, omit) {
  const selected = [];
  const names = new Set(keep);
  for (const element of array.elements) {
    const text = element.getText();
    const value = ts.isAsExpression(element) ? element.expression : element;
    const name = ts.isNewExpression(value) ? value.expression.getText() : text;
    if (names.delete(name)) selected.push(text);
    else if (!omit.some((pattern) => pattern.test(name)))
      throw new Error('Review upstream plugin: ' + text.slice(0, 110));
  }
  if (names.size) throw new Error('Missing plugins: ' + [...names].join(', '));
  return '[' + selected.join(',\n') + ']';
}
