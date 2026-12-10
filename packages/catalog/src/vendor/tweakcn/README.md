# tweakcn theme presets

`theme-presets.ts` is a verbatim copy of `utils/theme-presets.ts` from
[jnsahaj/tweakcn](https://github.com/jnsahaj/tweakcn) at
`a3b47b37cba97dd637de517aab52c45ec0f83456`, under the Apache License 2.0 (`LICENSE`, copied from
the same commit). Upstream has no NOTICE file.

It is generator input only: `scripts/gen-catalog-themes.mts` reads its object literal as data and
writes `../../themes/<id>.css` and `../../themes.gen.ts`. The generator also ports, with citations,
tweakcn's defaults (`config/theme.ts`), its preset merge (`utils/theme-preset-helper.ts`), its font
family reader (`utils/fonts/index.ts`) and its shadow scale (`utils/shadows.ts`).

Karst changes, made in the generator and not in this file: five presets are renamed (`twitter` to
`titter`, `supabase` to `soupabase`, `vercel` to `vercool`, `claude` to `clawed`, `t3-chat` to
`tea-tree-chat`), and `spacing` and `letter-spacing` are not carried.

To update: copy the upstream file over this one, change the pin above, and run
`pnpm exec tsx scripts/gen-catalog-themes.mts`.
