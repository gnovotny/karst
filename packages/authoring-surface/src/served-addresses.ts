/** The served spelling of authored site addresses. */
import {
  formatAuthoredSiteHandle,
  validateAuthoredSiteAddress,
  type AuthoredSiteAddress,
} from "@karst/atlas";

function addressObject(value: object): AuthoredSiteAddress | undefined {
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes("rosterId") || !keys.includes("ref")) return undefined;
  try {
    return validateAuthoredSiteAddress(value);
  } catch {
    return undefined;
  }
}

/**
 * A tool result with every authored site address, wherever it appears,
 * spelled as its handle. An address without a handle spelling keeps its
 * object form, which every address input also accepts.
 */
export function servedAddressesV1(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(servedAddressesV1);
  if (value === null || typeof value !== "object") return value;
  const address = addressObject(value);
  if (address !== undefined) {
    try {
      return formatAuthoredSiteHandle(address);
    } catch {
      return address;
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, servedAddressesV1(item)]),
  );
}
