import adapter from "@sveltejs/adapter-node";
import sveltePreprocess from "svelte-preprocess";

const config = {
  kit: {
    adapter: adapter(),
  },
  preprocess: sveltePreprocess(),
  files: {
    lib: "src/lib",
  },
};

export default config;
