// Packs a site, as it is served (its public/ folder), for a browser older than it is written for: the
// Anbernic RG353V handheld's WebView, Chrome 83 of 2020, which can't even read three.js 0.186 or the
// sites' own modules. There is no bundler: every file stays a file, so what the app runs is the
// site's own code.
//   JavaScript  what Chrome 83 can't read (??=, private methods, static blocks) as ES2020, by
//               TypeScript's transpiler; bare imports ('three', 'common/nav.js') as paths, since it
//               has no import maps; and the WebXR emulator's block left out, the one top-level await
//   CSS         inset, dvh, :focus-visible, :is() and a flex box's gap in what it does know; also a
//               module's own (a template named …_CSS, as common's TEXT_VIEW_CSS)
//   HTML        the import map out, and compat.js in, before anything else: functions it lacks
//   workers     compat.js in first too (--worker), as the page's is not theirs
// What it can't put right it refuses (an await at a module's top level, an import with no file) or
// says (a function Chrome 83 lacks that compat.js doesn't stand in for, a rule it will pass over).
// AriaMoKr/instruments' android/pack.mjs, with what a site made by tools/build-pages.mjs needs: its
// version tags (?v=…) kept in the imports, module workers, and the selectors above.
//   node pack.mjs <public folder> <out folder> [--leave <path in it>]… [--worker <path in it>]… [--head <html>] [--body <html>]
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

/** Functions newer than Chrome 83 that the packer looks for, and whether compat.js stands in for them. */
export const NEWER = Object.freeze({
  at: true, replaceAll: true, replaceChildren: true, hasOwn: true, findLast: true, findLastIndex: true, randomUUID: true, structuredClone: true, any: true, roundRect: true,
  toSorted: true, toReversed: true, toSpliced: true, checkVisibility: true, groupBy: false, withResolvers: false, fromAsync: false, showPopover: false, startViewTransition: false, transferControlToOffscreen: true,
});

/**
 * Where an import leads, as the page's import map has it: a path from the file that has it, '' in
 * front of nothing else ('./x.js', '../vendor/three/build/three.module.js').
 * @param {string} spec what the import says
 * @param {string} file the file it is in, from the site's root ('js/main.js')
 * @param {Record<string, string>} imports the import map's, from the site's root
 */
export function resolveImport(spec, file, imports) {
  if (/^(\.\.?\/|\/|[a-z]+:)/.test(spec)) return spec;
  const key = spec in imports ? spec : Object.keys(imports).filter((k) => k.endsWith('/') && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (key === undefined) throw new Error(`${file}: '${spec}' is not in the import map`);
  const to = posix.normalize(imports[key] + spec.slice(key.length));
  const path = posix.relative(posix.dirname(file), to);
  return path.startsWith('.') ? path : `./${path}`;
}

/** Whether `node` awaits outside any function of its own. @param {ts.Node} node @returns {boolean} */
function awaits(node) {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && !!node.awaitModifier) || (ts.forEachChild(node, (n) => awaits(n) || undefined) ?? false);
}

/**
 * A module as Chrome 83 can read it.
 * @param {string} code
 * @param {string} file from the site's root
 * @param {Record<string, string>} imports the import map's
 * @returns {{ code: string, newer: string[] }} and the functions it calls that Chrome 83 lacks
 */
export function packScript(code, file, imports = {}) {
  /** @type {Set<string>} */
  const newer = new Set();
  /** @type {ts.TransformerFactory<ts.SourceFile>} */
  const rewrite = (context) => (source) => {
    const f = context.factory;
    const to = (/** @type {ts.Expression} */ s) => f.createStringLiteral(resolveImport(/** @type {ts.StringLiteral} */ (s).text, file, imports), true);
    /** @type {ts.Visitor} */
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) return f.updateImportDeclaration(node, node.modifiers, node.importClause, to(node.moduleSpecifier), node.attributes);
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) return f.updateExportDeclaration(node, node.modifiers, node.isTypeOnly, node.exportClause, to(node.moduleSpecifier), node.attributes);
      if (ts.isCallExpression(node)) {
        const e = node.expression;
        if (e.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(node.arguments[0])) return f.updateCallExpression(node, e, undefined, [to(node.arguments[0])]);
        const name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
        if (Object.hasOwn(NEWER, name)) newer.add(name);
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text.endsWith('_CSS') && node.initializer && ts.isNoSubstitutionTemplateLiteral(node.initializer)) {
        return f.updateVariableDeclaration(node, node.name, node.exclamationToken, node.type, f.createStringLiteral(packStyle(node.initializer.text)));
      }
      if (ts.isRegularExpressionLiteral(node) && /[dv][a-z]*$/.test(node.text.slice(node.text.lastIndexOf('/')))) throw new Error(`${file}: Chrome 83 can't read ${node.text}`);
      return ts.visitEachChild(node, visit, context);
    };
    const kept = source.statements.filter((s) => {
      if (!awaits(s)) return true;
      if (ts.isIfStatement(s) && s.expression.getText(source).includes("'emulate'")) return false; // the WebXR emulator, for development
      throw new Error(`${file}: an await at its top level, line ${source.getLineAndCharacterOfPosition(s.getStart(source)).line + 1}: Chrome 83 can't read it`);
    });
    return /** @type {ts.SourceFile} */ (ts.visitEachChild(kept.length === source.statements.length ? source : f.updateSourceFile(source, kept), visit, context));
  };
  const out = ts.transpileModule(code, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, useDefineForClassFields: true, removeComments: true, newLine: ts.NewLineKind.LineFeed },
    transformers: { before: [rewrite] },
  });
  const wrong = out.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error);
  if (wrong) throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(wrong.messageText, ' ')}`);
  return { code: out.outputText, newer: [...newer] };
}

/**
 * A stylesheet's rules: { head, body } where body is its declarations, or the rules in an at-rule.
 * For stylesheets without nesting, as the sites' are.
 * @typedef {{ head: string, body: string | Rule[] }} Rule
 */
/** @param {string} css @returns {Rule[]} */
function parse(css) {
  /** @type {Rule[]} */
  const rules = [];
  for (let i = 0; i < css.length;) {
    const open = css.indexOf('{', i), end = css.indexOf(';', i);
    if (open < 0) break;
    if (end >= 0 && end < open && css.slice(i, end).trim().startsWith('@')) {
      rules.push({ head: css.slice(i, end + 1).trim(), body: '' });
      i = end + 1;
      continue;
    }
    let depth = 1, j = open + 1;
    for (; j < css.length && depth; j++) depth += css[j] === '{' ? 1 : css[j] === '}' ? -1 : 0;
    const head = css.slice(i, open).trim(), inside = css.slice(open + 1, j - 1);
    rules.push({ head, body: /^@(media|supports)/.test(head) ? parse(inside) : inside.trim() });
    i = j;
  }
  return rules;
}

/** @param {Rule[]} rules @returns {string} */
const print = (rules) => rules.map(({ head, body }) => (typeof body !== 'string' ? `${head} {\n${print(body)}}\n` : head.endsWith(';') ? `${head}\n` : `${head} { ${body} }\n`)).join('');

/** A declaration's value in a rule's body, else ''. @param {string} body @param {string} name */
const value = (body, name) => new RegExp(`(?:^|;)\\s*${name}:\\s*([^;]+)`).exec(body)?.[1].trim() ?? '';

/** A list of selectors parted at its commas, not at those in brackets. @param {string} s */
function parts(s) {
  const out = [''];
  let depth = 0;
  for (const c of s) {
    if (c === ',' && !depth) out.push('');
    else out[out.length - 1] += c;
    depth += c === '(' ? 1 : c === ')' ? -1 : 0;
  }
  return out.map((p) => p.trim());
}

/**
 * A selector without the lists in :is(a, b) and :not(a, b), which Chrome 83 can't read, so that it
 * passes over their whole rule: one selector for each of an :is()'s, a :not() for each of a :not()'s.
 * @param {string} selector
 * @returns {string[]}
 */
export function unlist(selector) {
  const m = /:(is|not)\(/g;
  for (let at; (at = m.exec(selector));) {
    let end = m.lastIndex;
    for (let depth = 1; depth; end++) depth += selector[end] === '(' ? 1 : selector[end] === ')' ? -1 : 0;
    const before = selector.slice(0, at.index), list = parts(selector.slice(m.lastIndex, end - 1)), after = selector.slice(end);
    if (at[1] === 'is') {
      if (/[\w)\]-]$/.test(before) && list.some((s) => /^[\w*]/.test(s))) throw new Error(`${selector}: an element's name can't follow ${before}`);
      return list.flatMap((s) => unlist(before + s + after));
    }
    if (list.length > 1) return unlist(before + list.map((s) => `:not(${s})`).join('') + after);
  }
  return [selector];
}

/**
 * A stylesheet as Chrome 83 can read it: `inset` as its four sides, dvh as vh; :is() and :not()
 * without lists (unlist); :focus-visible as :focus while the page is worked by keys (compat.js keeps
 * html.by-keys); and a flex box's gap, which it has only for grids, as its children's margins (last,
 * so that they win over a child's own). A rule with :where() or :has() it passes over: the app's own
 * stylesheet says what it can of those (`missed` is told them).
 * @param {string} css
 * @param {(head: string) => void} [missed]
 */
export function packStyle(css, missed = () => {}) {
  const all = parse(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  /** Each flex box by the last part of its selector ('.actions'), for a rule that changes only its gap. @type {Map<string, string>} */
  const flexes = new Map();
  /** @param {Rule[]} rules @returns {Rule[]} */
  const pack = (rules) => {
    /** @type {Rule[]} */
    const out = [], gaps = [];
    for (const rule of rules) {
      const { body } = rule;
      let { head } = rule;
      if (typeof body !== 'string') {
        out.push({ head, body: pack(body) });
        continue;
      }
      if (head.startsWith('@')) {
        out.push({ head, body });
        continue;
      }
      if (/:(where|has)\(/.test(head)) {
        missed(head);
        continue;
      }
      head = parts(head).flatMap(unlist).join(', ');
      const old = parts(head).map((s) => (!s.includes(':focus-visible') ? s : `html.by-keys${/^html\b/.test(s) ? s.slice(4) : ` ${s}`}`.replace(/:focus-visible/g, ':focus'))).join(', ');
      out.push({
        head: old,
        body: body.replace(/(^|;\s*)inset:\s*([^;]+)/g, (_, before, v) => {
          const [t, r = t, b = t, l = r] = v.trim().split(/\s+(?![^(]*\))/);
          return `${before}top: ${t}; right: ${r}; bottom: ${b}; left: ${l}`;
        }).replace(/\b(\d+)[dsl]vh\b/g, '$1vh'),
      });
      const flex = /^(inline-)?flex$/.test(value(body, 'display')), gap = value(body, 'gap');
      for (const s of parts(head)) {
        const last = /** @type {string} */ (s.split(/[\s>+~]+/).pop());
        if (flex) flexes.set(last, body);
        const box = flex ? body : flexes.get(last);
        if (!gap || !box || (!flex && value(body, 'display'))) continue;
        const [down, across = down] = gap.split(/\s+(?![^(]*\))/);
        if (value(box, 'flex-direction').startsWith('column')) gaps.push({ head: `${s} > * + *`, body: `margin-top: ${down};` });
        else if (value(box, 'flex-wrap') !== 'wrap') gaps.push({ head: `${s} > * + *`, body: `margin-left: ${across};` });
        else if (value(box, 'justify-content') === 'flex-end') gaps.push({ head: `${s} > *`, body: `margin-top: ${down}; margin-left: ${across};` });
        else gaps.push({ head: `${s} > *`, body: `margin-right: ${across}; margin-bottom: ${down};` });
      }
    }
    return out.concat(gaps);
  };
  return print(pack(all));
}

/**
 * The page with no import map, compat.js before anything else, and the app's own.
 * @param {string} html
 * @param {{ head?: string, body?: string }} [add] html for the end of its head, and of its body
 */
export function packPage(html, { head = '', body = '' } = {}) {
  return html
    .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '')
    .replace(/<head>/, '<head>\n<script src="compat.js"></script>')
    .replace(/<\/head>/, `${head}\n</head>`)
    .replace(/<\/body>/, `${body}\n</body>`);
}

/** The import map of a page, else none. @param {string} html @returns {Record<string, string>} */
export const importMap = (html) => JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}').imports ?? {};

/** The files under a folder, from it, with /. @param {string} dir @param {string} [at] @returns {string[]} */
const files = (dir, at = '') => readdirSync(join(dir, at)).flatMap((n) => {
  const p = at ? `${at}/${n}` : n;
  return statSync(join(dir, p)).isDirectory() ? files(dir, p) : [p];
});

/** The files a packed module imports, by the paths written in it (without ?v=…). @param {string} code @param {string} file */
const importsOf = (code, file) => ts.preProcessFile(code, true, true).importedFiles.map((i) => i.fileName).filter((n) => n.startsWith('.')).map((n) => posix.normalize(posix.join(posix.dirname(file), n.replace(/\?.*$/, ''))));

/**
 * Packs the site in `from` into `to`, which is made anew.
 * @param {string} from
 * @param {string} to
 * @param {{ leave?: string[], workers?: string[], head?: string, body?: string }} [o] `leave`: files
 *   and folders of it left out; `workers`: its module workers' files
 * @returns {{ files: number, scripts: number, warnings: string[] }}
 */
export function pack(from, to, { leave = [], workers = [], head, body } = {}) {
  const page = readFileSync(join(from, 'index.html'), 'utf8'), imports = importMap(page);
  rmSync(to, { recursive: true, force: true });
  /** @type {string[]} */
  const warnings = [];
  const list = files(from).filter((f) => !leave.some((l) => f === l || f.startsWith(`${l}/`)));
  let scripts = 0;
  for (const w of workers) if (!list.includes(w)) throw new Error(`no such worker: ${w}`);
  for (const file of list) {
    const out = join(to, file);
    mkdirSync(dirname(out), { recursive: true });
    if (/\.m?js$/.test(file)) {
      const { code, newer } = packScript(readFileSync(join(from, file), 'utf8'), file, imports);
      for (const i of importsOf(code, file)) if (!list.includes(i)) throw new Error(`${file} imports ${i}, which isn't packed`);
      const lacks = newer.filter((n) => !NEWER[/** @type {keyof typeof NEWER} */ (n)]);
      if (lacks.length) warnings.push(`${file} calls ${lacks.join(', ')}, which Chrome 83 lacks and compat.js doesn't stand in for`);
      writeFileSync(out, workers.includes(file) ? `import '${posix.relative(posix.dirname(file), 'compat.js')}';\n${code}` : code);
      scripts++;
    } else if (file.endsWith('.css')) {
      writeFileSync(out, packStyle(readFileSync(join(from, file), 'utf8'), (rule) => warnings.push(`${file}: Chrome 83 passes over ${rule}`)));
    }
    else if (file === 'index.html') writeFileSync(out, packPage(page, { head, body }));
    else cpSync(join(from, file), out);
  }
  if (!existsSync(join(to, 'compat.js'))) cpSync(join(here, 'compat.js'), join(to, 'compat.js'));
  return { files: list.length + 1, scripts, warnings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2), [from, to] = args.splice(0, 2);
  if (!from || !to) throw new Error('node pack.mjs <public folder> <out folder> [--leave <path>]… [--worker <path>]… [--head <html>] [--body <html>]');
  /** @type {{ leave: string[], workers: string[], head?: string, body?: string }} */
  const o = { leave: [], workers: [] };
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--leave') o.leave.push(args[i + 1]);
    else if (args[i] === '--worker') o.workers.push(args[i + 1]);
    else if (args[i] === '--head') o.head = args[i + 1];
    else if (args[i] === '--body') o.body = args[i + 1];
    else throw new Error(`no such option: ${args[i]}`);
  }
  const { files: n, scripts, warnings } = pack(from, to, o);
  for (const w of warnings) console.warn(`warning: ${w}`);
  console.log(`${to}: ${n} files, ${scripts} of them scripts, for Chrome 83`);
}
