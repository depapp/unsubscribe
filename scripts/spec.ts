import { writeFileSync } from "node:fs";
import { library } from "../src/openui/library";

// The server builds its prompt from this file, so it never imports React components.
const spec = { ...library.toSpec(), schema: library.toJSONSchema() };
writeFileSync(new URL("../src/openui/spec.json", import.meta.url), JSON.stringify(spec, null, 2) + "\n");
console.log(`Wrote spec with ${Object.keys(spec.components).length} components`);
