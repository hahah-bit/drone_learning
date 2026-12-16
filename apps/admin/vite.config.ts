import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/admin/",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.INTERNAL_API_URL || "http://127.0.0.1:8000",
        changeOrigin: false,
      },
    },
  },
});
