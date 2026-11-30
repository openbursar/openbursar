// Local development: create a Demo connection and sync it (no Plaid keys needed).
//   npx tsx --env-file=.env.local scripts/dev-demo.ts
import { demoProvider } from "../lib/providers/demo";
import { db } from "../lib/db";
import { createConnection, syncAll } from "../lib/sync";

const connected = await demoProvider.complete({ config: {}, today: "", baseUrl: "" }, {});
const id = await createConnection("demo", connected);
const results = await syncAll("connect", { connectionId: id });
console.log(JSON.stringify(results, null, 2));
await db().end();
