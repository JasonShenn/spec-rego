// L018-ref-heads: General ref heads: `p.q[x].r := v`, `a.b contains x`, variables anywhere in a
// head (DESIGN.md "Rules and documents").
//
// A general ref rule defines a value (or, with `contains`, a set element) at a path whose
// segments are only known once its body has run. The rule set sits at the head's ground prefix,
// so its value is built by merging every contribution under that prefix into one tree: the
// paths this rule set's own rules generate, and the documents of the rule-tree children below
// it (a ground `p.a.r := 0` beside `p[q].r := i`). A contribution is a branch (an intermediate
// object other contributions may still add keys to), a leaf value (atomic: another contribution
// at the same path must give an equal value, and none may define inside it), or a set leaf
// (elements union). Anything else meeting at one path is OPA's eval_conflict_error,
// "object keys must be unique". A rule set no contribution reaches is the empty object, as a
// partial object rule set is. Rule kinds mixed on the one ground prefix (a partial object or
// set rule beside a general ref rule) merge by the same tree.
//
// The evaluation core asks a rule set for its value through the context's cache, which knows
// the complete and set kinds; the object kind wraps that cache from its Ref evaluator. This
// leaf does the same from an intercept on Ref evaluation: the first ref evaluated under a
// context wraps its cache so a rule set holding a general ref rule is computed here, and a
// data ref in a program that has such a rule is walked here, so a deep query
// (`data.test.p.b.r`) reads the merged value rather than stopping at a child rule.

import { writtenKey } from '../compiler/modules.js';
import { CODES } from '../core/errors.js';
import { evaluate, intercept } from '../core/eval.js';
import { defineRule, hookOf, ruleOf } from '../core/registry.js';
import { baseStep, valueStep, walkWithStep } from '../eval/eval/lookup.js';
import { extentOf, mergeDocs, ruleSetValue } from '../eval/eval/rules.js';
import { hasRefRule, refValue } from './ref-heads/merge.js';

// The extent and merge hooks belong to the virtual-document leaves; until they land, the
// evaluation core's own extent and merge stand in.
function hooked(name, fallback, args) {
  const hook = hookOf(name);
  if (hook === undefined) return fallback(...args);
  try {
    return hook(...args);
  } catch (err) {
    if (err?.code !== CODES.notImplemented) throw err;
    return fallback(...args);
  }
}
const extent = (node, ctx) => hooked('extent', extentOf, [node, ctx]);
const merged = (base, node, ctx) => hooked('merge', mergeDocs, [base, node, ctx]);

const wrappedCaches = new WeakSet();
const refPrograms = new WeakMap();

class RefRuleCache {
  #ctx;
  #inner;

  constructor(ctx, inner) {
    this.#ctx = ctx;
    this.#inner = inner;
  }

  has(rs) {
    if (this.#inner.has(rs)) return true;
    if (rs !== null && typeof rs === 'object' && Array.isArray(rs.rules) && hasRefRule(rs)) {
      this.#inner.set(rs, refValue(rs, this.#ctx));
      return true;
    }
    return false;
  }

  get(rs) {
    return this.#inner.get(rs);
  }

  set(rs, value) {
    this.#inner.set(rs, value);
    return this;
  }

  delete(rs) {
    return this.#inner.delete(rs);
  }

  clear() {
    this.#inner.clear();
  }

  get size() {
    return this.#inner.size;
  }
}

function ensureCache(ctx) {
  if (!wrappedCaches.has(ctx.cache)) {
    const wrapped = new RefRuleCache(ctx, ctx.cache);
    wrappedCaches.add(wrapped);
    ctx.cache = wrapped;
  }
}

function treeHasRef(program) {
  let found = refPrograms.get(program);
  if (found !== undefined) return found;
  found = false;
  const stack = program.tree === null ? [] : [program.tree];
  while (stack.length > 0 && !found) {
    const node = stack.pop();
    if (node.rules !== null && hasRefRule(node.rules)) found = true;
    else for (const child of node.children.values()) stack.push(child);
  }
  refPrograms.set(program, found);
  return found;
}

function* walkChildren(path, idx, node, base, env) {
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    const doc = base !== undefined ? merged(base, node, env.ctx) : extent(node, env.ctx);
    yield* walkWithStep(doc, path, idx, env, valueStep);
    return;
  }
  for (const [key, next] of evaluate(seg, env)) {
    const child = node.children.get(writtenKey(key));
    const baseChild = base !== undefined ? baseStep(base, key) : undefined;
    yield* walkData(path, idx + 1, child, baseChild, next);
  }
}

function* walkRuleNode(path, idx, node, base, env) {
  const rs = node.rules;
  const seg = path[idx];
  const bound = idx < path.length && !(seg.kind === 'Var' && !env.isBound(seg.name));
  if (rs.kind === 'object' && !hasRefRule(rs) && bound) {
    const lookup = ruleOf('object')?.lookup;
    for (const [key, next] of evaluate(seg, env)) {
      const hit = lookup(rs, key, next.ctx);
      if (hit !== undefined) {
        yield* walkWithStep(hit, path, idx + 1, next, valueStep);
      } else {
        const child = node.children.get(writtenKey(key));
        const baseChild = base !== undefined ? baseStep(base, key) : undefined;
        yield* walkData(path, idx + 1, child, baseChild, next);
      }
    }
    return;
  }
  const value = ruleSetValue(rs, env.ctx);
  if (value !== undefined) {
    yield* walkWithStep(value, path, idx, env, valueStep);
    return;
  }
  // An undefined complete rule leaves its children (and the base document) standing.
  if (idx === path.length) {
    if (node.children.size > 0) {
      const doc = base !== undefined ? merged(base, node, env.ctx) : extent(node, env.ctx);
      yield [doc, env];
    } else if (base !== undefined) yield [base, env];
    return;
  }
  yield* walkChildren(path, idx, node, base, env);
}

// The data walk of the evaluation core, with a general ref rule set read as its merged value.
// Only programs holding such a rule take this walk; every other program keeps the core's.
function* walkData(path, idx, node, base, env) {
  if (node !== undefined && idx === path.length && node.rules === null) {
    yield [base !== undefined ? merged(base, node, env.ctx) : extent(node, env.ctx), env];
    return;
  }
  const hasVirtual = node !== undefined && (node.rules !== null || node.children.size > 0);
  if (!hasVirtual) {
    yield* walkWithStep(base, path, idx, env, baseStep);
    return;
  }
  if (node.rules !== null) {
    yield* walkRuleNode(path, idx, node, base, env);
    return;
  }
  if (idx === path.length) {
    yield [base !== undefined ? merged(base, node, env.ctx) : extent(node, env.ctx), env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    const nested = [...node.children.values()].some((c) => c.rules === null && c.children.size > 0);
    if (base !== undefined || nested) {
      if (base !== undefined) yield* walkWithStep(base, path, idx, env, baseStep);
      return;
    }
    yield* walkWithStep(extent(node, env.ctx), path, idx, env, valueStep);
    return;
  }
  yield* walkChildren(path, idx, node, base, env);
}

intercept('node', 'Ref', (node, env, next) => {
  ensureCache(env.ctx);
  const isData = node.head.kind === 'Var' && node.head.name === 'data' && !env.isBound('data');
  if (isData && treeHasRef(env.ctx.program)) {
    return walkData(node.path, 0, env.ctx.program.tree, env.ctx.data, env);
  }
  return next();
});

defineRule('ref', { value: refValue });
