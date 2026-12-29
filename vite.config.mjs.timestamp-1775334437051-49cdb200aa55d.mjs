// vite.config.mjs
import { defineConfig } from "file:///C:/laragon/www/FreeShow/node_modules/vite/dist/node/index.js";
import { svelte } from "file:///C:/laragon/www/FreeShow/node_modules/@sveltejs/vite-plugin-svelte/src/index.js";
import sveltePreprocess from "file:///C:/laragon/www/FreeShow/node_modules/svelte-preprocess/dist/index.js";
var production = process.env.NODE_ENV === "production";
var vite_config_default = defineConfig({
  plugins: [
    svelte({
      preprocess: sveltePreprocess({
        typescript: {
          tsconfigFile: "config/typescript/tsconfig.svelte.json"
        }
      }),
      compilerOptions: {
        dev: !production
      },
      onwarn: (warning, handler) => {
        if (warning.code.startsWith("a11y-"))
          return;
        handler(warning);
      }
    })
  ],
  root: production ? "." : "public",
  publicDir: false,
  build: production ? {
    lib: {
      entry: "src/frontend/main.ts",
      name: "freeshow",
      formats: ["iife"],
      fileName: () => "bundle.js"
    },
    outDir: "public/build",
    emptyOutDir: false,
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name.endsWith(".css")) {
            return "bundle.css";
          }
          return assetInfo.name;
        }
      }
    }
  } : {
    outDir: "../dist",
    rollupOptions: {
      input: "index.html"
    }
  },
  server: {
    port: 3e3,
    host: "127.0.0.1",
    strictPort: true,
    middlewareMode: false
  },
  resolve: {
    dedupe: ["svelte"],
    ...!production && { alias: { "/src": "../src" } }
  }
});
export {
  vite_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidml0ZS5jb25maWcubWpzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSA9IFwiQzpcXFxcbGFyYWdvblxcXFx3d3dcXFxcRnJlZVNob3dcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUgPSBcIkM6XFxcXGxhcmFnb25cXFxcd3d3XFxcXEZyZWVTaG93XFxcXHZpdGUuY29uZmlnLm1qc1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwgPSBcImZpbGU6Ly8vQzovbGFyYWdvbi93d3cvRnJlZVNob3cvdml0ZS5jb25maWcubWpzXCI7aW1wb3J0IHsgZGVmaW5lQ29uZmlnIH0gZnJvbSBcInZpdGVcIlxyXG5pbXBvcnQgeyBzdmVsdGUgfSBmcm9tIFwiQHN2ZWx0ZWpzL3ZpdGUtcGx1Z2luLXN2ZWx0ZVwiXHJcbmltcG9ydCBzdmVsdGVQcmVwcm9jZXNzIGZyb20gXCJzdmVsdGUtcHJlcHJvY2Vzc1wiXHJcblxyXG5jb25zdCBwcm9kdWN0aW9uID0gcHJvY2Vzcy5lbnYuTk9ERV9FTlYgPT09IFwicHJvZHVjdGlvblwiXHJcblxyXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb25maWcoe1xyXG4gICAgcGx1Z2luczogW1xyXG4gICAgICAgIHN2ZWx0ZSh7XHJcbiAgICAgICAgICAgIHByZXByb2Nlc3M6IHN2ZWx0ZVByZXByb2Nlc3Moe1xyXG4gICAgICAgICAgICAgICAgdHlwZXNjcmlwdDoge1xyXG4gICAgICAgICAgICAgICAgICAgIHRzY29uZmlnRmlsZTogXCJjb25maWcvdHlwZXNjcmlwdC90c2NvbmZpZy5zdmVsdGUuanNvblwiXHJcbiAgICAgICAgICAgICAgICB9XHJcbiAgICAgICAgICAgIH0pLFxyXG4gICAgICAgICAgICBjb21waWxlck9wdGlvbnM6IHtcclxuICAgICAgICAgICAgICAgIGRldjogIXByb2R1Y3Rpb25cclxuICAgICAgICAgICAgfSxcclxuICAgICAgICAgICAgb253YXJuOiAod2FybmluZywgaGFuZGxlcikgPT4ge1xyXG4gICAgICAgICAgICAgICAgLy8gZGlzYWJsZSBBMTF5IHdhcm5pbmdzXHJcbiAgICAgICAgICAgICAgICBpZiAod2FybmluZy5jb2RlLnN0YXJ0c1dpdGgoXCJhMTF5LVwiKSkgcmV0dXJuXHJcbiAgICAgICAgICAgICAgICBoYW5kbGVyKHdhcm5pbmcpXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICB9KVxyXG4gICAgXSxcclxuICAgIHJvb3Q6IHByb2R1Y3Rpb24gPyBcIi5cIiA6IFwicHVibGljXCIsXHJcbiAgICBwdWJsaWNEaXI6IGZhbHNlLFxyXG4gICAgYnVpbGQ6IHByb2R1Y3Rpb25cclxuICAgICAgICA/IHtcclxuICAgICAgICAgICAgICBsaWI6IHtcclxuICAgICAgICAgICAgICAgICAgZW50cnk6IFwic3JjL2Zyb250ZW5kL21haW4udHNcIixcclxuICAgICAgICAgICAgICAgICAgbmFtZTogXCJmcmVlc2hvd1wiLFxyXG4gICAgICAgICAgICAgICAgICBmb3JtYXRzOiBbXCJpaWZlXCJdLFxyXG4gICAgICAgICAgICAgICAgICBmaWxlTmFtZTogKCkgPT4gXCJidW5kbGUuanNcIlxyXG4gICAgICAgICAgICAgIH0sXHJcbiAgICAgICAgICAgICAgb3V0RGlyOiBcInB1YmxpYy9idWlsZFwiLFxyXG4gICAgICAgICAgICAgIGVtcHR5T3V0RGlyOiBmYWxzZSxcclxuICAgICAgICAgICAgICByb2xsdXBPcHRpb25zOiB7XHJcbiAgICAgICAgICAgICAgICAgIG91dHB1dDoge1xyXG4gICAgICAgICAgICAgICAgICAgICAgYXNzZXRGaWxlTmFtZXM6IChhc3NldEluZm8pID0+IHtcclxuICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoYXNzZXRJbmZvLm5hbWUuZW5kc1dpdGgoXCIuY3NzXCIpKSB7XHJcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiBcImJ1bmRsZS5jc3NcIlxyXG4gICAgICAgICAgICAgICAgICAgICAgICAgIH1cclxuICAgICAgICAgICAgICAgICAgICAgICAgICByZXR1cm4gYXNzZXRJbmZvLm5hbWVcclxuICAgICAgICAgICAgICAgICAgICAgIH1cclxuICAgICAgICAgICAgICAgICAgfVxyXG4gICAgICAgICAgICAgIH1cclxuICAgICAgICAgIH1cclxuICAgICAgICA6IHtcclxuICAgICAgICAgICAgICBvdXREaXI6IFwiLi4vZGlzdFwiLFxyXG4gICAgICAgICAgICAgIHJvbGx1cE9wdGlvbnM6IHtcclxuICAgICAgICAgICAgICAgICAgaW5wdXQ6IFwiaW5kZXguaHRtbFwiXHJcbiAgICAgICAgICAgICAgfVxyXG4gICAgICAgICAgfSxcclxuICAgIHNlcnZlcjoge1xyXG4gICAgICAgIHBvcnQ6IDMwMDAsXHJcbiAgICAgICAgaG9zdDogXCIxMjcuMC4wLjFcIixcclxuICAgICAgICBzdHJpY3RQb3J0OiB0cnVlLFxyXG4gICAgICAgIG1pZGRsZXdhcmVNb2RlOiBmYWxzZVxyXG4gICAgfSxcclxuICAgIHJlc29sdmU6IHtcclxuICAgICAgICBkZWR1cGU6IFtcInN2ZWx0ZVwiXSxcclxuICAgICAgICAuLi4oIXByb2R1Y3Rpb24gJiYgeyBhbGlhczogeyBcIi9zcmNcIjogXCIuLi9zcmNcIiB9IH0pXHJcbiAgICB9XHJcbn0pXHJcbiJdLAogICJtYXBwaW5ncyI6ICI7QUFBaVEsU0FBUyxvQkFBb0I7QUFDOVIsU0FBUyxjQUFjO0FBQ3ZCLE9BQU8sc0JBQXNCO0FBRTdCLElBQU0sYUFBYSxRQUFRLElBQUksYUFBYTtBQUU1QyxJQUFPLHNCQUFRLGFBQWE7QUFBQSxFQUN4QixTQUFTO0FBQUEsSUFDTCxPQUFPO0FBQUEsTUFDSCxZQUFZLGlCQUFpQjtBQUFBLFFBQ3pCLFlBQVk7QUFBQSxVQUNSLGNBQWM7QUFBQSxRQUNsQjtBQUFBLE1BQ0osQ0FBQztBQUFBLE1BQ0QsaUJBQWlCO0FBQUEsUUFDYixLQUFLLENBQUM7QUFBQSxNQUNWO0FBQUEsTUFDQSxRQUFRLENBQUMsU0FBUyxZQUFZO0FBRTFCLFlBQUksUUFBUSxLQUFLLFdBQVcsT0FBTztBQUFHO0FBQ3RDLGdCQUFRLE9BQU87QUFBQSxNQUNuQjtBQUFBLElBQ0osQ0FBQztBQUFBLEVBQ0w7QUFBQSxFQUNBLE1BQU0sYUFBYSxNQUFNO0FBQUEsRUFDekIsV0FBVztBQUFBLEVBQ1gsT0FBTyxhQUNEO0FBQUEsSUFDSSxLQUFLO0FBQUEsTUFDRCxPQUFPO0FBQUEsTUFDUCxNQUFNO0FBQUEsTUFDTixTQUFTLENBQUMsTUFBTTtBQUFBLE1BQ2hCLFVBQVUsTUFBTTtBQUFBLElBQ3BCO0FBQUEsSUFDQSxRQUFRO0FBQUEsSUFDUixhQUFhO0FBQUEsSUFDYixlQUFlO0FBQUEsTUFDWCxRQUFRO0FBQUEsUUFDSixnQkFBZ0IsQ0FBQyxjQUFjO0FBQzNCLGNBQUksVUFBVSxLQUFLLFNBQVMsTUFBTSxHQUFHO0FBQ2pDLG1CQUFPO0FBQUEsVUFDWDtBQUNBLGlCQUFPLFVBQVU7QUFBQSxRQUNyQjtBQUFBLE1BQ0o7QUFBQSxJQUNKO0FBQUEsRUFDSixJQUNBO0FBQUEsSUFDSSxRQUFRO0FBQUEsSUFDUixlQUFlO0FBQUEsTUFDWCxPQUFPO0FBQUEsSUFDWDtBQUFBLEVBQ0o7QUFBQSxFQUNOLFFBQVE7QUFBQSxJQUNKLE1BQU07QUFBQSxJQUNOLE1BQU07QUFBQSxJQUNOLFlBQVk7QUFBQSxJQUNaLGdCQUFnQjtBQUFBLEVBQ3BCO0FBQUEsRUFDQSxTQUFTO0FBQUEsSUFDTCxRQUFRLENBQUMsUUFBUTtBQUFBLElBQ2pCLEdBQUksQ0FBQyxjQUFjLEVBQUUsT0FBTyxFQUFFLFFBQVEsU0FBUyxFQUFFO0FBQUEsRUFDckQ7QUFDSixDQUFDOyIsCiAgIm5hbWVzIjogW10KfQo=
