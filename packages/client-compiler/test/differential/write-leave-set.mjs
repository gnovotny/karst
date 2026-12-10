// Human-only regeneration of leave-set.json.
//   node packages/client-compiler/test/differential/write-leave-set.mjs
//
// gate.mjs, leftover.mjs, and differential.gate.test.ts never write this pin.
// Run this after a legitimate fixture change (new step, extra row, different
// component) whose leaveSet mismatch printed added/removed keys.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { runGate } from "./gate.mjs";
import { HERE } from "./paths.mjs";

const PIN = path.join(HERE, "leave-set.json");

function arm(h, name) {
  const ls = h?.leaveSet;
  if (typeof ls?.drop !== "number" || !Array.isArray(ls.keys) || ls.keys.length !== ls.drop) {
    throw new Error(
      `${name} has no set fingerprint (drop=${ls?.drop} keys=${ls?.keys?.length} reason=${ls?.reason})`,
    );
  }
  return {
    drop: ls.drop,
    kinds: ls.kinds,
    keys: [...ls.keys].sort(),
  };
}

const { result } = await runGate();
const pin = {
  kind: "set",
  stock: {
    show: arm(result.leftoverHeuristics.showStock, "showStock"),
    for: arm(result.leftoverHeuristics.forStock, "forStock"),
  },
  client: {
    show: arm(result.leftoverHeuristics.showClient, "showClient"),
    for: arm(result.leftoverHeuristics.forClient, "forClient"),
  },
};
writeFileSync(PIN, `${JSON.stringify(pin, null, 2)}\n`);
process.stdout.write(`wrote ${PIN}\n`);
process.stdout.write(
  `drops ${pin.stock.show.drop}/${pin.client.show.drop}/${pin.stock.for.drop}/${pin.client.for.drop} ` +
    `keys ${pin.stock.show.keys.length}/${pin.client.show.keys.length}/${pin.stock.for.keys.length}/${pin.client.for.keys.length}\n`,
);
