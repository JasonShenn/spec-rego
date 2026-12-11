// L018-ref-heads: general ref heads (DESIGN.md "Rules and documents"). Expected outcomes are
// OPA v1.23.0's, as in examples/L018-ref-heads.json; keyword ref heads that the parser core
// cannot yet read (`default.foo contains …` and friends) are the parser leaf's, not tested here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules: [modules], query, ...extra });
const value = (modules, query = 'data.test.p = x', extra) => JSON.parse(run(modules, query, extra))
  .map((row) => row.bindings);

function conflict(modules, query = 'data.test.p = x') {
  assert.throws(() => run(modules, query), (err) => {
    assert.deepEqual([err.code, err.message], ['eval_conflict_error', 'object keys must be unique']);
    return true;
  });
}

test('a variable segment generates the object below the ground prefix', () => {
  assert.deepEqual(value('package test\np[q].r := i if q := ["a", "b", "c"][i]\n'),
    [{ x: { a: { r: 0 }, b: { r: 1 }, c: { r: 2 } } }]);
  assert.deepEqual(value('package test\np[q][r] if q := ["a", "b"][r]\n'),
    [{ x: { a: { 0: true }, b: { 1: true } } }]);
  assert.deepEqual(value('package test\np.q[x].r.s := 1 if x := "a"\n', 'data.test.p = x'),
    [{ x: { q: { a: { r: { s: 1 } } } } }]);
});

test('a segment may be any value, and may read input', () => {
  assert.deepEqual(value('package test\np[q].r := 1 if q := [1, 2]\np[s].r := 2 if s := true\n'),
    [{ x: { '[1,2]': { r: 1 }, true: { r: 2 } } }]);
  assert.deepEqual(value('package test\np[input.x].r := "foo"\n', 'data.test.p = x', { input: '{"x":"bar"}' }),
    [{ x: { bar: { r: 'foo' } } }]);
  assert.deepEqual(value('package test\np[input.x].r := 1\n', 'data.test.p = x', { input: '{}' }), [{ x: {} }]);
});

test('ground rules below the prefix merge with generated paths', () => {
  assert.deepEqual(
    value('package test\np[q].r := i if q := ["a", "b"][i]\np.a.r := 0\np.c := 3\n'),
    [{ x: { a: { r: 0 }, b: { r: 1 }, c: 3 } }],
  );
  assert.deepEqual(
    value('package test\np[q].r := 1 if q := "a"\np.a[s].u := 2 if s := "x"\n'),
    [{ x: { a: { r: 1, x: { u: 2 } } } }],
  );
});

test('contains under a variable segment is a set leaf, ground contains unions into it', () => {
  assert.deepEqual(
    value('package test\np[q] contains r if { x := ["a", "b"]; q := x[_]; r := x[_]; q != r }\np.b contains "foo"\n'),
    [{ x: { a: ['b'], b: ['a', 'foo'] } }],
  );
  assert.deepEqual(value('package test\na.b contains x if x := 1\na.b contains 2\n', 'data.test.a = x'),
    [{ x: { b: [1, 2] } }]);
});

test('an undefined body, segment or value contributes nothing; the rule set is {}', () => {
  assert.deepEqual(value('package test\np[q].r := 1 if { q := "a"; false }\n'), [{ x: {} }]);
  assert.deepEqual(value('package test\np[q] contains r if { q := "a"; r := 1; false }\n'), [{ x: {} }]);
  assert.deepEqual(value('package test\np[q].r := input.x if q := "a"\n', 'data.test.p = x', { input: '{}' }),
    [{ x: {} }]);
  assert.deepEqual(value('package test\np[q].r := 1 if { q := "a"; false }\n', 'data.test.p.a = x'), []);
});

test('conflicting definitions at one generated path are an eval conflict', () => {
  conflict('package test\np[q].r.s := i if q := ["a", "b", "b"][i]\n');
  conflict('package test\np[q].r.s := i if q := ["a", "b"][i]\np.a.r := 42\n');
  // A leaf value is atomic: no rule defines inside another rule's value.
  conflict('package test\np[q].r := v if { q := "q"; v := {"s": {"t": 1}} }\np.q.r.s.u := 42\n');
  conflict('package test\np[q] contains 1 if q := "a"\np.a := {1}\n');
  // The same value twice is no conflict.
  assert.deepEqual(value('package test\np[q].r := 1 if q := "a"\np[s].r := 1 if s := "a"\n'),
    [{ x: { a: { r: 1 } } }]);
});

test('deep and iterating queries read the merged value', () => {
  const mod = 'package test\np[q][r] if q := ["a", "b"][r]\n';
  assert.deepEqual(value(mod, 'data.test.p.b = x'), [{ x: { 1: true } }]);
  assert.deepEqual(value(mod, 'data.test.p[k] = x'), [{ k: 'a', x: { 0: true } }, { k: 'b', x: { 1: true } }]);
  assert.deepEqual(value('package test\np[q].r := 1 if q := "a"\n', 'data.test = x'),
    [{ x: { p: { a: { r: 1 } } } }]);
});

test('a rule may read a general ref rule; reading itself is recursion', () => {
  assert.deepEqual(value('package test\np[q].r := 1 if q := "a"\ns := p.a.r\n', 'data.test.s = x'), [{ x: 1 }]);
  assert.throws(() => run('package test\np[q].r := p.a.r if q := "a"\n', 'data.test.p = x'), (err) => {
    assert.equal(err.code, 'rego_recursion_error');
    return true;
  });
});
