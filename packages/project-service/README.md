# @karst/project-service

Private composition package bundled into the standalone `karst` distribution. It is not a
project-authored interface or compatibility surface.

One foreground service owns the validated project root, mutation lease, accepted Session, ordinary
source synchronization, accepted publication, local-process lifecycle, durable browser promotion,
control socket and agent MCP socket. These remain separate authorities: accepting a revision does
not by itself claim that source was installed or that an application is active or served.

Use the service through the generated project's exact local executable:

```sh
./node_modules/.bin/karst start
./node_modules/.bin/karst inspect
./node_modules/.bin/karst agent
```

`start` is foreground-owned. `agent` is a client of the existing service and cannot create a private
service topology. The current profile is source-only local development: it does not start Docker,
Postgres or PGlite.
