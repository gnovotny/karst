#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_INSTALLED_PROJECT_PROOF, proveStandaloneDistribution } from "./harness.mjs";

function argumentsFrom(argv) {
  const result = {
    managers: ["pnpm"],
    installedProjectProof: DEFAULT_INSTALLED_PROJECT_PROOF,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--staging") result.staging = argv[++index];
    else if (flag === "--proof-root") result.proofRoot = argv[++index];
    else if (flag === "--managers") {
      const value = argv[++index];
      if (value !== "pnpm" && value !== "npm,pnpm") {
        throw new TypeError("--managers must be pnpm or npm,pnpm");
      }
      result.managers = value.split(",");
    } else if (flag === "--installed-project-proof") {
      const value = argv[++index];
      if (value !== "no-database-server" && value !== "database") {
        throw new TypeError("--installed-project-proof must be no-database-server or database");
      }
      result.installedProjectProof = value;
    } else throw new TypeError(`unknown standalone distribution argument: ${flag}`);
  }
  if (typeof result.staging !== "string" || result.staging === "")
    throw new TypeError("--staging is required");
  if (typeof result.proofRoot !== "string" || result.proofRoot === "")
    throw new TypeError("--proof-root is required");
  return result;
}

const input = argumentsFrom(process.argv.slice(2));
const onStage = (event) => {
  const duration = event.durationMs === undefined ? "" : ` durationMs=${event.durationMs}`;
  const diagnostic =
    event.diagnostic === undefined ? "" : ` diagnostic=${JSON.stringify(event.diagnostic)}`;
  process.stderr.write(`proof-stage: ${event.state} ${event.name}${duration}${diagnostic}\n`);
};

proveStandaloneDistribution({ ...input, onStage })
  .then(async (receipt) => {
    await writeFile(
      join(input.proofRoot, "receipt.json"),
      `${JSON.stringify(receipt, null, 2)}\n`,
      "utf8",
    );
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
  })
  .catch((error) => {
    process.stderr.write(
      `standalone-distribution: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
