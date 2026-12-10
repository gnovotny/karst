import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationItems,
  PaginationNext,
  PaginationPrevious,
} from "./pagination";

const meta = { title: "Catalog/Pagination" } satisfies Meta;

export default meta;

/** The first page (Previous disabled), a middle page with ellipses, and the last page. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      {[1, 6, 12].map((page) => (
        <Pagination
          count={12}
          defaultPage={page}
          aria-label={`Results, page ${page}`}
          itemComponent={(props) => <PaginationItem page={props.page}>{props.page}</PaginationItem>}
          ellipsisComponent={() => <PaginationEllipsis />}
        >
          <PaginationPrevious />
          <PaginationItems />
          <PaginationNext />
        </Pagination>
      ))}
    </div>
  ),
};
