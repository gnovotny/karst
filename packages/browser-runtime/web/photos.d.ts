export function photoSearchAvailable(): Promise<boolean>;
export function photoRequest(
  operation: "search" | "download",
  body: string,
): Promise<{ readonly status: number; readonly body: string }>;
