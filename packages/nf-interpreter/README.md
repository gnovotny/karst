# @karst/nf-interpreter

Qualified NF record preparation, admission and execution. The root preserves the NF record
workflow; `/evaluator` exposes direct evaluation and host helpers. `/instance` and `/shared-instance`
carry host invocation contracts; `/shared-test-controls` is test-only.

Record sources live under `src/record`; evaluator sources live under `src/evaluator`. Both public
surfaces use the same evaluator implementations, error classes, brands and retained registries.
The relaxed interpreter entry is internal and reachable only through host-composed qualified execution.
Production depends on core representation, atlas contracts and hashing; transform is test-only.

The normative contracts are [NF / IR](../../docs/specs/nf-ir.md) §§5–8 and
[unified interpretation](../../docs/specs/execution.md) §§2–4/7.
This package preserves strict injected authority, exact relaxed host bindings, execution ABI,
deterministic metering and corresponding-state update/disposal semantics.
