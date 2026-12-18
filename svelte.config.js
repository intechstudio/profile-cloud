import adapter from "@sveltejs/adapter-node";
import sveltePreprocess from "svelte-preprocess";

const config = {
  kit: {
    adapter: adapter(),
    // `npm run check` covers the end-to-end suite too.
    typescript: {
      config(config) {
        config.include.push("../e2e/**/*.ts", "../playwright.config.ts");
      },
    },
  },
  preprocess: sveltePreprocess(),
  files: {
    lib: "src/lib",
  },
};

export default config;
