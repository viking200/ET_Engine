import { defineConfig } from "vite";

// The API allows CORS for http://localhost:5173 and http://127.0.0.1:5173, plus CARDLEDGER_EXTRA_CORS_ORIGINS (api.py).
// Loopback only unless overridden: VITE_HOST=0.0.0.0, or `npm run dev -- --host 0.0.0.0`.
const host = process.env.VITE_HOST || "127.0.0.1";

export default defineConfig({
  server: { port: 5173, strictPort: true, host },
  preview: { port: 4173, strictPort: true, host },
  build: { target: "es2022" },
  // css.include: vitest otherwise turns every .css import (even ?raw) into "", and transition.test.ts reads style.css.
  test: { environment: "node", include: ["src/**/*.test.ts"], css: { include: [/style\.css/] } },
});
