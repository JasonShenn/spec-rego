// L016-imports: Imports (DESIGN.md "Compile stages"): `import data.…` and `import input.…`, with and without
// `as`, the no-op imports (`rego.v1`, `rego.v2`, `future.keywords.*`), and their compile errors. The `imports`
// stage runs first: it checks every module's imports and rewrites each use of an imported name to the ref it
// names, so the modules stage after it only ever sees `data` and `input` refs. An imported name beats a rule of
// the same package (the rule is then unreachable by its bare name inside the module) and a builtin namespace;
// a name declared in the body itself (`:=`, `some`, a function argument, an `every`/`some … in` variable)
// shadows the import in that scope. The no-op imports bind nothing: the parser has already recorded what they
// enable in the module's `logic`.

import { rewriteChildren } from '../core/ast-walk.js';
import { CODES, compileErrors } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { compareStrings, isNumber } from '../core/value.js';

// The `future.keywords.*` imports OPA knows: the v1 keywords, and the opt-in `not`/`and`/`or`.
const FUTURE_KEYWORDS = ['and', 'contains', 'every', 'if', 'in', 'not', 'or'];
// The ones `rego.v1` already implies, so importing both is an error; `and`/`or`/`not` stand apart from it.
const V1_KEYWORDS = new Set(['contains', 'every', 'if', 'in']);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The dotted names of a ref's segments, or null where a segment is not a plain string.
function segmentNames(ref) {
  const names = [];
  for (const seg of ref.path) {
    if (seg.kind !== 'Scalar' || typeof seg.value !== 'string') return null;
    names.push(seg.value);
  }
  return names;
}

// A ref as OPA prints it in a message: `data.foo.bar`, `data.foo["bar-baz"]`, `input.x[1]`.
function refText(ref) {
  let text = ref.head.name;
  for (const seg of ref.path) {
    if (seg.kind === 'Scalar' && typeof seg.value === 'string' && IDENT.test(seg.value)) text += `.${seg.value}`;
    else if (seg.kind === 'Scalar') text += `[${isNumber(seg.value) ? seg.value.text : JSON.stringify(seg.value)}]`;
    else text += `[${seg.text ?? ''}]`;
  }
  return text;
}

// An import as OPA prints it: `import data.foo.bar`, `import data.foo.bar as baz`.
function importText(imp) {
  return `import ${refText(imp.path)}${imp.alias === null ? '' : ` as ${imp.alias}`}`;
}

function isGround(term) {
  if (term.kind === 'Scalar') return true;
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items.every(isGround);
  if (term.kind === 'ObjectTerm') return term.entries.every(([k, v]) => isGround(k) && isGround(v));
  return false;
}

// The no-op import `imp` is, as its dotted name (`rego.v1`, `future.keywords.in`), or null for a data/input
// import; an unknown future/rego path is an error in `errors` and answers its dotted name anyway, so a second
// one still shadows the first rather than piling up.
function noopName(imp, errors) {
  const head = imp.path.head.name;
  if (head !== 'future' && head !== 'rego') return null;
  const names = segmentNames(imp.path);
  const dotted = names === null ? refText(imp.path) : [head, ...names].join('.');
  const valid = head === 'rego'
    ? dotted === 'rego.v1' || dotted === 'rego.v2'
    : dotted === 'future.keywords' || FUTURE_KEYWORDS.some((w) => dotted === `future.keywords.${w}`);
  if (!valid) {
    const allowed = head === 'rego'
      ? '{rego.v1, rego.v2}'
      : `{future.keywords, ${FUTURE_KEYWORDS.map((w) => `future.keywords.${w}`).join(', ')}}`;
    errors.push({ code: CODES.compile, message: `unexpected import path, must be one of: ${allowed}, got: ${dotted}` });
  } else if (imp.alias !== null) {
    errors.push({ code: CODES.compile, message: `${importText(imp)} must not have an alias` });
  }
  return dotted;
}

// Whether the no-op imports `a` (seen first) and `b` cannot stand together: the same one twice, or `rego.v1`
// with a `future.keywords` import it already implies.
function noopConflict(a, b) {
  if (a === b) return true;
  const pair = [a, b];
  if (!pair.includes('rego.v1')) return false;
  const other = pair[0] === 'rego.v1' ? pair[1] : pair[0];
  return other === 'future.keywords' || V1_KEYWORDS.has(other.slice('future.keywords.'.length));
}

// The name a data/input import binds, or null (with the error recorded) where it binds none.
function boundName(imp, errors) {
  if (!imp.path.path.every(isGround)) {
    errors.push({ code: CODES.compile, message: 'import path must be ground' });
    return null;
  }
  if (imp.alias !== null) return imp.alias;
  const last = imp.path.path[imp.path.path.length - 1];
  if (last === undefined) return imp.path.head.name;
  if (last.kind === 'Scalar' && typeof last.value === 'string') return last.value;
  errors.push({ code: CODES.compile, message: 'import path must end in a string' });
  return null;
}

// One module's imports checked: the alias map to rewrite with, the no-op imports kept, errors appended.
function checkModule(mod, errors) {
  const aliases = new Map();
  const seen = new Map();
  const noops = [];
  for (const imp of mod.imports ?? []) {
    const noop = noopName(imp, errors);
    if (noop !== null) {
      const first = noops.find((entry) => noopConflict(entry.name, noop));
      if (first !== undefined) {
        errors.push({ code: CODES.compile, message: `import must not shadow ${importText(first.imp)}` });
      } else noops.push({ name: noop, imp });
      continue;
    }
    const name = boundName(imp, errors);
    if (name === null || name === '_') continue;
    const root = imp.path.head.name;
    const bareRoot = imp.path.path.length === 0 && name === root;
    if ((name === 'data' || name === 'input') && !bareRoot) {
      errors.push({
        code: CODES.compile,
        message: `imports must not shadow ${name} (use a different import alias)`,
      });
      continue;
    }
    const first = seen.get(name);
    if (first !== undefined) {
      errors.push({ code: CODES.compile, message: `import must not shadow ${importText(first)}` });
      continue;
    }
    seen.set(name, imp);
    if (!bareRoot) aliases.set(name, imp.path);
  }
  return { aliases, noops: noops.map((entry) => entry.imp) };
}

// The variable names a pattern declares.
function patternVars(term, out) {
  if (!term || typeof term !== 'object') return;
  if (term.kind === 'Var') out.add(term.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) patternVars(item, out);
  else if (term.kind === 'ObjectTerm') for (const [, v] of term.entries) patternVars(v, out);
}

const isAssign = (term) => term.kind === 'Call' && term.infix === ':=';

// The names a body declares at its own level: they shadow an import throughout the body.
function bodyLocals(body, out) {
  for (const lit of body) {
    if (lit.kind === 'Expr' && isAssign(lit.term)) patternVars(lit.term.args[0], out);
    else if (lit.kind === 'Some') for (const v of lit.vars) out.add(v.name);
    else if (lit.kind === 'SomeIn') {
      patternVars(lit.key, out);
      patternVars(lit.value, out);
    }
  }
  return out;
}

function cloneSeg(seg) {
  if (seg.kind === 'ArrayTerm' || seg.kind === 'SetTerm') return { ...seg, items: seg.items.map(cloneSeg) };
  if (seg.kind === 'ObjectTerm') return { ...seg, entries: seg.entries.map(([k, v]) => [cloneSeg(k), cloneSeg(v)]) };
  return { ...seg };
}

// A fresh copy of the imported ref, extended by `extra` segments, in place of a use written as `text`.
function importedRef(ref, extra, text) {
  return {
    kind: 'Ref',
    text,
    head: { kind: 'Var', name: ref.head.name, text: ref.head.name },
    path: [...ref.path.map(cloneSeg), ...extra],
  };
}

function rewriteTerm(term, ctx) {
  if (!term || typeof term !== 'object') return term;
  switch (term.kind) {
    case 'Scalar':
      return term;
    case 'Var': {
      const ref = ctx.locals.has(term.name) ? undefined : ctx.aliases.get(term.name);
      return ref === undefined ? term : importedRef(ref, [], term.text);
    }
    case 'Ref': {
      const path = term.path.map((seg) => rewriteTerm(seg, ctx));
      if (term.head.kind === 'Var' && !ctx.locals.has(term.head.name)) {
        const ref = ctx.aliases.get(term.head.name);
        if (ref !== undefined) return importedRef(ref, path, term.text);
      }
      return { ...term, head: rewriteTerm(term.head, ctx), path };
    }
    case 'Call': {
      if (isAssign(term)) {
        // The left side declares: its names are the locals, never the import.
        return { ...term, args: [term.args[0], rewriteTerm(term.args[1], ctx)] };
      }
      return { ...term, fn: rewriteTerm(term.fn, ctx), args: term.args.map((a) => rewriteTerm(a, ctx)) };
    }
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr': {
      const inner = { ...ctx, locals: bodyLocals(term.body, new Set(ctx.locals)) };
      const body = rewriteBody(term.body, inner);
      if (term.kind === 'ObjectCompr') {
        return { ...term, key: rewriteTerm(term.key, inner), value: rewriteTerm(term.value, inner), body };
      }
      return { ...term, term: rewriteTerm(term.term, inner), body };
    }
    default: {
      const copy = { ...term };
      rewriteChildren(copy, (child) => rewriteTerm(child, ctx));
      return copy;
    }
  }
}

function rewriteLiteral(lit, ctx) {
  const withMods = (lit.with ?? []).map((m) => ({
    target: rewriteTerm(m.target, ctx),
    value: rewriteTerm(m.value, ctx),
  }));
  switch (lit.kind) {
    case 'Expr':
      return { ...lit, term: rewriteTerm(lit.term, ctx), with: withMods };
    case 'Some':
      return { ...lit, with: withMods };
    case 'SomeIn':
      return { ...lit, domain: rewriteTerm(lit.domain, ctx), with: withMods };
    case 'Every': {
      const locals = new Set(ctx.locals);
      patternVars(lit.key, locals);
      patternVars(lit.value, locals);
      return {
        ...lit,
        domain: rewriteTerm(lit.domain, ctx),
        body: rewriteBody(lit.body, { ...ctx, locals }),
        with: withMods,
      };
    }
    case 'And':
    case 'Or':
      return { ...lit, left: rewriteBody(lit.left, ctx), right: rewriteBody(lit.right, ctx), with: withMods };
    default: {
      const copy = { ...lit, with: withMods };
      rewriteChildren(copy, (child) => rewriteTerm(child, ctx));
      return copy;
    }
  }
}

function rewriteBody(body, ctx) {
  const inner = { ...ctx, locals: bodyLocals(body, new Set(ctx.locals)) };
  return body.map((lit) => rewriteLiteral(lit, inner));
}

function rewriteRule(rule, ctx) {
  const locals = new Set();
  if (rule.args) for (const arg of rule.args) patternVars(arg, locals);
  bodyLocals(rule.body, locals);
  const inner = { ...ctx, locals };
  rule.ref = { ...rule.ref, path: rule.ref.path.map((seg) => rewriteTerm(seg, inner)) };
  if (rule.key) rule.key = rewriteTerm(rule.key, inner);
  if (rule.value) rule.value = rewriteTerm(rule.value, inner);
  rule.body = rewriteBody(rule.body, inner);
  if (rule.else) rewriteRule(rule.else, ctx);
}

/** resolveImports(program): the `imports` stage: every alias resolved to its ref, the import errors. */
export function resolveImports(program) {
  const ordered = program.modules
    .map((mod, idx) => ({ mod, name: `module-${idx}.rego` }))
    .sort((a, b) => compareStrings(a.name, b.name))
    .map((entry) => entry.mod);
  const errors = [];
  const checked = ordered.map((mod) => ({ mod, ...checkModule(mod, errors) }));
  if (errors.length > 0) throw compileErrors(errors);
  for (const { mod, aliases, noops } of checked) {
    if (aliases.size > 0) {
      const ctx = { aliases, locals: new Set() };
      for (const rule of mod.rules) rewriteRule(rule, ctx);
    }
    // The data/input imports are resolved into the rules; only the no-op imports stay on the module.
    mod.imports = noops;
  }
}

defineStage('imports', resolveImports);
