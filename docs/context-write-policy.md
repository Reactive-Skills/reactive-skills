# Context write policy

Runtimes advertising `context.write_policy` let a manifest restrict which context values a signal may write.
Without a policy, any accepted signal can rewrite any context value, either through a top-level payload field named in `context_keys` or through `payload.contextUpdates`.
A guard that reads a limit or counter from context then only holds while the agent leaves that value alone (#146).

Both settings are opt-in; manifests that declare neither behave exactly as before.
Require the capability so an older runtime refuses the skill instead of running it without restrictions:

```yaml
runtime_requirements:
  required_capabilities:
    - context.write_policy
```

`reactive-skills-axi validate` warns when a manifest uses either setting without requiring the capability.

## Read-only keys

```yaml
context_keys: [tiers, order, scope]
default_context:
  tiers:
    starter: { states: 4 }
readonly_context_keys: [tiers]
```

A read-only key takes its value from `default_context` only.
A signal that writes it through either path is refused before any guard runs, with a `SIGNAL_REFUSED` ledger record and a reason naming the key.
Starting a run with the key in its initial context (`invoke --payload`) fails before the run is registered.
Context handed down by a parent run or an invoking skill keeps the child's own default for read-only keys; the parent's copy is dropped.

## Declared writes

```yaml
context_writes: declared
states:
  FIT_CHECK:
    transitions:
      FITS:
        target: SCOPE_GATE
        guard: payload.scope.states <= context.tiers[context.order.tier].states
        writes: [scope]
```

With `context_writes: declared`, a signal may write only the keys listed in `writes` on the transition that handles it.
A transition without `writes` writes nothing.
The check runs twice: before guards, against every transition that could handle the signal from the active state, and after a transition is selected, against that transition (or the one whose fallback target fired).
Either failure refuses the signal and restores the prior context.
An unhandled signal stays a silent no-op.

## Writes the policy does not restrict

- `on_enter` and `on_exit` `set_context` assignments, which the manifest authors; validation rejects any that assign a read-only key.
- A runtime action's `record_as` result; validation rejects a read-only `record_as` key.
- `user_feedback` and `user_choice` from human responses; these cannot be read-only.
- Replay of recorded ledgers: runs recorded before a policy was added rehydrate unchanged.

## Validation

Manifest validation rejects:

- a read-only key missing from `context_keys` or `default_context`;
- `writes` entries missing from `context_keys` or marked read-only;
- `writes` declared without `context_writes: declared`, where it would have no effect;
- lifecycle assignments or `record_as` targeting a read-only key.

## Limits

The policy restricts what a signal writes; it does not prove that a value is true.
Counters can be enforced one step at a time: on a single transition declaring `writes: [revisions_used]`, guard `payload.revision_number === context.revisions_used + 1 && payload.contextUpdates.revisions_used === payload.revision_number`.
`contextUpdates` applies after the guard, so the guard compares against the stored count, and no other transition can rewrite it.
Reading run history from guards is tracked separately in #31.
