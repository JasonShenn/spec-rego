// `some input` and `some data` (leaf L022-some). In a module's rule a declared local may not shadow a root
// document: OPA's compile error is `variables must not shadow <name> (use a different variable name)`, the same
// words a whole `:=` target naming one gets (L012-assign), and OPA looks for it before it rewrites the locals,
// so the check is also asked when an earlier stage of this core refuses the program. In a query the declaration
// stands, as `input := 1` does there: from the `some` on, a bare mention of the name in its scope is the local
// variable, and a ref headed by it (`input.a`) is a ref into the local, never into the document. A declared root
// nothing in its scope binds is unsafe, as any declared variable nothing binds is.

import { rewriteChildren, walk } from '../../core/ast-walk.js';
import { catalogueEntry } from '../../core/catalogue.js';
import { afterStages, onStageError } from '../../core/compile.js';
import { CODES, compileErrors, regoError } from '../../core/errors.js';
import { intercept } from '../../core/eval.js';
import { ROOT_DOCUMENTS } from '../../core/syntax.js';
import { compareStrings } from '../../core/value.js';

const isRootName = (name) => ROOT_DOCUMENTS.includes(name);
const isNode = (v) => v !== null && typeof v === 'object' && typeof v.kind === 'string';

// Every `some` of a module that declares a root document, in OPA's order (file name, then place in the file).
function shadowedRoots(program) {
  const found = [];
  program.modules.forEach((module, index) => {
    const file = `module-${module.rules[0]?.module ?? index}.rego`;
    walk([module], (node) => {
      if (node.kind !== 'Some') return;
      for (const v of node.vars) {
        if (isRootName(v.name)) found.push({ file, line: v.line ?? node.line ?? 0, col: v.col ?? 0, name: v.name });
      }
    });
  });
  return found.sort((a, b) => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col);
}

function checkShadowed(program) {
  const found = shadowedRoots(program);
  if (found.length > 0) {
    throw compileErrors(found.map(({ name }) => ({
      code: CODES.compile,
      message: `variables must not shadow ${name} (use a different variable name)`,
    })));
  }
}

onStageError((_name, _error, program) => {
  checkShadowed(program);
});

// A ref headed by a declared root, marked `localRoot` by the rewrite below, reads the local: unbound, it is
// undefined rather than the document of that name; bound, the core's ref reading walks the local already.
intercept('node', 'Ref', (node, env, next) => (
  node.localRoot === true && env.lookup(node.head.name) === undefined ? [] : next()
));

// The variable names a pattern binds: a variable, an array's items, an object's values.
function patternVars(term, out) {
  if (!isNode(term)) return;
  if (term.kind === 'Var') out.push(term.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') term.items.forEach((item) => patternVars(item, out));
  else if (term.kind === 'ObjectTerm') term.entries.forEach(([, value]) => patternVars(value, out));
}

const callName = (term) => (term.target?.kind === 'builtin' ? term.target.name : null);

// The names a body's own literals bind, for the unsafe check: a `:=` target, both sides of an `=`, a call's
// output argument, a `some … in` pattern. A nested body's bindings are its own and bind nothing out here.
function producedIn(body) {
  const out = [];
  for (const lit of body) {
    if (lit.negated) continue;
    if (lit.kind === 'SomeIn') {
      patternVars(lit.key, out);
      patternVars(lit.value, out);
    } else if (lit.kind === 'Expr' && lit.term.kind === 'Call') {
      const term = lit.term;
      const name = callName(term);
      if (name === 'assign') patternVars(term.args[0], out);
      else if (name === 'eq') term.args.forEach((arg) => patternVars(arg, out));
      else if (name !== null && term.args.length === (catalogueEntry(name)?.arity ?? -1) + 1) {
        patternVars(term.args[term.args.length - 1], out);
      } else if (term.target?.kind === 'function' && term.args.length > 0) {
        patternVars(term.args[term.args.length - 1], out);
      }
    }
  }
  return new Set(out);
}

// The names `term` reads before anything binds them, pushed to `required`; a pattern's variables bind instead.
// Nested bodies are pushed to `nested` as [body, headTerms] and checked as scopes of their own.
function requiredIn(term, required, nested, pattern = false) {
  if (!isNode(term)) return;
  if (term.kind === 'Var') {
    if (!pattern) required.push(term.name);
  } else if (term.kind === 'Ref') {
    if (term.head.kind === 'Var') required.push(term.head.name);
    else requiredIn(term.head, required, nested);
    for (const seg of term.path) if (seg.kind !== 'Var') requiredIn(seg, required, nested);
  } else if (term.kind === 'Call') {
    requiredInCall(term, required, nested);
  } else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
    term.items.forEach((item) => requiredIn(item, required, nested, pattern));
  } else if (term.kind === 'ObjectTerm') {
    for (const [key, value] of term.entries) {
      requiredIn(key, required, nested);
      requiredIn(value, required, nested, pattern);
    }
  } else if (Array.isArray(term.body)) {
    nested.push([term.body, [term.term, term.key, term.value].filter(isNode)]);
  } else if (term.kind === 'Template') {
    term.parts.forEach((part) => requiredIn(part, required, nested));
  }
}

function requiredInCall(term, required, nested) {
  const name = callName(term);
  if (name === 'assign') {
    requiredIn(term.args[0], required, nested, true);
    requiredIn(term.args[1], required, nested);
  } else if (name === 'eq') {
    term.args.forEach((arg) => requiredIn(arg, required, nested, true));
  } else {
    const arity = name === null ? null : catalogueEntry(name)?.arity;
    term.args.forEach((arg, i) => {
      const output = (arity !== null && arity !== undefined && term.args.length === arity + 1 && i === arity)
        || (term.target?.kind === 'function' && i === term.args.length - 1);
      requiredIn(arg, required, nested, output);
    });
  }
}

// A declared root of this body (or an outer one) that the body reads and nothing in scope binds is unsafe.
function checkBody(body, declared, produced, headTerms = []) {
  const scopeDeclared = new Set(declared);
  for (const lit of body) if (lit.kind === 'Some') lit.vars.forEach((v) => scopeDeclared.add(v.name));
  const scopeProduced = new Set([...produced, ...producedIn(body)]);
  const required = [];
  const nested = [];
  headTerms.forEach((term) => requiredIn(term, required, nested));
  for (const lit of body) {
    for (const modifier of lit.with ?? []) requiredIn(modifier.value, required, nested);
    if (lit.kind === 'Expr') requiredIn(lit.term, required, nested);
    else if (lit.kind === 'SomeIn') requiredIn(lit.domain, required, nested);
    else if (lit.kind === 'Every') {
      requiredIn(lit.domain, required, nested);
      const inner = [];
      patternVars(lit.key, inner);
      patternVars(lit.value, inner);
      nested.push([lit.body, [], new Set(inner)]);
    } else if (lit.kind === 'And' || lit.kind === 'Or') {
      nested.push([lit.left, []], [lit.right, []]);
    }
  }
  for (const name of required) {
    if (isRootName(name) && scopeDeclared.has(name) && !scopeProduced.has(name)) {
      throw regoError(CODES.unsafeVar, `var ${name} is unsafe`);
    }
  }
  for (const [innerBody, innerHead, innerProduced] of nested) {
    checkBody(innerBody, scopeDeclared, new Set([...scopeProduced, ...(innerProduced ?? [])]), innerHead);
  }
}

// `node` with every bare mention of a declared root under it read as the variable, a ref headed by one marked
// `localRoot`. A `with` target and a call's name name a document or a function, never the local.
function rewriteNode(node, declared) {
  if (Array.isArray(node)) return node.map((item) => rewriteNode(item, declared));
  if (!isNode(node)) return node;
  if (node.kind === 'Ref' && node.head.kind === 'Var' && declared.has(node.head.name)) {
    if (node.path.length === 0) return { kind: 'Var', name: node.head.name, text: node.text };
    node.localRoot = true;
    node.path = node.path.map((seg) => rewriteNode(seg, declared));
    return node;
  }
  if (node.kind === 'Call') {
    node.args = node.args.map((arg) => rewriteNode(arg, declared));
    return node;
  }
  if (node.kind === 'And' || node.kind === 'Or') {
    rewriteBody(node.left, declared);
    rewriteBody(node.right, declared);
    return node;
  }
  if (Array.isArray(node.body)) {
    for (const field of ['domain', 'key', 'value', 'term']) {
      if (isNode(node[field])) node[field] = rewriteNode(node[field], declared);
    }
    const inner = new Set(declared);
    if (node.kind === 'Every') {
      const vars = [];
      patternVars(node.key, vars);
      patternVars(node.value, vars);
      vars.filter(isRootName).forEach((name) => inner.add(name));
    }
    rewriteBody(node.body, inner);
    return node;
  }
  if (Array.isArray(node.with) && node.with.length > 0) {
    const rest = { ...node, with: [] };
    rewriteChildren(rest, (child) => rewriteNode(child, declared));
    Object.assign(node, rest, { with: node.with });
    for (const modifier of node.with) modifier.value = rewriteNode(modifier.value, declared);
    return node;
  }
  rewriteChildren(node, (child) => rewriteNode(child, declared));
  return node;
}

// A query body: a `some` declaring a root makes the name the local from there on, in this body and nested ones.
function rewriteBody(body, declared) {
  const scope = new Set(declared);
  for (const lit of body) {
    if (lit.kind === 'Some') {
      for (const modifier of lit.with ?? []) modifier.value = rewriteNode(modifier.value, scope);
      lit.vars.forEach((v) => {
        if (isRootName(v.name)) scope.add(v.name);
      });
    } else {
      rewriteNode(lit, scope);
    }
  }
}

afterStages((program) => {
  checkShadowed(program);
  rewriteBody(program.query, new Set());
  checkBody(program.query, new Set(), new Set());
});
