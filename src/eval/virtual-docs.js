// L019-virtual-docs: Virtual documents: a ref that stops above rules (a package as an object), variables in refs
// over the rule tree, dynamic dispatch (DESIGN.md "Rules and documents").
//
// A node of the rule tree holding no rules is a document in its own right: its extent, an object holding every
// child's document. A child whose rule set is undefined contributes nothing, a function contributes nothing (a
// function is not a value), and a child that is itself only a package contributes its own extent, even when that
// extent is empty, so `package a.b` alone makes `data.a` the object {"b": {}}. A partial set or object rule
// contributes its (possibly empty) collection, as its own leaf computes it.
//
// Walking a `data` ref is dynamic dispatch over that tree. A ground or bound segment steps to the child of that
// key, or into the base document when no child stands there. An unbound variable segment enumerates the keys of
// the document at that node -- the extent merged over the base document under it -- binding the variable to each
// key in turn, at the root and over nested packages alike. A segment that is any other term is evaluated, once
// per value it takes, and each value dispatches as a ground key would. Once the walk reaches a node holding
// rules, the rule set's value is the document and the rest of the ref walks into that value; an object rule set
// asked for one ground key answers that key alone (a conflict on another key raises nothing there), falling
// through to a child node or the base document when it leaves the key undefined.
//
// The base document under a package merges under the extent, key by key and as deep as both sides are objects,
// so base and virtual documents under one path read as one document. A rule path itself may not also stand in
// the base document; that conflict is the compiler's, raised before evaluation.

import { writtenKey } from '../compiler/modules.js';
import { CODES, regoError } from '../core/errors.js';
import { evaluate, intercept } from '../core/eval.js';
import { defineHook, ruleOf } from '../core/registry.js';
import { equal, isObject, keyOf, objectOf } from '../core/value.js';
import { baseStep, valueStep, walkWithStep } from './eval/lookup.js';
import { objectRuleLookup, ruleSetValue } from './eval/rules.js';

// The value of one rule set, through its own leaf's evaluator when that leaf has landed. The context's cache is
// asked first: it computes and caches the kinds it knows, and asking it is also how a complete rule that is
// already being computed demands this value from the run under way instead of recursing. A kind whose leaf has
// not landed (a general ref head) falls back to the evaluation core, which refuses it with that leaf's error.
function ruleValue(rs, ctx) {
  if (ctx.cache.has(rs)) return ctx.cache.get(rs);
  const entry = ruleOf(rs.kind);
  if (entry !== null && typeof entry === 'object' && typeof entry.value === 'function') {
    const value = entry.value(rs, ctx);
    ctx.cache.set(rs, value);
    return value;
  }
  return ruleSetValue(rs, ctx);
}

// The document one tree node contributes: a rule set's value (nothing for a function), or a package's extent.
function documentOf(node, ctx) {
  if (node.rules === null) return extent(node, ctx);
  if (node.rules.kind === 'function') return undefined;
  return ruleValue(node.rules, ctx);
}

/** The extent of a rule-tree node: an object of every child's document (DESIGN.md "Rules and documents"). */
function extent(node, ctx) {
  const pairs = [];
  for (const child of node.children.values()) {
    const value = documentOf(child, ctx);
    if (value !== undefined) pairs.push([child.key, value]);
  }
  return objectOf(pairs);
}

// The extent `ext` merged over the base document `base`: objects merge key by key, recursively; an empty extent
// over a base document leaves the base standing, and any other extent stands as itself.
function merged(base, ext) {
  if (base === undefined) return ext;
  if (!isObject(ext)) return ext;
  if (ext.size === 0) return base;
  if (!isObject(base)) return ext;
  const byKey = new Map();
  for (const [k, v] of base.entries()) byKey.set(keyOf(k), [k, v]);
  for (const [k, v] of ext.entries()) {
    const id = keyOf(k);
    byKey.set(id, byKey.has(id) ? [k, merged(byKey.get(id)[1], v)] : [k, v]);
  }
  return objectOf([...byKey.values()]);
}

// One ground key of an object rule set: its own leaf's lookup when landed, else the evaluation core's.
function objectLookup(rs, key, ctx) {
  const entry = ruleOf('object');
  if (entry !== null && typeof entry === 'object' && typeof entry.lookup === 'function') {
    return entry.lookup(rs, key, ctx);
  }
  return objectRuleLookup(rs, key, ctx);
}

// A ref segment reaching an object rule set with a key in hand: the rule's value at that key, checked against
// any child node standing at the same key, or the walk continuing into that child / the base document when the
// rule leaves the key undefined.
function* walkObjectKey(node, base, path, idx, env) {
  for (const [key, e] of evaluate(path[idx], env)) {
    const hit = objectLookup(node.rules, key, e.ctx);
    const child = node.children.get(writtenKey(key));
    if (hit === undefined) {
      const baseChild = base !== undefined ? baseStep(base, key) : undefined;
      yield* walk(path, idx + 1, child, baseChild, e);
      continue;
    }
    if (child !== undefined) {
      const childDoc = documentOf(child, e.ctx);
      if (childDoc !== undefined && !equal(hit, childDoc)) {
        throw regoError(CODES.evalConflict, 'object keys must be unique');
      }
    }
    yield* walkWithStep(hit, path, idx + 1, e, valueStep);
  }
}

// The document an unbound variable enumerates at a package node. Ordinarily that is the extent merged over the
// base document. But a base document standing at a rule's own path cannot be ordinary base data -- the compiler
// refuses a rule path that also stands in the base document -- so it can only be a document put there by `with`
// replacing the virtual document at or above this node, and enumeration then runs over the replacement alone:
// the rules it replaced do not reappear as keys.
function enumerationDoc(node, base, ctx) {
  if (isObject(base)) {
    for (const [key] of base.entries()) {
      const child = node.children.get(writtenKey(key));
      if (child !== undefined && child.rules !== null && child.rules.kind !== 'function') return base;
    }
  }
  return merged(base, extent(node, ctx));
}

function isUnboundVar(seg, env) {
  return seg.kind === 'Var' && !env.isBound(seg.name);
}

// The walk of a `data` ref from segment `idx`, standing at tree `node` (or undefined, past the tree) with the
// base document `base` under the same path.
function* walk(path, idx, node, base, env) {
  if (node === undefined) {
    yield* walkWithStep(base, path, idx, env, baseStep);
    return;
  }
  if (node.rules !== null) {
    if (node.rules.kind === 'function') return;
    if (node.rules.kind === 'object' && idx < path.length && !isUnboundVar(path[idx], env)) {
      yield* walkObjectKey(node, base, path, idx, env);
      return;
    }
    const value = documentOf(node, env.ctx);
    if (value !== undefined) yield* walkWithStep(value, path, idx, env, valueStep);
    return;
  }
  if (idx === path.length) {
    yield [merged(base, extent(node, env.ctx)), env];
    return;
  }
  if (isUnboundVar(path[idx], env)) {
    // Enumerate the document at this node: every key of the extent merged over the base, virtual and base
    // alike, each binding the variable; the rest of the ref then walks into the value under that key.
    const doc = enumerationDoc(node, base, env.ctx);
    yield* walkWithStep(doc, path, idx, env, valueStep);
    return;
  }
  for (const [key, e] of evaluate(path[idx], env)) {
    const child = node.children.get(writtenKey(key));
    const baseChild = base !== undefined ? baseStep(base, key) : undefined;
    yield* walk(path, idx + 1, child, baseChild, e);
  }
}

defineHook('extent', extent);

// A `data` ref (not shadowed by a local named data) walks the rule tree as above; every other ref is the
// evaluation core's, unchanged.
intercept('node', 'Ref', (node, env, next) => {
  if (node.head.kind === 'Var' && node.head.name === 'data' && !env.isBound('data')) {
    return walk(node.path, 0, env.ctx.program.tree, env.ctx.data, env);
  }
  return next();
});
