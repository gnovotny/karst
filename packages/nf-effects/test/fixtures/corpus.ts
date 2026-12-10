/**
 * Conformance corpus — Taskly-flavored, entirely inside the NF v0.1 slice
 * (no async/classes/destructuring).
 *
 * Golden signatures in ../goldens/signatures.json are hand-derived, not
 * generated from the analyzer (tests-as-spec).
 */

export const CORPUS_SOURCE = `
import { CapabilityRoot as ctx } from "effects-test-capability";

let hits = 0;

const canMove = (user, task) => {
  return user.role === "admin" || task.owner === user.id;
};

const notify = (id) => {
  return ctx.email.send({ task: id });
};

const guarded = (user, task) => {
  if (!canMove(user, task)) {
    return null;
  }
  return notify(task);
};

const track = () => {
  hits = hits + 1;
  return hits;
};

const hitsOf = () => {
  return hits;
};

const secretUrl = () => {
  return ctx.env.API_URL;
};
`;
