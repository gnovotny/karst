// The Cloudflare build's database (`vite build --mode cloudflare`): the Worker's D1 binding.
import { env } from "cloudflare:workers";
import { connect } from "karst/db/d1";
import { __karstCollectionDatabase as schema } from "../db/schema";

connect(schema, { binding: env.DB, objects: env.DATA });
