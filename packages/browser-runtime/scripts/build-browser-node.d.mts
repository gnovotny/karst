export declare const BROWSER_NODE_OUTPUTS: readonly string[];

export declare function browserNodeInputs(packageRoot?: string): Promise<string[]>;

export declare function buildBrowserNode(options?: {
  packageRoot?: string;
  output?: string;
  sourceCache?: string;
}): Promise<void>;

export declare function browserNodeNotices(
  packageRoot: string,
  nodeRoot: string,
  nodeVersion: string,
  bundledModules: readonly string[],
): Promise<string>;
