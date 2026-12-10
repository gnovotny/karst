# Server-operation durability boundary

`@karst/server-operation` separates the portable value/state model from the
production durability port.

## Durable representation

The journal persists only validated identity fields and canonical encoded
binding/argument/result snapshots. The binding snapshot is the full validated
callable contract, not merely `(callableId, version)`, so accepted work cannot
be retargeted by later catalog churn. It never asks a storage adapter to persist
raw JavaScript values. A trusted host resolves `(callableId, version)` after
restart; the coordinator requires the resolved contract to reproduce the exact
durable binding encoding before it decodes arguments or executes.

## Transaction ownership

Production journal operations are asynchronous. Opening an attempt is durable
before interpreted execution. The adapter then owns a transaction-bound attempt
callback:

1. the adapter opens one local-storage transaction;
2. it invokes the admitted operation with a host-defined transaction context;
3. the coordinator validates and canonically encodes the result;
4. the adapter records the committed fence and encoded result in that same
   transaction; and
5. terminal settlement happens after the transaction commits.

This shape makes a Postgres adapter implementable without pretending that
synchronous JavaScript calls can perform durable I/O. It also prevents a caller
from accidentally committing the domain effect and journal record in separate
transactions.

The Memory adapter implements the same async production port and portable
contract suite. Its optional transaction harness exposes a staged context with
explicit, synchronous `commit`/`rollback` finalizers; the portable suite proves
that staged effects become visible only with the journal commit. The Oracle
differential awaits that real coordinator rather than preserving a second
synchronous execution API.

Those Memory finalizers are an observable test harness, not a production commit
recipe. A Postgres adapter stages both domain writes and the journal fence/result
on one connection and issues exactly one database `COMMIT`; it never commits
domain state first and updates the journal afterward.

## Recovery

A fresh coordinator receives an exact host resolver. For an accepted or
rolled-back record, it resolves immutable callable meaning, decodes the original
arguments, and resumes the same `InvocationId`. A committed record is settled
from its durable encoded result without re-executing the operation. An open
attempt remains fail-closed until rollback is independently confirmed.

Thrown adapter failures and typed `adapter-failure` results are both ambiguous:
the coordinator rereads durable state before deciding whether the requested
transition already happened.

Every fulfilled mutation response is also treated as untrusted adapter data.
The coordinator copies exact own data properties, validates the closed reason
set and operation-specific success value, and maps malformed envelopes to
`adapter-failure` before reconciliation. Durable reads additionally enforce the
complete attempt grammar: replaced fences are rolled back, only the final fence
may be open or committed, and at most one committed fence exists.

That containment is structural, not a Byzantine-storage protocol: a conforming
adapter's well-formed `ok: true` result truthfully reports its own transition.
Thrown, malformed, and explicit `adapter-failure` outcomes are the ambiguous
cases the coordinator reconciles against durable state.

## Trust and transport

Host entry points install the platform Proxy detector and thread it through
argument validation, result validation, decoding, and structural copying.
Detection runs before reflective inspection. Closed decoders accept only the
one canonical byte representation, and every raw port envelope is validated
without allowing reflection or copy exceptions to cross the boundary.

`KST_SERVER_TRANSPORT_UNAVAILABLE` is pre-accept only. Once an identity is durably accepted, every
infrastructure failure and failed terminal uses `KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN`.

## Query lifecycle

`src/query/`, exported as `./query`, owns managed-query contracts, bindings,
shared entries, state, producer generations, refetch, disposal and the change-stream
contract. It builds on the transport codec from the package root and is the only
part of the package that imports another workspace package (`@karst/crypto`).
The root `.` export does not load it.
