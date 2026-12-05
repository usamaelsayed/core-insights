import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The front end lives in web/ and is built to web/dist, which the Worker serves
// as static assets. In dev, /api is proxied to `wrangler dev`.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8799" } },
});
