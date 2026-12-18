// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces
import type { Database } from "$lib/server/db.ts";

declare global {
  namespace App {
    // interface Error {}
    interface Locals {
      db: Database;
      userId?: string; // set when the request carries a valid token
    }
    // interface PageData {}
    // interface Platform {}
  }
}

declare var google: any;

export {};
