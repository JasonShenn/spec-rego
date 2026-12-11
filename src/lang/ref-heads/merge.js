// L018-ref-heads: the merge tree a general ref rule set's value is built with, and the
// collection of contributions into it (see ../ref-heads.js for the whole picture).

import { treeNodeAt } from '../../compiler/modules.js';
import { Env } from '../../core/env.js';
import { CODES, RegoError, regoError } from '../../core/errors.js';
import { evalBody, evaluate } from '../../core/eval.js';
import { refPathText, textOfCapped } from '../../core/text.js';
import { equal, keyOf, objectOf, setOf } from '../../core/value.js';
import { ruleSetValue } from '../../eval/eval/rules.js';

const CONFLICT_MSG = 'object keys must be unique';
const activeStacks = new WeakMap();
const wrappedCaches = new WeakSet();
const refPrograms = new WeakMap();

function conflict() {
  throw regoError(CODES.evalConflict, CONFLICT_MSG);
}

function isBuiltinError(err) {
  return err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
}

// A builtin's failure inside a rule is not the rule's failure (as in the complete, set and
// object leaves): not strict, contributions already collected stand and the rest still runs.
function guarded(ctx, run) {
  try {
    run();
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    ctx.builtinErrors.push(err);
    if (ctx.strict) throw err;
  }
}

// One node of the merge tree: exactly one of a branch (`kids`, key id -> [key, node]), a leaf
// value (`hasLeaf`/`leaf`) or a set leaf (`elems`, element id -> element) once anything
// reaches it; all three empty is a defined empty object.
function newNode() {
  return { kids: null, hasLeaf: false, leaf: undefined, elems: null };
}

function branchChild(node, key) {
  if (node.hasLeaf || node.elems !== null) conflict();
  if (node.kids === null) node.kids = new Map();
  const id = keyOf(key);
  let entry = node.kids.get(id);
  if (entry === undefined) {
    entry = [key, newNode()];
    node.kids.set(id, entry);
  }
  return entry[1];
}

function insertLeaf(node, value) {
  if (node.elems !== null || (node.kids !== null && node.kids.size > 0)) conflict();
  if (node.hasLeaf && !equal(node.leaf, value)) conflict();
  if (!node.hasLeaf) {
    node.hasLeaf = true;
    node.leaf = value;
  }
}

function insertElement(node, value) {
  if (node.hasLeaf || (node.kids !== null && node.kids.size > 0)) conflict();
  if (node.elems === null) node.elems = new Map();
  const id = keyOf(value);
  if (!node.elems.has(id)) node.elems.set(id, value);
}

function markSet(node) {
  if (node.hasLeaf || (node.kids !== null && node.kids.size > 0)) conflict();
  if (node.elems === null) node.elems = new Map();
}

// Insert one contribution: `path` of key values below `node`, ending in a leaf value
// (kind 'value') or a set element (kind 'element').
function insert(node, path, kind, value) {
  let cur = node;
  for (const key of path) cur = branchChild(cur, key);
  if (kind === 'element') insertElement(cur, value);
  else insertLeaf(cur, value);
}

function mergeInto(dst, src) {
  if (src.hasLeaf) insertLeaf(dst, src.leaf);
  else if (src.elems !== null) {
    markSet(dst);
    for (const value of src.elems.values()) insertElement(dst, value);
  } else if (src.kids !== null) {
    for (const [key, child] of src.kids.values()) mergeInto(branchChild(dst, key), child);
  }
}

function materialize(node) {
  if (node.hasLeaf) return node.leaf;
  if (node.elems !== null) return setOf(node.elems.values());
  if (node.kids === null) return objectOf([]);
  return objectOf([...node.kids.values()].map(([key, child]) => [key, materialize(child)]));
}

function enterRule(rs, ctx) {
  let stack = activeStacks.get(ctx);
  if (stack === undefined) {
    stack = [];
    activeStacks.set(ctx, stack);
  }
  const at = stack.indexOf(rs);
  if (at !== -1) {
    const cycle = [...stack.slice(at), rs].map((s) => refPathText(s.path)).join(' -> ');
    throw regoError(CODES.recursion, `rule ${refPathText(rs.path)} is recursive: ${cycle}`);
  }
  stack.push(rs);
  return stack;
}

// The head of one rule as a contribution shape: the path terms below the rule set's ground
// prefix, the leaf term (null for `true`), and whether the leaf is a set element.
function ruleShape(rule) {
  if (rule.kind === 'set') return { path: [], leaf: rule.key, element: true };
  if (rule.kind === 'object') return { path: [rule.key], leaf: rule.value, element: false };
  const ground = rule.ref.path.findIndex((seg) => seg.kind !== 'Scalar');
  const path = ground === -1 ? [] : rule.ref.path.slice(ground);
  if (rule.key !== null) return { path, leaf: rule.key, element: true };
  return { path, leaf: rule.value, element: false };
}

function expandPath(shape, index, env, acc, trie) {
  if (index === shape.path.length) {
    if (shape.leaf === null) {
      insert(trie, acc, 'value', true);
      return;
    }
    for (const [value] of evaluate(shape.leaf, env)) {
      insert(trie, acc, shape.element ? 'element' : 'value', value);
    }
    return;
  }
  for (const [key, next] of evaluate(shape.path[index], env)) {
    expandPath(shape, index + 1, next, [...acc, key], trie);
  }
}

function collectRule(rule, ctx, trie) {
  const shape = ruleShape(rule);
  guarded(ctx, () => {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      guarded(ctx, () => expandPath(shape, 0, env, [], trie));
    }
  });
}

// A complete rule sharing the prefix keeps its own conflict: two different values from the
// complete definitions are the complete leaf's error, not the merge's.
function completeValues(rule, ctx, found, chained = false) {
  let held = false;
  guarded(ctx, () => {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      held = true;
      if (rule.value === null) found.push({ rule, value: true });
      else guarded(ctx, () => {
        for (const [value] of evaluate(rule.value, env)) found.push({ rule, value });
      });
    }
  });
  if (!held && !chained && rule.else !== null) completeValues(rule.else, ctx, found, true);
}

function collectComplete(rs, rules, ctx, trie) {
  const found = [];
  for (const rule of rules) completeValues(rule, ctx, found);
  if (found.length === 0) return;
  const first = found[0];
  const differing = found.filter((entry) => !equal(entry.value, first.value));
  if (differing.length > 0) {
    const at = ({ rule, value }) => `  ${textOfCapped(value, 80)} at module-${rule.module}.rego:${rule.line}`;
    const lines = [first, ...differing].map(at).join('\n');
    throw regoError(CODES.evalConflict, `rule ${refPathText(rs.path)} produced conflicting values:\n${lines}`);
  }
  insertLeaf(trie, first.value);
}

function collectRules(rs, ctx, trie) {
  const stack = enterRule(rs, ctx);
  try {
    const complete = rs.rules.filter((rule) => rule.kind === 'complete');
    if (complete.length > 0) collectComplete(rs, complete, ctx, trie);
    for (const rule of rs.rules) {
      if (rule.kind === 'complete' || rule.kind === 'function') continue;
      if (rule.kind === 'set') markSet(trie);
      collectRule(rule, ctx, trie);
    }
  } finally {
    stack.pop();
  }
}

export function hasRefRule(rs) {
  return rs.rules.some((rule) => rule.kind === 'ref');
}

// The merge tree of one rule-tree node's document, or null when the node contributes nothing
// (an undefined complete rule with no contributing children, a function).
function collectNode(node, ctx) {
  const trie = newNode();
  let contributed = node.rules === null;
  if (node.rules !== null) {
    const rs = node.rules;
    if (rs.kind === 'complete' && !hasRefRule(rs)) {
      const value = ruleSetValue(rs, ctx);
      if (value !== undefined) {
        insertLeaf(trie, value);
        contributed = true;
      }
    } else if (rs.kind === 'set' && !hasRefRule(rs)) {
      markSet(trie);
      for (const value of ruleSetValue(rs, ctx).values()) insertElement(trie, value);
      contributed = true;
    } else if (rs.kind !== 'function') {
      collectRules(rs, ctx, trie);
      contributed = true;
    }
  }
  for (const child of node.children.values()) {
    const sub = collectNode(child, ctx);
    if (sub !== null) {
      mergeInto(branchChild(trie, child.key), sub);
      contributed = true;
    }
  }
  return contributed ? trie : null;
}

export function refValue(rs, ctx) {
  const trie = newNode();
  collectRules(rs, ctx, trie);
  const node = treeNodeAt(ctx.program.tree, rs.path);
  if (node !== undefined) {
    for (const child of node.children.values()) {
      const sub = collectNode(child, ctx);
      if (sub !== null) mergeInto(branchChild(trie, child.key), sub);
    }
  }
  return materialize(trie);
}

