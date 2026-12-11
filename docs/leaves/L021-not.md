# L021-not: Negation: `not expr`, undefined as true

`src/lang/not.js` registers the `literal` syntax `not` and the node `Not`, and stands in front of the
evaluation core's negation through `intercept('literal', 'Not', …)`, as the assignment leaf does for `:=`.

A negated literal holds exactly once, with the environment it was given, when the literal it negates holds
under no environment: the inner expression is `false`, or undefined, or a call that fails on every tuple of
argument values. The inner literal is tried only until its first holding environment; bindings it makes
while being tried never escape. An error it raises (a rule conflict, a builtin error under `strict`) is the
negation's error; a non-strict builtin error leaves it undefined, so the negation holds. `with` modifiers
apply inside the negation, as the evaluation core applies `with` before `not`.

The parse function reads the expression after `not` as the parser core reads a plain expression literal: a
term (the `k, v in xs` form handed to the membership leaf through `tryCommaIn`), then optionally `=` or
`:=` and a second term, and marks the literal `negated`. A brace-enclosed body that no term reading can
stand for — several literals, a nested `not`, a `some`/`every`, an assignment — is read as a negated
conjunction (`And` with the body on its left), in which a `:=` declares a local of the body alone; a single
expression in braces keeps its ordinary reading as a set, object or comprehension term.

Not here: the safety reordering that binds a variable before a negation that mentions it (L031-safety), the
`future.keywords.not` import and its grouping with `and`/`or` (L016-imports, L037-logic-ops), and a local
declared inside an explicit body shadowing an outer local of the same name, which the assignment leaf's
name-keeping core does not yet separate.
