import type { Meta, StoryObj } from "storybook-solidjs-vite";
import type { ResourceSampleV1 } from "@karst/client-runtime/karstbox-bridge";
import type { NodeResourceSampleV1 } from "../project-resources-protocol";

import { ResourcesFooter, ResourcesPanel } from "./resources-panel";
import { appendHistory, type HistoryPoint } from "./resources-model";

const meta = { title: "Helm/Resources" } satisfies Meta;

export default meta;

const NOW = 1_800_000_000_000;
const MEASURED = NOW - 42_000;
const noBridge = { watchResources: () => () => {} };

/** Every `Figure` reason, a value past 75 % of the sample's 4.4 GB heap limit (amber) and `critical` (red). */
const SAMPLE: ResourceSampleV1 = {
  at: NOW - 1_000,
  runtime: "karstbox",
  machine: { pressure: { value: "critical", at: NOW - 1_000 } },
  heapLimitBytes: { value: 4_395_630_592, at: NOW - 1_000 },
  processes: [
    {
      key: "g2:p1",
      kind: "process",
      label: "Service",
      memoryBytes: { value: 94.8e6, at: MEASURED },
    },
    {
      key: "g2:p1.t1",
      kind: "thread",
      label: "Authoring",
      memoryBytes: { value: 3.6e9, at: MEASURED },
    },
    { key: "g2:p6", kind: "process", label: "App server", memoryBytes: { missing: "measuring" } },
    {
      key: "g2:p4",
      kind: "process",
      label: "Type checker",
      memoryBytes: { missing: "not-reported" },
    },
    { key: "page", kind: "page", label: "Page", memoryBytes: { value: 349.8e6, at: MEASURED } },
    { key: "sqlite", kind: "other", label: "SQLite", memoryBytes: { value: 10.6e6, at: MEASURED } },
    { key: "other", kind: "other", label: "Other", memoryBytes: { value: 5.4e6, at: MEASURED } },
  ],
};
const REFUSED: ResourceSampleV1 = {
  ...SAMPLE,
  machine: { pressure: { missing: "unavailable", detail: "NotAllowedError" } },
  heapLimitBytes: { missing: "not-reported" },
  processes: SAMPLE.processes.map((row) => ({
    ...row,
    memoryBytes: { missing: "unavailable", detail: "SecurityError" },
  })),
};
/** Firefox: neither monitor API. */
const UNSUPPORTED: ResourceSampleV1 = {
  ...SAMPLE,
  machine: { pressure: { missing: "unsupported" } },
  heapLimitBytes: { missing: "not-reported" },
  processes: SAMPLE.processes.map((row) => ({ ...row, memoryBytes: { missing: "unsupported" } })),
};
const HISTORY: readonly HistoryPoint[] = Array.from({ length: 300 }, (_, index) => index).reduce<
  HistoryPoint[]
>(
  (history, index) =>
    appendHistory(history, {
      ...SAMPLE,
      at: NOW - (300 - index) * 2_000,
      machine: {
        pressure: {
          // Mostly nominal, a busy spell, then climbing to critical at the end.
          value: (["nominal", "fair", "serious", "critical"] as const)[
            index > 280 ? 3 : index > 250 ? 2 : index > 120 && index < 170 ? 1 : 0
          ]!,
          at: 0,
        },
      },
      processes: [
        {
          key: "page",
          kind: "page",
          label: "Page",
          memoryBytes: { value: 2.6e9 + index * 4e6 + Math.sin(index / 9) * 1.2e8, at: 0 },
        },
      ],
    }),
  [],
);

/** Node: machine CPU and memory, Karst's processes with CPU. */
const NODE: NodeResourceSampleV1 = {
  at: NOW - 1_000,
  runtime: "node",
  machine: {
    logicalCores: 8,
    cpuPercent: { value: 34, at: NOW - 1_000 },
    memory: { value: { usedBytes: 11.2e9, totalBytes: 16e9, source: "linux" }, at: NOW - 1_000 },
  },
  processes: [
    {
      key: "service",
      kind: "process",
      label: "Service",
      memoryBytes: { value: 412e6, at: NOW - 1_000 },
      cpuPercentOfCore: { value: 38, at: NOW - 1_000 },
    },
    {
      key: "authoring",
      kind: "thread",
      label: "Authoring",
      memoryBytes: { value: 286e6, at: NOW - 1_000 },
      busyPercent: { value: 21, at: NOW - 1_000 },
    },
    {
      key: "app-server-1",
      kind: "process",
      label: "App server",
      memoryBytes: { value: 131e6, at: NOW - 1_000 },
      cpuPercentOfCore: { value: 4, at: NOW - 1_000 },
    },
    {
      key: "checker-1",
      kind: "process",
      label: "Type checker",
      memoryBytes: { value: 655e6, at: NOW - 1_000 },
      cpuPercentOfCore: { value: 12, at: NOW - 1_000 },
    },
  ],
};
const NODE_HISTORY: readonly HistoryPoint[] = Array.from({ length: 200 }, (_, index) => ({
  at: NOW - (200 - index) * 2_000,
  cpu: 22 + Math.sin(index / 6) * 9 + (index > 150 ? 12 : 0),
  memory: 1.35e9 + Math.sin(index / 14) * 6e7,
}));

export const Footer: StoryObj = {
  render: () => (
    // Red (critical pressure, memory high), amber (memory high), normal, then stale.
    <div class="flex items-center gap-2 p-4">
      <ResourcesFooter bridge={noBridge} onOpen={() => {}} sample={SAMPLE} now={NOW} />
      <ResourcesFooter
        bridge={noBridge}
        onOpen={() => {}}
        sample={{ ...SAMPLE, machine: { pressure: { value: "fair", at: NOW } } }}
        now={NOW}
      />
      <ResourcesFooter bridge={noBridge} onOpen={() => {}} sample={REFUSED} now={NOW} />
      {/* Stale: the last sample is more than 6 s old. */}
      <ResourcesFooter bridge={noBridge} onOpen={() => {}} sample={SAMPLE} now={NOW + 30_000} />
    </div>
  ),
};

export const Panel: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "36rem" }}>
      <ResourcesPanel
        bridge={noBridge}
        document={document}
        sample={SAMPLE}
        history={HISTORY}
        now={NOW}
      />
    </div>
  ),
};

/** A `tab` sample: each guest's lateness, a silent guest's bound, and rows that run no probe. */
const LATE: ResourceSampleV1 = {
  ...SAMPLE,
  processes: SAMPLE.processes.map((row, index) => ({
    ...row,
    late:
      row.kind === "page" || row.kind === "other"
        ? { missing: "not-reported" as const }
        : [
            { value: { ms: 4, atLeast: false }, at: NOW - 1_500 },
            { value: { ms: 3_050, atLeast: true }, at: NOW - 1_000 },
            { missing: "measuring" as const },
            { value: { ms: 180, atLeast: false }, at: NOW - 1_500 },
          ][index]!,
  })),
};

export const Node: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "36rem" }}>
      <ResourcesPanel
        bridge={noBridge}
        document={document}
        sample={NODE}
        history={NODE_HISTORY}
        now={NOW}
      />
    </div>
  ),
};

export const Lateness: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "36rem" }}>
      <ResourcesPanel bridge={noBridge} document={document} sample={LATE} now={NOW} />
    </div>
  ),
};

export const Unavailable: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "36rem" }}>
      <ResourcesPanel bridge={noBridge} document={document} sample={REFUSED} now={NOW + 30_000} />
    </div>
  ),
};

export const Unsupported: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "36rem" }}>
      <ResourcesPanel bridge={noBridge} document={document} sample={UNSUPPORTED} now={NOW} />
    </div>
  ),
};

export const Waiting: StoryObj = {
  render: () => (
    <div class="w-96" style={{ height: "16rem" }}>
      <ResourcesPanel bridge={noBridge} document={document} />
    </div>
  ),
};
