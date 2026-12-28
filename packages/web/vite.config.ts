import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { fileURLToPath } from "url";
import { dirname } from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { VitePWA } from 'vite-plugin-pwa';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Vite 8 (Rolldown) no longer accepts the object form of manualChunks
const VENDOR_CHUNKS: Record<string, string[]> = {
  // Vendor libraries
  'vendor-react': ['react', 'react-dom'],
  'vendor-router': ['wouter'],
  'vendor-query': ['@tanstack/react-query'],
  'vendor-forms': ['react-hook-form', '@hookform/resolvers', 'zod'],
  'vendor-ui': ['@radix-ui/react-dialog', '@radix-ui/react-dropdown-menu', '@radix-ui/react-tabs'],

  // Chart.js and related
  'vendor-charts': ['chart.js', 'react-chartjs-2', 'chartjs-plugin-annotation'],

  // Heavy utilities
  'vendor-utils': ['date-fns', 'lucide-react'],

  // Large specific modules
  'html2canvas': ['html2canvas-pro'],
  'purify': ['dompurify']
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),
    VitePWA({
      registerType: 'autoUpdate',
      // Use injectManifest for custom service worker with push support
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      includeAssets: ['icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'AthleteMetrics',
        short_name: 'AthleteMetrics',
        description: 'Athletic performance tracking and analytics platform for coaches and organizations',
        theme_color: '#3b82f6',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          // Maskable PNG icons for Android (glyph kept inside the safe zone)
          {
            src: 'icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
      },
      devOptions: {
        enabled: true,
        type: 'module'
      }
    }),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@shared": path.resolve(__dirname, "..", "shared"),
      "@assets": path.resolve(__dirname, "..", "..", "attached_assets"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "..", "..", "dist", "public"),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        manualChunks(id: string) {
          return Object.keys(VENDOR_CHUNKS).find((name) =>
            VENDOR_CHUNKS[name].some((pkg) => id.includes(`/node_modules/${pkg}/`)),
          );
        },
        // Optimize chunk file names
        chunkFileNames: (chunkInfo) => {
          const facadeModuleId = chunkInfo.facadeModuleId ? chunkInfo.facadeModuleId.split('/').pop() : 'chunk';
          return `assets/[name]-[hash].js`;
        },
      },
    },
    // Optimize bundle size
    chunkSizeWarningLimit: 1000,
    // Enable tree shaking
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: process.env.NODE_ENV === 'production',  // Drop console logs in production only
        drop_debugger: true,
      },
    },
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
