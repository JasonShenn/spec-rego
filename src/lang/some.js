// L022-some: `some x, y`, declared locals and their scope (DESIGN.md "The parser", "Evaluation", "Leaves").
//
// The literal declares each of its variables in the body it stands in, from that point on: the `locals` stage
// (L012-assign) renames them apart on its checking copy, reports a `some` variable nothing uses, an argument
// redeclared and a called function shadowed, and the core's declaration check reports a variable declared or
// assigned above. What is left here is the reading of the literal and what it does when it runs: a declared
// variable is a fresh local, so running the literal drops any outer binding of its names (a `some x` in a nested
// body, or after an `x` an earlier literal bound, shadows that `x` rather than reading it). The rest of the body
// binds the local as any variable is bound: by unification, by a ref that iterates, by a call's output argument.
//
// `some` reads its variables and then, when `in` follows, hands over to the `some in` entry (L024-some-in) as
// `someIn(p, someToken, vars)` with the `in` still to read, `vars` the one or two `Var` nodes read. A value that
// is no plain variable (`some [x] in xs`, `some k, [v] in xs`) is a pattern only that entry reads: then the
// hand-over is `someIn(p, someToken, null)` with the parser back where the variables would have started. Until
// L024 lands its stub throws, the parser core falls back to its own reading, and `some … in` runs as before.

import { Env } from '../core/env.js';
import { intercept } from '../core/eval.js';
import { defineNode, defineSyntax, syntaxOf } from '../core/registry.js';
import './some/roots.js';

// One declared variable: a name, each `_` a wildcard of its own as every other `_` is. `end` is where its token
// ends, which tells `some x.y` (a ref value) from `some x` and a literal after it.
function readVar(p) {
  const tok = p.next();
  const name = tok.value === '_' && typeof p.freshWildcard === 'function' ? p.freshWildcard() : tok.value;
  return { kind: 'Var', name, text: tok.text, line: tok.line, col: tok.col, end: tok.end };
}

function parseSome(p, token) {
  const mark = p.mark();
  const someIn = syntaxOf('literal', 'some in');
  const handOver = (vars) => {
    if (someIn === undefined) p.fail('unexpected "in" after "some" variables');
    return someIn(p, token, vars);
  };
  // A pattern value, or no variable at all: the `some in` entry reads it from the start, or fails there.
  if (p.peek().type !== 'ident') {
    p.reset(mark);
    return handOver(null);
  }
  const vars = [readVar(p)];
  for (;;) {
    const next = p.peek();
    if (['.', '[', '('].includes(next.value) && next.start === vars[vars.length - 1].end) {
      p.reset(mark);
      return handOver(null);
    }
    if (!p.accept(',')) break;
    if (p.peek().type !== 'ident') {
      p.reset(mark);
      return handOver(null);
    }
    vars.push(readVar(p));
  }
  if (p.at('in')) {
    if (vars.length > 2) p.fail('unexpected "in" after "some" variables');
    return handOver(vars);
  }
  return { kind: 'Some', text: p.text(token), vars, negated: false, with: [], line: token.line, col: token.col };
}

defineSyntax('literal', 'some', parseSome);

// The envs under which a `some` literal holds: the one env it was given, with its variables unbound. A variable
// no outer scope bound is already unbound, and the env stands as it is.
function* evalSome(literal, env) {
  const declared = new Set(literal.vars.map((v) => v.name));
  if (![...declared].some((name) => env.isBound(name))) {
    yield env;
    return;
  }
  let out = Env.of(env.ctx);
  for (const name of env.names().filter((n) => !declared.has(n)).reverse()) out = out.bind(name, env.lookup(name));
  yield out;
}

defineNode('Some', evalSome);

// The core answers a `Some` literal itself (`[env]`), before the node table: stand in front of it, as L012 does
// for `:=`, so the shadowing above is what a body runs.
intercept('literal', 'Some', (literal, env) => evalSome(literal, env));
