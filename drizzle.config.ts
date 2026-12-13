// For `npx drizzle-kit generate`, which writes a new migration to drizzle/
// after a change to the schema.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/server/schema.ts",
  out: "./drizzle",
});
