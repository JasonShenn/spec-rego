// L019-virtual-docs: a package as an object, variables in refs over the rule tree, dynamic dispatch.
// Expected outcomes are OPA v1.23.0's; cases needing unlanded leaves (default alone, general ref heads)
// are not asserted here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const bindings = (query, modules = [], extra = {}) => JSON.parse(rego({ query, modules, ...extra }))
  .map((row) => row.bindings ?? {});

test('data.test as a whole object: complete, set and object rules together', () => {
  const modules = ['package test\np := 1\ns contains 2\nt[k] := 3 if k := "a"\n'];
  assert.deepEqual(bindings('data.test = x', modules), [{ x: { p: 1, s: [2], t: { a: 3 } } }]);
  assert.deepEqual(bindings('data = x', modules), [{ x: { test: { p: 1, s: [2], t: { a: 3 } } } }]);
});

test('an undefined rule does not appear; an empty package and a function-only package are {}', () => {
  assert.deepEqual(bindings('data.test = x', ['package test\np := 1\nq := 2 if false\n']), [{ x: { p: 1 } }]);
  assert.deepEqual(bindings('data.a = x', ['package a\n']), [{ x: {} }]);
  assert.deepEqual(bindings('data.test = x', ['package test\nf(x) := x\n']), [{ x: {} }]);
  // A nested package stands even when everything under it is undefined.
  assert.deepEqual(bindings('data.test = x', ['package test.a\np := 1 if false\n']), [{ x: { a: {} } }]);
  // Empty partial collections do appear.
  assert.deepEqual(
    bindings('data.test = x', ['package test\ns contains 1 if false\np[k] := 1 if { k := "a"; false }\n']),
    [{ x: { p: {}, s: [] } }],
  );
});

test('data[x] enumerates packages at the root and nested packages alike', () => {
  const modules = ['package a.b\np := 1\n', 'package c\nr := 2\n'];
  assert.deepEqual(bindings('data[x] = v', modules), [
    { v: { b: { p: 1 } }, x: 'a' },
    { v: { r: 2 }, x: 'c' },
  ]);
  assert.deepEqual(bindings('data[x][y] = v', modules), [
    { v: 2, x: 'c', y: 'r' },
    { v: { p: 1 }, x: 'a', y: 'b' },
  ]);
  assert.deepEqual(bindings('data[x].p = v', ['package a\np := 1\n', 'package b\nq := 2\n']), [{ v: 1, x: 'a' }]);
  assert.deepEqual(bindings('data.a[x] = v', ['package a.b\np := 1\n', 'package a.c\nq := 2\n']), [
    { v: { p: 1 }, x: 'b' },
    { v: { q: 2 }, x: 'c' },
  ]);
});

test('data.test[x] enumerates defined rules only, functions excluded', () => {
  const modules = ['package test\np := 1\nq := 2 if false\nf(x) := x\ns contains 3\n'];
  assert.deepEqual(bindings('data.test[x] = v', modules), [
    { v: 1, x: 'p' },
    { v: [3], x: 's' },
  ]);
  assert.deepEqual(bindings('k := "f"; data.test[k] = v', modules), []);
});

test('dynamic dispatch: a bound variable and an evaluated segment choose the child', () => {
  const modules = ['package a.b\np := 1\n', 'package a.c\nq := 2\n'];
  assert.deepEqual(bindings('k := "b"; data.a[k] = v', modules), [{ k: 'b', v: { p: 1 } }]);
  assert.deepEqual(bindings('data.a[["b", "c"][_]] = v', modules), [{ v: { p: 1 } }, { v: { q: 2 } }]);
  assert.deepEqual(bindings('k := "zz"; data.a[k] = v', modules), []);
  assert.deepEqual(
    bindings('data.other.q = x', ['package test\np := 1\nr := 2\n', 'package other\nq := data.test[k] if k := "p"\n']),
    [{ x: 1 }],
  );
});

test('base and virtual documents merge, deep, in extents and in enumeration', () => {
  const modules = ['package a.b\np := 1\n'];
  const data = '{"a":{"b":{"q":3},"z":9},"top":1}';
  assert.deepEqual(bindings('data = x', modules, { data }), [
    { x: { a: { b: { p: 1, q: 3 }, z: 9 }, top: 1 } },
  ]);
  assert.deepEqual(bindings('data.a[x] = v', ['package a\np := 1\n'], { data: '{"a":{"q":3}}' }), [
    { v: 1, x: 'p' },
    { v: 3, x: 'q' },
  ]);
  assert.deepEqual(bindings('data[x] = v', ['package a\np := 1\n'], { data: '{"b":2,"a":{"q":3}}' }), [
    { v: 2, x: 'b' },
    { v: { p: 1, q: 3 }, x: 'a' },
  ]);
});

test('a conflict under an extent raises; a ground sibling does not', () => {
  const modules = ['package test\np := 1\np := 2\nq := 3\n'];
  assert.throws(() => rego({ query: 'data.test = x', modules }), (err) => err.code === 'eval_conflict_error'
    && err.message === 'rule data.test.p produced conflicting values:\n'
      + '  1 at module-0.rego:2\n  2 at module-0.rego:3');
  assert.deepEqual(bindings('data.test.q = x', modules), [{ x: 3 }]);
});

test('non-string rule keys stand in the extent and dispatch as written', () => {
  const modules = ['package test\np[1] := "one"\np[true] := "yes"\n'];
  assert.deepEqual(bindings('data.test.p = x', modules), [{ x: { 1: 'one', true: 'yes' } }]);
  assert.deepEqual(bindings('k := 1; data.test.p[k] = v', modules), [{ k: 1, v: 'one' }]);
  assert.deepEqual(bindings('k := 1.0; data.test.p[k] = v', modules), []);
});
