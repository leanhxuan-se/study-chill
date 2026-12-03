import { cp } from "node:fs/promises";

await cp("extension", "dist", { recursive: true });
