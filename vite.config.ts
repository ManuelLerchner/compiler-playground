import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // `build` matches the output directory the deploy repo uses for the other apps
  build: { outDir: "build", chunkSizeWarningLimit: 1200 },
  test: { include: ["tests/**/*.test.ts"] },
});
