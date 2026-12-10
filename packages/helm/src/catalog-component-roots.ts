/**
 * The catalog's component roots (`@karst/catalog/component-classes`): the elements a catalog
 * component use becomes, which the Structure view's move planner checks HTML nesting against. It
 * sits outside `panel/` because the UI stylesheet generator reads every catalog import there as
 * components the panel renders, and this table renders none.
 */
export {
  CATALOG_COMPONENT_ROOTS,
  type CatalogComponentRootV1,
} from "@karst/catalog/component-classes";
