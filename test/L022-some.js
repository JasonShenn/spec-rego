// L022-some: `some x, y`, declared locals and their scope (DESIGN.md "Leaves"). Expected outcomes are OPA
// v1.23.0's. A declared local is bound by unification, a ref or a call's output, never by `:=`: that is a second
// declaration. Constructs of unlanded leaves (comprehensions, `not`) are not exercised here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[1,2,3],"s":"x"}';
const run = (query, extra = {}) => rego({ query, input, ...extra });

function error(query, code, message, modules = []) {
  assert.throws(() => rego({ query, modules, input }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  }, query);
}

const compileError = (query, message, modules) => error(query, 'rego_compile_error', message, modules);

test('some declares one or several locals, shown by their source names once bound', () => {
  assert.equal(
    run('some x, y; x = 1; y = input.s; [x, y]'),
    '[{"bindings":{"x":1,"y":"x"},"expressions":[{"text":"some x, y","value":true},'
      + '{"text":"x = 1","value":true},{"text":"y = input.s","value":true},{"text":"[x, y]","value":[1,"x"]}]}]',
  );
  assert.equal(
    run('some i; input.a[i] > 1; i'),
    '[{"bindings":{"i":1},"expressions":[{"text":"some i","value":true},'
      + '{"text":"input.a[i] > 1","value":true},{"text":"i","value":1}]},'
      + '{"bindings":{"i":2},"expressions":[{"text":"some i","value":true},'
      + '{"text":"input.a[i] > 1","value":true},{"text":"i","value":2}]}]',
  );
  // Each `_` is a wildcard of its own, declared or not.
  assert.equal(run('some _, _; true'), '[{"expressions":[{"text":"some _, _","value":true},{"text":"true","value":true}]}]');
});

test('a declared local shadows an outer binding, and the outer one stands after the nested body', () => {
  assert.equal(
    run('x = 1; some x; x = 2; x'),
    '[{"bindings":{"x":2},"expressions":[{"text":"x = 1","value":true},{"text":"some x","value":true},'
      + '{"text":"x = 2","value":true},{"text":"x","value":2}]}]',
  );
  assert.equal(
    run('x := 1; every v in [2, 2] { some x; x = v; x == 2 }; x'),
    '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},'
      + '{"text":"every v in [2, 2] { some x; x = v; x == 2 }","value":true},{"text":"x","value":1}]}]',
  );
  const modules = ['package t\nx := 9\np := x if { some x; x = 1 }\nq := x if { true }'];
  assert.equal(rego({ modules, query: 'data.t.p' }), '[{"expressions":[{"text":"data.t.p","value":1}]}]');
  assert.equal(rego({ modules, query: 'data.t.q' }), '[{"expressions":[{"text":"data.t.q","value":9}]}]');
});

test('declaring twice, or assigning a declared local, is a compile error', () => {
  compileError('some x, x; x = 1', 'var x declared above');
  compileError('some x; some x; x = 1', 'var x declared above');
  compileError('some x; x := 1', 'var x declared above');
  compileError('x := 1; some x; x == 1', 'var x assigned above');
  compileError('some x, y; y := 2; x = 1', 'var y declared above');
  compileError('1', 'arg a redeclared', ['package t\nf(a) := a if { some a; a = 1 }']);
});

test('a declared local nothing uses is a compile error, in a query and in a rule', () => {
  compileError('some x; true', 'declared var x unused');
  compileError('some x, y; x = 1', 'declared var y unused');
  compileError('data.t.p', 'declared var x unused', ['package t\np if { some x; true }']);
  // Used only in the rule's head is used; unbound there, it is unsafe instead.
  error('data.t.p', 'rego_unsafe_var_error', 'var x is unsafe', ['package t\np := x if { some x }']);
});

test('some input and some data: refused in a module, a local in a query', () => {
  compileError('data.t.p', 'variables must not shadow input (use a different variable name)',
    ['package t\np := input if { some input; input = 1 }']);
  compileError('data.t.p', 'variables must not shadow data (use a different variable name)',
    ['package t\np if { every v in [1] { some data; data = v } }']);
  assert.equal(
    run('input.a[0] == 1; some input; input = {"a": 7}; input.a'),
    '[{"bindings":{"input":{"a":7}},"expressions":[{"text":"input.a[0] == 1","value":true},'
      + '{"text":"some input","value":true},{"text":"input = {\\"a\\": 7}","value":true},'
      + '{"text":"input.a","value":7}]}]',
  );
  assert.equal(
    run('some data; data = 1; data'),
    '[{"bindings":{"data":1},"expressions":[{"text":"some data","value":true},'
      + '{"text":"data = 1","value":true},{"text":"data","value":1}]}]',
  );
  // The document is the local's shadow only inside its scope.
  assert.equal(
    run('every v in [1] { some input; input = v }; input.s'),
    '[{"expressions":[{"text":"every v in [1] { some input; input = v }","value":true},'
      + '{"text":"input.s","value":"x"}]}]',
  );
  error('some input; input.a == 1', 'rego_unsafe_var_error', 'var input is unsafe');
});

test('a declared local shadows a function of its name', () => {
  compileError('some count; x := count(input.a); x', 'called function count shadowed');
  assert.equal(
    run('some count; count = 1; count'),
    '[{"bindings":{"count":1},"expressions":[{"text":"some count","value":true},'
      + '{"text":"count = 1","value":true},{"text":"count","value":1}]}]',
  );
});

test('what some may not declare is a parse error', () => {
  for (const query of ['some', 'some 1', 'some if; true', 'some x,; x = 1', 'some x, y, z in input.a; x == 1']) {
    assert.throws(() => run(query), (err) => err.code === 'rego_parse_error', query);
  }
});

test('some … in is handed over, and still iterates until its leaf lands', () => {
  assert.equal(
    run('some x in input.a; x == 2'),
    '[{"bindings":{"x":2},"expressions":[{"text":"some x in input.a","value":true},'
      + '{"text":"x == 2","value":true}]}]',
  );
  assert.equal(
    run('some k, v in input.a; v == 3; k'),
    '[{"bindings":{"k":2,"v":3},"expressions":[{"text":"some k, v in input.a","value":true},'
      + '{"text":"v == 3","value":true},{"text":"k","value":2}]}]',
  );
});
