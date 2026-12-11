// L021-not: Negation: `not expr`, undefined as true. Expected outcomes are OPA v1.23.0's. Complete rules and
// collection terms are other leaves', so the rules here are partial set and partial object rules, and the
// documents are input and base data.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[true,false],"x":false,"n":2}';
const run = (query, extra = {}) => rego({ query, input, ...extra });
const holds = (text) => `[{"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('not false and not undefined hold; not true and not a defined value fail', () => {
  assert.equal(run('not false'), holds('not false'));
  assert.equal(run('not input.zzz'), holds('not input.zzz'));
  assert.equal(run('not input.x'), holds('not input.x'));
  assert.equal(run('not true'), '[]');
  assert.equal(run('not null'), '[]');
  assert.equal(run('not 0'), '[]');
  assert.equal(run('not input.n'), '[]');
  assert.equal(run('not data.zzz'), holds('not data.zzz'));
  assert.equal(run('not data.a', { data: '{"a":false}' }), holds('not data.a'));
  assert.equal(run('not data.a', { data: '{"a":1}' }), '[]');
});

test('a negated call holds when the call is false or undefined', () => {
  assert.equal(run('not 1 == 2'), holds('not 1 == 2'));
  assert.equal(run('not 1 == 1'), '[]');
  assert.equal(run('not true = false'), holds('not true = false'));
  assert.equal(run('not true = true'), '[]');
  assert.equal(run('not input.n == 3'), holds('not input.n == 3'));
  assert.equal(run('not input.n == 2'), '[]');
  assert.equal(run('not input.zzz == 2'), holds('not input.zzz == 2'));
  assert.equal(run('not input.zzz = 2'), holds('not input.zzz = 2'));
  assert.equal(run('x := 1; not x == 2'), '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},{"text":"not x == 2","value":true}]}]');
  assert.equal(run('x := 1; not x == 1'), '[]');
  assert.equal(run('x := false; not x'), '[{"bindings":{"x":false},"expressions":[{"text":"x := false","value":true},{"text":"not x","value":true}]}]');
});

test('a negated ref over a partial set or object rule', () => {
  const modules = ['package t\nq contains x if { x := input.a[_] }\np[k] := v if { k := "a"; v := false }'];
  assert.equal(run('not data.t.q[true]', { modules }), '[]');
  // The member false is in the set, and the ref's value is that false, so the negation holds.
  assert.equal(run('not data.t.q[false]', { modules }), holds('not data.t.q[false]'));
  assert.equal(run('not data.t.q[3]', { modules }), holds('not data.t.q[3]'));
  assert.equal(run('not data.t.p.a', { modules }), holds('not data.t.p.a'));
  assert.equal(run('not data.t.p.b', { modules }), holds('not data.t.p.b'));
  const empty = ['package t\nq contains x if { x := input.zzz[_] }'];
  assert.equal(run('not data.t.q[1]', { modules: empty }), holds('not data.t.q[1]'));
});

test('bindings made inside a negation do not escape it', () => {
  assert.equal(
    run('x := 1; not x = 2; x'),
    '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},{"text":"not x = 2","value":true},{"text":"x","value":1}]}]',
  );
  assert.equal(run('k := "n"; not input[k] == 3; k'), '[{"bindings":{"k":"n"},"expressions":[{"text":"k := \\"n\\"","value":true},{"text":"not input[k] == 3","value":true},{"text":"k","value":"n"}]}]');
  assert.equal(
    run('not { y := input.n; y == 3 }; y := 9'),
    '[{"bindings":{"y":9},"expressions":[{"text":"not { y := input.n; y == 3 }","value":true},{"text":"y := 9","value":true}]}]',
  );
});

test('an explicit negation body holds when no bindings make every literal hold', () => {
  assert.equal(run('not { input.n; input.zzz }'), holds('not { input.n; input.zzz }'));
  assert.equal(run('not { input.n; input.x }'), holds('not { input.n; input.x }'));
  assert.equal(run('not { input.n; input.a[0] }'), '[]');
  assert.equal(run('not { y := input.n; y == 2 }'), '[]');
  assert.equal(run('not { y := input.n; y == 3 }'), holds('not { y := input.n; y == 3 }'));
});

test('with applies inside the negation', () => {
  assert.equal(run('not input.zzz with input as {"zzz":1}'), '[]');
  assert.equal(run('not input.n with input as {}'), holds('not input.n with input as {}'));
});

test('an error inside a negation is the negation\u2019s error', () => {
  const modules = ['package t\np[k] := v if { k := "a"; v := 1 }\np[k] := v if { k := "a"; v := 2 }'];
  assert.throws(
    () => run('not data.t.p.a', { modules }),
    (err) => err.code === 'eval_conflict_error' && err.message === 'object keys must be unique',
  );
});

test('what cannot be negated', () => {
  assert.throws(
    () => run('not x := 1'),
    (err) => err.code === 'rego_compile_error' && err.message === 'cannot assign vars inside negated expression',
  );
  for (const query of ['not', 'not not true', 'not some x']) {
    assert.throws(() => run(query), (err) => err.code === 'rego_parse_error', query);
  }
});
