import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Mermaid (cevaplardaki ```mermaid diyagramları) yalnızca böyle bir blok görününce yüklenir
// (src/MermaidBlock.jsx). Paket büyük ve onlarca parçadan oluştuğu için ön belleğe (precache)
// ALINMAZ: ilk kullanımda indirilir, çalışma zamanı önbelleğine (CacheFirst) konur ve
// sonrasında internetsiz de çalışır.
const MERMAID_ENTRY = /[\\/]node_modules[\\/]mermaid[\\/]dist[\\/]mermaid\.core\.mjs$/;
// Yalnızca mermaid'in kullandığı paketler: bunları içeren parçalar "mermaid-" önekiyle adlandırılır
const MERMAID_PKGS =
  /[\\/]node_modules[\\/](mermaid|@mermaid-js|cytoscape[^\\/]*|dagre-d3-es|d3(-[^\\/]+)?|khroma|langium|chevrotain|@chevrotain|roughjs|elkjs)[\\/]/;

// generateBundle'da doldurulur, service worker üretilirken (closeBundle) okunur
const lazyOnlyFiles = new Set();

// Yalnızca mermaid giriş parçasından erişilebilen (uygulamanın geri kalanının hiç
// kullanmadığı) parçaları bulur; bunlar precache listesinden çıkarılır.
function lazyMermaidChunks() {
  return {
    name: 'bitig-lazy-mermaid-chunks',
    apply: 'build',
    generateBundle(_, bundle) {
      lazyOnlyFiles.clear();
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      const byFile = new Map(chunks.map((c) => [c.fileName, c]));
      const walk = (starts, stop = new Set()) => {
        const seen = new Set();
        const stack = [...starts];
        while (stack.length) {
          const f = stack.pop();
          if (seen.has(f) || stop.has(f)) continue;
          seen.add(f);
          const c = byFile.get(f);
          if (c) stack.push(...c.imports, ...c.dynamicImports);
        }
        return seen;
      };
      // (facadeModuleId burada boş gelebiliyor; parçanın içerdiği modüllere bakılır)
      const roots = new Set(chunks.filter((c) => c.moduleIds.some((id) => MERMAID_ENTRY.test(id))).map((c) => c.fileName));
      if (!roots.size) {
        this.warn('mermaid giriş parçası bulunamadı; precache dışlaması uygulanmadı');
        return;
      }
      const fromMermaid = walk(roots);
      const fromApp = walk(
        chunks.filter((c) => c.isEntry).map((c) => c.fileName),
        roots
      );
      for (const f of fromMermaid) if (!fromApp.has(f)) lazyOnlyFiles.add(f);
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    lazyMermaidChunks(),
    VitePWA({
      // Güncelleme src/updater.js'te yönetilir: yeni sürüm hazır olunca, yarım kalan
      // bir form yoksa kendiliğinden yüklenir, varsa "Yenile" bildirimi gösterilir.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'bitig-apple-touch.png'],
      manifest: {
        name: 'Bitig',
        short_name: 'Bitig',
        description: 'Farklı yapay zekâ sohbetlerinden çıkan soru-cevapları ders ders tek yerde topla.',
        lang: 'tr',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        background_color: '#17181b',
        theme_color: '#4f5bd5',
        icons: [
          { src: 'bitig-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'bitig-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'bitig-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // İnternetsiz çalışabilmesi için uygulamanın tüm dosyaları önbelleğe alınır
        // (mermaid parçaları hariç, bkz. yukarısı)
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
        // Ada göre değil erişilebilirliğe göre dışlanır: uygulamanın da kullandığı bir parça
        // yanlışlıkla dışarıda kalıp internetsiz kullanımı bozmasın
        manifestTransforms: [
          async (entries) => ({
            manifest: entries.filter((e) => !lazyOnlyFiles.has(e.url.replace(/^(\.?\/)+/, ''))),
            warnings: [],
          }),
        ],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            // Precache'te olmayan, adında hash bulunan uygulama parçaları (mermaid):
            // değişmedikleri için önce önbellekten verilir
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/assets\/[^/]+\.m?js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'bitig-lazy-chunks',
              expiration: { maxEntries: 250, maxAgeSeconds: 60 * 60 * 24 * 120 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: (chunk) =>
          !chunk.name.startsWith('mermaid') && chunk.moduleIds.some((id) => MERMAID_PKGS.test(id))
            ? 'assets/mermaid-[name]-[hash].js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
  server: { port: 5173 },
});
