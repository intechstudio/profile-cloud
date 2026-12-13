// For drizzle-kit: `npm run db:migrate` applies pending migrations to
// DATABASE_URL (read from .env), and `npx drizzle-kit generate` writes a new
// migration to drizzle/ after a change to the schema.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/server/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL! },
});
