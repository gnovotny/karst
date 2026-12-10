---
requires: authEnabled
---

# auth — access rules and people

Which rows each person reads and writes, and how the app shows and manages people.

## access rules
People sign in to this app, and a collection's `access` option decides which of its rows each caller reads and writes. A
rule binds every `karst/db` collection operation in application code: server functions, HTTP handlers, catalog
templates, and the relations a read reaches through `select`,
`where`, `labels` and `rollups`. A `where` that reads `currentUser()` binds only its own query, so put who-may-see-what
in the rule and keep such a filter for views like "my tasks" over rows the rule already allows. A collection with no
`access` is open to every caller, signed out included; the project facts name those collections. Native `drizzle`
queries and the data tools (`data_find`,
`data_create`, ...) do not take rules, and `data_create` stamps no owner, so under `read: "owner"` a row it adds is read
by nobody until the application sets its owner.

`access` names a rule per operation: `read`, `create`, `update` and `remove`, with `write` for whichever of the last
three it does not name. An operation with no rule is `"none"`, so always name
`read`.

| Rule | Passes for |
|---|---|
| `"public"` | everyone, signed out included |
| `"authenticated"` | any signed-in account |
| `"none"` | nobody |
| `"owner"` | the account whose id the row's `ownerField` holds |
| `{ role: "manager" }`, `{ role: ["manager", "admin"] }` | an account holding a listed role |
| `{ field: "assignee", equals: "$userId" }` | rows whose text field holds the caller's id |
| `{ field: "status", equals: "published" }` | rows whose field holds the literal |
| `{ path: "team.members.user", contains: "$userId" }` | rows whose relation path reaches the caller's id |
| `{ any: [...] }`, `{ all: [...] }` | any, or all, of the listed rules |

`"$userId"` is the caller's account id, which is text: compare it to a text field. A literal has its field's type. A
`path` follows relationship and join fields for at most 3 hops, ends on a text field, and reaches each collection once,
the rule's own included. So a `membership` row can't read
`{ path: "team.members.user", contains: "$userId" }`: the path returns to `membership` and refuses KST_COLLECTION_ACCESS_INVALID
`path-revisits-collection`. Give it `"authenticated"`, so every account sees who is in which team, or
`{ field: "user", equals: "$userId" }`, so each person sees their own memberships.

`ownerField` names an optional text field with no default. A signed-in caller's `create` stamps their id there, so leave
it out of create data: a signed-out create leaves it empty, and a value other than the caller's id refuses KST_OWNER_FIELD_DENIED, as
does any value for it in an update, for an account below author. `fields` gives a stored field its own rules, by
`create`, `update` and `write`, and these look at the caller only: `"authenticated"`, `"none"`, a role, `any` or `all`.
A relationship's stored field is `<name>Id`.

`author` and `admin` are always roles, and an admin also holds `author`. Every other role must be listed in `auth.roles`
in `karst.config.json`, which an admin sets in Studio Settings and which takes effect at restart; an admin grants roles to
accounts in Studio's Accounts section. You have no tool for either. A save whose rule names an unlisted role refuses
KST_COLLECTION_ACCESS_INVALID `unknown-role`, so ask the user to add the role and restart before you save that rule.

A team task tracker: a team's lead and members read it, its members read and add its tasks, and a task's owner removes
it. Creating a team stamps its creator as lead, who then adds the members:

```tsx
// file: src/server/team.ts
import {collection} from "karst/db";

export const Team = collection("team", {
  name: {type: "text", required: true},
  lead: {type: "text"},
  members: {type: "join", collection: "membership", on: "team"},
}, {
  title: "name", access: {
    ownerField: "lead",
    read: {any: ["owner", {path: "members.user", contains: "$userId"}]},
    create: "authenticated",
    write: "owner",
  }
});
export const Membership = collection("membership", {
  team: {type: "relationship", collection: "team", required: true},
  user: {type: "text", required: true},
}, {
  access: {
    read: "authenticated",
    create: {path: "team.lead", contains: "$userId"},
    update: "none",
    remove: {path: "team.lead", contains: "$userId"},
  }
});
export const TeamTask = collection("teamTask", {
  title: {type: "text", required: true},
  team: {type: "relationship", collection: "team", required: true},
  ownerId: {type: "text"},
  done: {type: "boolean", required: true, default: false},
}, {
  access: {
    ownerField: "ownerId",
    read: {path: "team.members.user", contains: "$userId"},
    create: {path: "team.members.user", contains: "$userId"},
    update: {path: "team.members.user", contains: "$userId"},
    remove: "owner",
    fields: {teamId: {update: "none"}},
  }
});
// file: src/team-operations.tsx
import {create, find} from "karst/db";
import {currentUser} from "karst/auth";

export async function createTeam(name: string): Promise<string | null> {
  "use server";
  const me = currentUser();
  if (me === null) return null;
  const team = await create({collection: "team", data: {name}});
  await create({collection: "membership", data: {teamId: team.id, user: me.id}});
  return team.id;
}

export async function listTeamTasks(teamId: string) {
  "use server";
  return find({
    collection: "teamTask", where: {teamId: {equals: teamId}},
    select: {id: true, title: true, done: true, ownerId: true}, limit: null
  });
}

export async function addTeamTask(teamId: string, title: string): Promise<boolean> {
  "use server";
  await create({collection: "teamTask", data: {teamId, title}});
  return true;
}
```

A row a rule hides is absent for that caller: `find` and `count` skip it, `findById` and `findOne`
return `null`, a hidden to-one relation reads `null` and a hidden to-many row is left out. A write that a rule stops
changes nothing and throws:

| Code | The write |
|---|---|
| KST_WRITE_TARGET_STALE | `update` or `remove` of a row the caller can't read or write, the same answer as a missing row |
| KST_ACCESS_RULE_DENIED | `create` or `update` would leave a row its rule refuses, such as a task in a team the caller is not in, or a signed-out create under `"authenticated"` |
| KST_FIELD_ACCESS_DENIED | names a field whose `fields` rule refuses the caller |
| KST_OWNER_FIELD_DENIED | sets `ownerField` to a value the caller may not set |

To act for no user, such as a webhook, run the work in `asSystem(fn)` from `karst/auth`. Collection rules are off until
`fn` settles; writes still validate and record changes. A callback `fn` keeps, and any code after it, reads under the
caller's rules again. It refuses KST_AS_SYSTEM_REFUSED in a
`"use strict-profile"` module.

```tsx
import {asSystem} from "karst/auth";
import {create} from "karst/db";

export async function recordPayment(amount: number) {
  "use server";
  return asSystem(() => create({collection: "payment", data: {amount}}));
}
```

## people
`currentUser()` from `karst/auth` is synchronous. It returns the signed-in caller as
`{ id, name, email }`, or `null` signed out. `id` is the only stable reference to a person: store it, and compare it, as
`"$userId"` rules do. `name` is what the person typed when the account was made, or their sign-in provider's name, and
`""` when they left it blank. Without mail set up, nothing proves an email: it is whatever its holder typed, a label
that proves nothing about who they are. No route changes a name or an email later.

Server code sees only its caller. To show other people, such as a task's owner or a team's members, the app keeps a
profile row per account, which it stamps itself: a collection with a `unique` text
`ownerField` and a display name stamped as `name || email`, under `read: "authenticated"`. Every signed-in account can
read every profile, so the profile of a person who left their name blank shows their email to every account; the sign-up
form's Name field tells people so. Rows anyone may read, such as comments, store `name` alone and never fall back to the
email.

Stamp the profile when a page, here `/`, loads for a signed-in user: invited people and those who sign in with a
provider arrive by redirect, so no app code runs at sign-in itself. The stamp must be idempotent, because two tabs can
load at once and there is no upsert: find the caller's row, create it when it is missing, and read a KST_UNIQUE_FIELD_CONFLICT on that
create as a row another load made first.

```tsx
// file: src/server/profile.ts
import {collection} from "karst/db";

export const Profile = collection("profile", {
  user: {type: "text", unique: true},
  name: {type: "text", required: true},
}, {
  access: {
    ownerField: "user",
    read: "authenticated",
    create: "authenticated",
    write: "none",
  }
});
// file: src/people.tsx
import {create, find, findOne} from "karst/db";
import {currentUser} from "karst/auth";

export async function stampProfile(): Promise<boolean> {
  "use server";
  const me = currentUser();
  if (me === null) return false;
  const mine = await findOne({
    collection: "profile", where: {user: {equals: me.id}},
    select: {id: true}
  });
  if (mine !== null) return true;
  try {
    await create({collection: "profile", data: {name: me.name || me.email}});
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code !== "KST_UNIQUE_FIELD_CONFLICT") throw error;
  }
  return true;
}

export async function listPeople() {
  "use server";
  return find({
    collection: "profile", select: {user: true, name: true},
    sort: [{name: "asc"}], limit: null
  });
}

// file: src/routes/index.tsx
import {onSettled} from "solid-js";
import {stampProfile} from "../people";

export default function Home() {
  onSettled(() => {
    void stampProfile();
  });
  return <main>Team tracker</main>;
}
```

Adding someone to a team picks from `listPeople()` and stores the chosen row's `user`, so a person appears there only
after they have loaded the app signed in once. Two people can type the same name, so the name alone does not tell them
apart. A new account comes from an invite, which only a platform admin can make (catalog `InviteMember` shows nothing to
anyone else), or from signing up when
`authSignup=open`, and only an admin grants app roles, in Studio. So a team lead below admin can add only people who already
have a profile.
