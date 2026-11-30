import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Em dev, o Vite serve o front e repassa /api para o painel Go.
//   PANEL_PORT=8080 go run ./cmd/vpnhub-panel   (na raiz)
//   npm run dev                                 (em web/)
const api = process.env.PANEL_DEV_API ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/healthz": { target: api },
    },
  },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
