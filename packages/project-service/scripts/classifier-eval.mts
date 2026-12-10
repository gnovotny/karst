#!/usr/bin/env node
/**
 * Classifier evaluation tooling.
 *
 *   tsx packages/project-service/scripts/classifier-eval.mts extract --out corpus.json [--project <root>] <session.jsonl>...
 *   tsx packages/project-service/scripts/classifier-eval.mts replay --corpus corpus.json --scripts scripts.json [options]
 *   tsx packages/project-service/scripts/classifier-eval.mts replay --corpus corpus.json --live [--provider <id> [--model <id>]] [--project <root>] [options]
 *
 * Replay options: --out report.json, --summary report.md, --case <id> (repeatable), --spell-check.
 *
 * `--live [--provider <id>]` calls the real classifier through Pi with that provider's Pi credential
 * (default `typesafe`; `auth.json` in Pi's agent directory, resolved for `--project` or the current
 * directory, or the provider's environment variable). It is for the human evaluator only: it refuses
 * without a credential and under CI. `--model` names a classifier model in Pi's catalog by its id
 * (default: the provider's default in `CLASSIFIER_MODELS`); a model outside `CLASSIFIER_MODELS` is evaluated
 * under the same request limits before it is listed there.
 */
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import {
  DEFAULT_CLASSIFIER_PROVIDER,
  createClassifierClient,
  defaultClassifierModel,
  isClassifierProvider,
  supportedClassifierModel,
  type ClassifierModelEntry,
} from "@karst/classifier/client";

import { helmConfigurationPaths } from "../src/helm-configuration.js";
import { createPiModelRuntime, piModelsOver } from "../src/pi-service-operations.js";

import { ownClassifierEvalCorpus } from "../test/classifier-eval/corpus.js";
import {
  extractClassifierEvalCases,
  nodeClassifierEvalProjectReader,
} from "../test/classifier-eval/extract.js";
import {
  replayClassifierEvalCorpus,
  summarizeClassifierEvalReport,
  type ClassifierEvalClientFor,
} from "../test/classifier-eval/replay.js";
import {
  ownClassifierEvalScripts,
  scriptedClassifierClient,
} from "../test/classifier-eval/scripted.js";

function usage(message: string): never {
  process.stderr.write(
    `${message}\nUsage: classifier-eval.mts extract --out <file> [--project <root>] <session.jsonl>...\n` +
      "       classifier-eval.mts replay --corpus <file> (--scripts <file> | --live [--provider <id> [--model <id>]] [--project <root>]) [--out <file>] [--summary <file>] [--case <id>]... [--spell-check]\n",
  );
  process.exit(2);
}

function parse(args: readonly string[]) {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--live" || arg === "--spell-check") flags.add(arg);
    else if (arg.startsWith("--")) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) usage(`${arg} needs a value`);
      values.set(arg, [...(values.get(arg) ?? []), value]);
      index += 1;
    } else positional.push(arg);
  }
  return {
    one: (name: string) => values.get(name)?.at(-1),
    all: (name: string) => values.get(name) ?? [],
    flags,
    positional,
  };
}

const [command, ...rest] = process.argv.slice(2);
const args = parse(rest);

if (command === "extract") {
  const out = args.one("--out") ?? usage("extract needs --out");
  if (args.positional.length === 0) usage("extract needs at least one session file");
  const project = args.one("--project");
  const sessions = await Promise.all(
    args.positional.map(async (path) => ({
      name: basename(path),
      text: await readFile(path, "utf8"),
    })),
  );
  const { corpus, skipped } = await extractClassifierEvalCases(
    sessions,
    project === undefined ? undefined : nodeClassifierEvalProjectReader(resolve(project)),
  );
  await writeFile(out, `${JSON.stringify(corpus, null, 2)}\n`);
  const unlabelled = corpus.cases.filter((row) => row.acceptable.length === 0).length;
  const unavailable = corpus.cases.filter((row) => corpus.bases[row.basis]!.app === null).length;
  process.stdout.write(
    `${corpus.cases.length} cases (${unlabelled} unlabelled, ${unavailable} without a rebuildable basis), ${skipped.length} turns skipped\n`,
  );
  for (const row of skipped)
    process.stdout.write(`skipped ${row.session} ${row.entryId}: ${row.reason}\n`);
} else if (command === "replay") {
  const corpusPath = args.one("--corpus") ?? usage("replay needs --corpus");
  const corpus = ownClassifierEvalCorpus(JSON.parse(await readFile(corpusPath, "utf8")));
  const scriptsPath = args.one("--scripts");
  const live = args.flags.has("--live");
  if (live === (scriptsPath !== undefined))
    usage("replay needs exactly one of --scripts or --live");
  let clientFor: ClassifierEvalClientFor;
  let model: string | undefined;
  if (live) {
    if (process.env.CI) usage("--live never runs under CI");
    const provider = args.one("--provider") ?? DEFAULT_CLASSIFIER_PROVIDER;
    const catalogModel = args.one("--model");
    const models = piModelsOver(
      await createPiModelRuntime(
        helmConfigurationPaths(resolve(args.one("--project") ?? "."), process.env),
      ),
    );
    let entry: ClassifierModelEntry;
    if (catalogModel === undefined) {
      if (!isClassifierProvider(provider))
        usage(`--provider ${provider} has no model in CLASSIFIER_MODELS; name one with --model`);
      entry = defaultClassifierModel(provider);
    } else {
      if ((await models.getModelOfType("classifier", provider, catalogModel)) === undefined)
        usage(`Pi's catalog has no classifier ${provider}/${catalogModel}`);
      // A listed model names its pinned request id; any other is asked for by its catalog id. Native hosts call directly.
      entry = supportedClassifierModel(provider, catalogModel) ?? {
        provider,
        catalogModel,
        model: catalogModel,
        nodeEgress: true,
      };
    }
    if ((await models.checkAuth(provider)) === undefined)
      usage(`--live needs a ${provider} credential in Pi; none was found`);
    const client = createClassifierClient({
      selection: () => ({ model: entry, models }),
      egressAvailable: true,
    });
    model = entry.model;
    clientFor = () => ({ client });
  } else {
    const scripts = ownClassifierEvalScripts(JSON.parse(await readFile(scriptsPath!, "utf8")));
    clientFor = (row) => {
      const script = scripts.scripts[row.id];
      return script === undefined ? undefined : scriptedClassifierClient(script);
    };
  }
  const only = args.all("--case");
  const report = await replayClassifierEvalCorpus(corpus, {
    mode: live ? "live" : "scripted",
    clientFor,
    ...(model === undefined ? {} : { model }),
    spellCheck: args.flags.has("--spell-check"),
    ...(only.length === 0 ? {} : { only }),
    onCase: (row) =>
      process.stderr.write(
        `${row.status.padEnd(7)} ${row.id}${row.class === undefined ? "" : ` ${row.class}`}\n`,
      ),
  });
  const out = args.one("--out");
  if (out !== undefined) await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  const summary = summarizeClassifierEvalReport(report);
  const summaryPath = args.one("--summary");
  if (summaryPath !== undefined) await writeFile(summaryPath, summary);
  process.stdout.write(summary);
} else {
  usage(command === undefined ? "missing command" : `unknown command ${command}`);
}
