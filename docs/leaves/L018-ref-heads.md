# L018-ref-heads

General ref heads: `p.q[x].r := v`, `a.b contains x`, variables anywhere in a head.
Registers rule kind `ref` (`src/lang/ref-heads.js`, merge tree in `src/lang/ref-heads/merge.js`).

## Semantics

The rule set sits at the head's ground prefix. Its value merges every contribution under that
prefix into one tree:

- each rule of the set, per body environment, evaluates its remaining head segments in order
  (threading bindings, so a segment may be a variable, a ref such as `input.x`, a call, or any
  other term, and may take several values), then its leaf: the value term (`true` when there is
  none), or the `contains` element as a set leaf;
- each rule-tree child below the prefix contributes its own document the same way (ground
  complete/set/object rules, and nested general ref rule sets), so `p.a.r := 0` merges with a
  generated `a.r`, and a ground `p.b contains "foo"` unions into a generated set at `b`.

Merge rules at one path: branches merge key by key; a leaf value is atomic (an equal value is
fine, a different value, a set leaf, a branch, or any definition inside it is
`eval_conflict_error: object keys must be unique`); set leaves union. A set leaf meeting a leaf
value or a branch conflicts. No contribution at all (every body, segment or value undefined)
is the empty object. A builtin error inside a rule is set aside unless strict, as in the
complete/set/object leaves; a rule reading its own rule set is `rego_recursion_error`.

## Wiring

No core file changes. An intercept on `Ref` evaluation wraps the context cache (as the object
leaf does from its Ref evaluator) so a rule set holding a general ref rule is computed here,
and walks `data` refs itself in programs that hold such a rule, so deep and iterating queries
read the merged value. Programs without a general ref rule keep the core walk untouched.

## Known gaps outside this leaf

- Keyword ref heads the parser core cannot yet read (`default.foo contains …`, `else.foo …`
  after another rule, `every.foo`/`some.foo`/`not.foo` in a body, `true.foo`/`false.foo`/
  `null.foo` in a body, `import.foo …`, and a following rule starting `if.`/`in.` being read
  as the previous rule's `if`/infix) fail with `rego_parse_error`. That is L003-parser's
  "keywords as ref segments"; 11 of the 32 public examples are of this form.
- Base data under a general ref rule's path is L020-base-virtual's merge; the modules stage
  currently refuses it at compile time.
- A head segment ref binding a variable the value uses (`p[keys[i]].r := i`) is refused as
  unsafe by the modules stage's safety check.
