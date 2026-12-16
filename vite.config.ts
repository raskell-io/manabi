import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { SvelteKitPWA } from '@vite-pwa/sveltekit';
import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Build stamp for the About page: package version, commit and date.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
function commit(): string {
	try {
		return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
	} catch {
		return 'dev';
	}
}

export default defineConfig({
	define: {
		__APP_VERSION__: JSON.stringify(pkg.version),
		__BUILD_COMMIT__: JSON.stringify(commit()),
		__BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10))
	},
	plugins: [
		wasm(),
		topLevelAwait(),
		tailwindcss(),
		sveltekit(),
		SvelteKitPWA({
			registerType: 'autoUpdate',
			// The SPA shell: adapter-static writes index.html after the service
			// worker is generated, so it must be named here to be precached —
			// without it a reload with no connection has no page to show.
			kit: { adapterFallback: 'index.html', spa: { fallbackMapping: '/' } },
			manifest: {
				id: '/',
				name: 'Manabi — Language Learning',
				short_name: 'Manabi',
				description: 'A local-first, reading-first language learning app for Chinese, Cantonese, Japanese, Korean & Hebrew',
				lang: 'en',
				dir: 'ltr',
				categories: ['education'],
				theme_color: '#ffffff',
				background_color: '#ffffff',
				display: 'standalone',
				scope: '/',
				start_url: '/',
				icons: [
					{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
					{ src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
					{ src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
					{ src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
				]
			},
			workbox: {
				globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,wasm}'],
				// Exclude the ONNX runtime WASM + HF model weights from precache;
				// they're loaded on demand the first time local TTS is used.
				globIgnores: ['**/ort-*.wasm', '**/onnxruntime-*.wasm'],
				maximumFileSizeToCacheInBytes: 5 * 1024 * 1024, // 5 MiB for Automerge WASM
				// Discovery files must reach the network as real text files, never
				// the app shell the navigation fallback would answer with.
				navigateFallback: '/',
				navigateFallbackDenylist: [/^\/(robots\.txt|sitemap\.xml|llms\.txt)$/],
				runtimeCaching: [
					{
						// Audio index + vocab word lists: small JSON fetched on demand.
						// Cache them so Listening and Vocab keep working offline / on a
						// flaky connection instead of silently coming up empty.
						urlPattern: /\/(audio\/manifest-[a-z]+|wordlists\/[^/]+)\.json$/,
						handler: 'StaleWhileRevalidate',
						options: {
							cacheName: 'manabi-data',
							expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 * 60 }
						}
					},
					{
						// Dictionary shards (tap-a-word lookup): fetched as words are
						// tapped, kept so lookups work offline afterwards.
						urlPattern: /\/dict\/(index|[a-z]{2,3}\/\d+)\.json$/,
						handler: 'StaleWhileRevalidate',
						options: {
							cacheName: 'manabi-dict',
							expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 90 }
						}
					},
					{
						// Recorded audio packs. Filled whole by "Download for offline"
						// (lib/offline.ts); the <audio> element asks for byte ranges,
						// which rangeRequests answers from the cached file. A pack not
						// downloaded passes through to the network (a 206 isn't cached).
						urlPattern: /\/audio\/packs\/[^/]+\.(webm|m4a)$/,
						handler: 'CacheFirst',
						options: {
							cacheName: 'manabi-audio',
							rangeRequests: true,
							cacheableResponse: { statuses: [200] }
						}
					},
					{
						// Stroke-order data for the drawing pad: bundled files and the
						// pinned CDN fallback never change for a given URL — cache forever.
						urlPattern: ({ url }) =>
							/^\/strokes\/(zh|ja)\/[0-9a-f]+\.json$/.test(url.pathname) ||
							(url.hostname === 'cdn.jsdelivr.net' && url.pathname.startsWith('/npm/hanzi-writer-data')),
						handler: 'CacheFirst',
						options: {
							cacheName: 'manabi-strokes',
							expiration: { maxEntries: 3000 },
							cacheableResponse: { statuses: [0, 200] }
						}
					},
					{
						urlPattern: /^https:\/\/api\.openai\.com\/.*/i,
						handler: 'NetworkOnly'
					},
					{
						// Let HF model downloads through to the network so
						// transformers.js's own cache handles them.
						urlPattern: /^https:\/\/(?:[a-z0-9-]+\.)?(?:huggingface\.co|hf\.co)\/.*/i,
						handler: 'NetworkOnly'
					}
				]
			},
			devOptions: {
				enabled: true
			}
		})
	],
	optimizeDeps: {
		exclude: ['@automerge/automerge', '@huggingface/transformers']
	},
	// top-level-await + wasm need a modern target; esbuild's default would
	// otherwise try to down-level top-level await/destructuring and fail.
	build: {
		target: 'esnext'
	},
	worker: {
		format: 'es'
	}
});
