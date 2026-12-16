import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: { DATABASE_URL: process.env.DATABASE_URL || "postgres://postgres@127.0.0.1:54329/ct_sonnet_medium_simple" },
  },
});
