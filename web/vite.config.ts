import { defineConfig } from "vite";

// The API allows CORS only for http://localhost:5173 and http://127.0.0.1:5173 (see api.py CORS_ORIGINS).
export default defineConfig({
  server: { port: 5173, strictPort: true, host: "127.0.0.1" },
  build: { target: "es2022" },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
