# L019-virtual-docs

Virtual documents: a ref that stops above rules (a package as an object), variables in refs over the rule
tree, dynamic dispatch.

`src/eval/virtual-docs.js` registers the `extent` hook and intercepts evaluation of `Ref` nodes whose head
is the unshadowed `data`, walking the rule tree itself; every other ref is the evaluation core's, unchanged.

- The extent of a package node is an object of every child's document. An undefined rule contributes
  nothing, a function contributes nothing, a nested package contributes its own extent even when empty
  (`package a.b` alone makes `data.a` equal `{"b": {}}`), and an empty partial set/object contributes its
  empty collection. Rule values come from each kind's own landed evaluator, through the context cache.
- A ground, bound or otherwise evaluated segment dispatches to the child of that key (numbers as written,
  so `p[1]` is not found by `1.0`), or into the base document when no child stands there. An unbound
  variable segment enumerates the keys of the document at that node — at the root, over nested packages,
  and over base and virtual keys alike — binding the variable per key.
- At a node holding rules, the rule set's value is the document and the rest of the ref walks into it; an
  object rule set asked for one ground key answers that key alone, so a conflict on another key raises
  nothing there, while the whole extent raises it.
- The base document under a package merges under the extent, recursively where both sides are objects.
  A base document standing at a rule's own path can only be a `with` replacement (the compiler refuses
  ordinary base data there), and enumeration over such a node runs over the replacement alone.

Not this leaf: a `default` rule standing alone (L008-default) and general ref heads (L018-ref-heads) still
answer as those unlanded leaves do; the public examples needing them (`ex1`, `ex34` for L008; `ex26`,
`ex27` for L018) fail for that reason alone.
