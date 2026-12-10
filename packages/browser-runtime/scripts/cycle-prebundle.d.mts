export interface BrowserEsmCycle {
  package: string;
  root: string;
  files: string[];
}

export interface CollapsedSignalsPackage {
  package: string;
  version: string;
  outputs: number;
}

export interface PiBundleBytes {
  before: number;
  after: number;
}

export function rebundleBrowserPi(pi: string): Promise<PiBundleBytes>;
export function adoptBrowserPiBundle(pi: string, from: string): Promise<void>;
export function reachableEsmCycles(
  nodeModulesRoot: string,
  only?: Iterable<string>,
): Promise<BrowserEsmCycle[]>;
export function prebundleSignals(nodeModulesRoot: string): Promise<CollapsedSignalsPackage>;
export function prepareBrowserStarterModules(
  nodeModulesRoot: string,
  options?: { requireSignals?: boolean; rebundlePi?: boolean; piBundleFrom?: string },
): Promise<{
  collapsed: CollapsedSignalsPackage[];
  cyclesBefore: number;
  cyclesAfter: number;
}>;
