import { catalogEntries } from "./catalog-entries.gen";
import { catalogComponentExports } from "./catalog-entry";
import {
  PUBLIC_UTILITY_EXPORTS,
  PRIVATE_RUNTIME_EXPORTS,
  type CatalogPublicSurfaceClassification,
} from "./public-surface";

const PUBLIC_COMPONENT_EXPORTS = catalogComponentExports(catalogEntries);
export const CATALOG_PUBLIC_SURFACE: CatalogPublicSurfaceClassification = {
  components: PUBLIC_COMPONENT_EXPORTS,
  utilities: PUBLIC_UTILITY_EXPORTS,
  privateRuntime: PRIVATE_RUNTIME_EXPORTS,
};
