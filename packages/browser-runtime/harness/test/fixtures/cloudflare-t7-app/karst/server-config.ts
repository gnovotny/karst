import { configureServerFunctionsServer } from "@solidjs/web/server-functions/server";
import { wrapServerFunctionInvocation } from "karst/db/sqlite";

configureServerFunctionsServer({ wrapInvocation: wrapServerFunctionInvocation });
