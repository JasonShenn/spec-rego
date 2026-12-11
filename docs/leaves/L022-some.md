# L022-some: `some x, y`, declared locals and their scope

Registers the `literal` syntax entry `some` and the node evaluator `Some`
(`src/lang/some.js`), with the root-document rules in `src/lang/some/roots.js`.

## What it does

- Reads `some x, y, …`: one or more plain variables, each `_` a wildcard of its own.
  The node is `{kind: 'Some', vars, negated: false, with: []}` as DESIGN.md fixes it.
- When `in` follows one or two variables, hands over to the `some in` entry
  (L024-some-in) as `someIn(p, someToken, vars)`, the `in` still to read. A value that
  is no plain variable (`some [x] in xs`, `some k, [v] in xs`, `some x.y in xs`) is
  handed over as `someIn(p, someToken, null)` with the parser reset to where the
  variables would have started, for that entry to read as a pattern. Three or more
  variables before `in` is a parse error here.
- Running the literal unbinds its variables: a declared local is fresh, so it shadows
  an outer binding of the same name (a nested body, or an `x` an earlier literal
  bound) instead of reading it. The body then binds it by unification, by an
  iterating ref, or by a call's output argument. The evaluator stands in front of the
  core's own `Some` answer through `intercept('literal', 'Some', …)`, as L012 does
  for `:=`.
- Declaration errors are the ones already in the tree: the core's declaration check
  (`var x declared above`, `var x assigned above` — so `some x; x := 1` is refused,
  a `:=` is a second declaration) and the `locals` stage of L012 (`declared var x
  unused`, `arg x redeclared`, `called function count shadowed`).

## `some input` and `some data`

- In a module's rule, at any nesting: `rego_compile_error`,
  `variables must not shadow input (use a different variable name)` (likewise
  `data`), OPA v1.23.0's words, checked after the stages and also when an earlier
  stage refuses the program, since OPA looks for shadowed roots before it rewrites
  the locals.
- In a query the declaration stands, as `input := 1` does there: from the `some` on,
  in its scope, a bare mention of the name is the local variable and a ref headed by
  it reads the local (marked `localRoot`; unbound it is undefined, never the
  document). A `with` target and a call's name still name the document or function.
  A declared root nothing in its scope binds is `rego_unsafe_var_error`,
  `var input is unsafe`.

## Notes and risks

- `examples/L022-some.json`: ex1 and ex3 pass; ex2 needs L007-complete (and, in
  this tree, a body reordering for `foo == input.foos[foo]` that is L031-safety's),
  so it stays undefined until those land.
- `some count; count([1])` reports `declared var count unused` from the `locals`
  stage where OPA reports the undefined function; that ordering is L012's, not
  changed here.
- Duplicate declarations inside a comprehension body are not checked by the core's
  declaration check (it walks rule and query bodies, `every` and `and`/`or`);
  L032-declarations owns the general check.
