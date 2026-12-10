# Tailwind/Vite 4.3.2 semantic oracle

Out-of-workspace lock root for the official Tailwind Vite 4.3.2 integration. Production
`@karst/style-engine` must not import `@tailwindcss/vite` or `vite`. The gate compares
versioned semantic CSS with Vite `cssMinify` disabled; optimizer authority stays
`@tailwindcss/node@4.3.2` `optimize()` / Lightning 1.32.0.

Install and gate:

```
pnpm --dir tools/tailwind-vite-oracle install --frozen-lockfile
node tools/tailwind-vite-oracle/gate.mjs --json
```

Do not pass `--ignore-workspace`: pnpm would skip this `pnpm-workspace.yaml` and
`autoInstallPeers` would revert to the inherited `true`.
