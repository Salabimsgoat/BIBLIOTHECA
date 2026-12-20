import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Base relativa por padrão: o build funciona tanto em localhost:5173
// quanto no subpath do GitHub Pages (usuario.github.io/bibliotheca/),
// sem precisar saber o nome do repositório. Para um domínio próprio ou
// um subpath fixo, defina VITE_BASE_PATH (ex.: "/bibliotheca/").
export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
});
