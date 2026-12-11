// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Evaluation" and "The AST"). A negated literal
// holds exactly once, with the environment it was given, when the literal it negates holds under no environment:
// the inner expression is false, or undefined, or (for a call) fails on every tuple of argument values. Bindings
// the inner expression makes while being tried never escape, and the first environment under which it holds
// settles the matter, so the rest of its values are never produced. An error the inner expression raises (a
// rule conflict, a builtin error under `strict`) is this literal's error too; a builtin error that is not strict
// leaves the inner expression undefined, as it does unnegated, so the negation holds.
//
// The parse function reads the expression after `not` as the parser core reads a plain expression literal: a
// term (with the `k, v in xs` form handed to the membership leaf), then optionally `=` or `:=` and a second
// term. The literal it returns is that expression's, marked `negated`; `with` modifiers after it are the parser
// core's, and they apply inside the negation because the evaluation core applies `with` before `not`. A
// brace-enclosed body of several literals (`not { a; b }`, the explicit negation body) is read as a negated
// conjunction of its literals, in which a `:=` declares a local of the body alone; a single expression in
// braces keeps its ordinary reading as a set, object or comprehension term, so the body reading is only taken
// where the term reading cannot stand (several literals, a nested `not`, a `some`/`every`, an assignment).

import { evalLiteral, intercept } from '../core/eval.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { ASSIGN, UNIFY } from '../core/syntax.js';
import { tryCommaIn } from '../parser/expr.js';

// The literal `not` negates, as an ordinary expression literal: a term, then `=` or `:=` and a second term.
function parseNegatedExpr(p, start) {
  let term = tryCommaIn(p, p.parseTerm(0));
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    const right = p.parseTerm(0);
    const name = op.value === ':=' ? ASSIGN : UNIFY;
    term = {
      kind: 'Call',
      text: p.text(start),
      fn: { kind: 'Ref', text: name, head: { kind: 'Var', name, text: name }, path: [] },
      args: [term, right],
      target: null,
      infix: op.value,
    };
  }
  return { kind: 'Expr', text: p.text(start), term, negated: true, with: [] };
}

const isAssignment = (literal) =>
  literal.kind === 'Expr' && literal.term.kind === 'Call' && literal.term.infix === ':=';

// Whether a brace-enclosed body can only be an explicit negation body, never a set/object/comprehension term:
// several literals, or one literal no term can be (a nested negation, a declaration, an assignment).
function explicitBody(body) {
  if (body.length > 1) return true;
  if (body.length === 0) return false;
  const only = body[0];
  return only.negated || only.kind !== 'Expr' || isAssignment(only);
}

// `not` and what follows it: an explicit body in braces, or the expression it negates.
function parseNot(p, start) {
  if (p.at('{')) {
    const mark = p.mark();
    try {
      p.next();
      const body = p.parseBody('}');
      if (explicitBody(body)) {
        return {
          kind: 'And',
          text: p.text(start),
          left: body,
          right: [],
          explicitLeft: true,
          explicitRight: true,
          negated: true,
          with: [],
        };
      }
    } catch {
      // Not a body: a set, object or comprehension term, read below from the same place. Its own parse
      // error, if it has one, is the one reported.
    }
    p.reset(mark);
  }
  return parseNegatedExpr(p, start);
}

// The environments under which the negated `literal` holds: the given environment, once, when the literal
// without its negation holds under none. The inner literal is tried only until its first holding environment.
function* evalNot(literal, env) {
  if (literal.with.length > 0) {
    // Reached only by a direct call: through evalLiteral, `with` is applied first and strips itself.
    yield* evalLiteral(literal, env);
    return;
  }
  const inner = { ...literal, negated: false };
  const tried = evalLiteral(inner, env)[Symbol.iterator]();
  let holds;
  try {
    holds = !tried.next().done;
  } finally {
    tried.return?.();
  }
  if (!holds) yield env;
}

defineSyntax('literal', 'not', parseNot);
defineNode('Not', evalNot);

// The evaluation core's own negation answers a negated call or `not false` with failure whatever they hold;
// this leaf's stands in front of it (core/eval.js intercept), as the assignment leaf's does for `:=`.
intercept('literal', 'Not', (literal, env) => evalNot(literal, env));
