// L016-imports: `import data.…` / `import input.…` with and without `as`, the no-op imports, their errors.
// Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const value = (modules, query = 'data.t.p', extra = {}) =>
  JSON.parse(rego({ modules, query, ...extra }))[0]?.expressions[0].value;

function compileError(modules, message) {
  assert.throws(() => rego({ modules, query: 'data.t.p' }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', 'rego_compile_error', message]);
    return true;
  });
}

test('data imports, with and without as, keyword segments', () => {
  assert.equal(value(['package a.b\nc := 7', 'package t\nimport data.a.b\np := b.c']), 7);
  assert.equal(value(['package a.b\nc := 7', 'package t\nimport data.a.b as bee\np := bee.c']), 7);
  assert.equal(value(['package a.if\nc := 7', 'package t\nimport data.a.if as bee\np := bee.c']), 7);
  assert.equal(value(['package a\nf(x) := x + 1', 'package t\nimport data.a.f\np := f(1)']), 2);
  assert.equal(value(['package t\nimport data as d\np := d.t.q\nq := 7']), 7);
  assert.equal(value(['package t\nimport data\np := data.t.q\nq := 7']), 7);
});

test('input imports, with and without as', () => {
  const input = '{"x":{"y":7},"x-y":9}';
  assert.equal(value(['package t\nimport input.x\np := x.y'], 'data.t.p', { input }), 7);
  assert.equal(value(['package t\nimport input.x.y as why\np := why'], 'data.t.p', { input }), 7);
  assert.equal(value(['package t\nimport input as inp\np := inp.x.y'], 'data.t.p', { input }), 7);
  assert.equal(value(['package t\nimport input["x-y"] as v\np := v'], 'data.t.p', { input }), 9);
  assert.equal(value(['package t\nimport input.zzz\np := zzz'], 'data.t.p', { input }), undefined);
});

test('an import beats a rule of the same package and a builtin namespace', () => {
  assert.equal(value(['package a\np := 7', 'package t\nimport data.a.p\np := 1\nq := p'], 'data.t.q'), 7);
  assert.equal(value(['package a\ncount := 7', 'package t\nimport data.a.count\np := count']), 7);
});

test('a declared local shadows the import', () => {
  assert.equal(value(['package a\nb := 7', 'package t\nimport data.a.b\np := b if { b := 1 }']), 1);
  assert.equal(value(['package a\nb := 7', 'package t\nimport data.a.b\nf(b) := b\np := f(1)']), 1);
  assert.equal(value(['package a\nb := 7', 'package t\nimport data.a.b\np := b if { some b; b = 1 }']), 1);
});

test('the no-op imports bind nothing and stand together', () => {
  for (const imp of [
    'rego.v1', 'rego.v2', 'future.keywords', 'future.keywords.in', 'future.keywords.every',
    'future.keywords.contains', 'future.keywords.if', 'future.keywords.not',
    'future.keywords.and', 'future.keywords.or',
  ]) {
    assert.equal(value([`package t\nimport ${imp}\np := 1`]), 1, imp);
  }
  assert.equal(value(['package t\nimport rego.v1\nimport future.keywords.and\np := 1']), 1);
  assert.equal(value(['package t\nimport future.keywords\nimport future.keywords.in\np := 1']), 1);
});

test('import conflicts', () => {
  compileError(['package t\nimport data.a.b\nimport data.c.b\np := 1'], 'import must not shadow import data.a.b');
  compileError(['package t\nimport data.a.b\nimport data.a.b\np := 1'], 'import must not shadow import data.a.b');
  compileError(
    ['package t\nimport data.a.b as x\nimport input.c as x\np := 1'],
    'import must not shadow import data.a.b as x',
  );
  compileError(['package t\nimport rego.v1\nimport rego.v1\np := 1'], 'import must not shadow import rego.v1');
  compileError(
    ['package t\nimport rego.v1\nimport future.keywords.in\np := 1'],
    'import must not shadow import rego.v1',
  );
  // The same name in two modules is no conflict.
  assert.equal(value(['package a\nb := 7', 'package t\nimport data.a.b\np := b', 'package u\nimport data.a.b\nq := b'], 'data.u.q'), 7);
});

test('imports must not shadow the root documents', () => {
  compileError(
    ['package t\nimport data.a.b as data\np := 1'],
    'imports must not shadow data (use a different import alias)',
  );
  compileError(
    ['package t\nimport data.a.input\np := 1'],
    'imports must not shadow input (use a different import alias)',
  );
});

test('unknown no-op imports and aliases on them', () => {
  compileError(
    ['package t\nimport future.keywords.else\np := 1'],
    'unexpected import path, must be one of: {future.keywords, future.keywords.and, future.keywords.contains, '
      + 'future.keywords.every, future.keywords.if, future.keywords.in, future.keywords.not, '
      + 'future.keywords.or}, got: future.keywords.else',
  );
  compileError(
    ['package t\nimport rego.foo\np := 1'],
    'unexpected import path, must be one of: {rego.v1, rego.v2}, got: rego.foo',
  );
  compileError(['package t\nimport rego.v1 as x\np := 1'], 'import rego.v1 as x must not have an alias');
});

test('import paths that bind no name', () => {
  compileError(['package t\nimport data.a[x]\np := 1'], 'import path must be ground');
  compileError(['package t\nimport data.a[1]\np := 1'], 'import path must end in a string');
  assert.equal(value(['package a\np := [10, 20]', 'package t\nimport data.a.p[1] as x\nq := x'], 'data.t.q'), 20);
});
