/**
 * "Download for offline": puts one language's static data into the service
 * worker's runtime caches ahead of time, so a flight or a dead zone doesn't
 * leave the app silent or the dictionary empty.
 *
 * - recordings: every audio pack the language's manifest points at, fetched
 *   whole (no Range) so the SW can serve any slice from cache (vite.config.ts:
 *   'manabi-audio', CacheFirst + range requests)
 * - dictionary: every shard of the language ('manabi-dict')
 * - manifests + word lists ('manabi-data')
 *
 * Cache names and URL shapes must match the runtimeCaching rules in vite.config.ts.
 */

import { base } from '$app/paths';
import type { Language } from './db/types';
import type { DictManifest } from './dict-shard';
import type { LangManifest } from './audio';

export const AUDIO_CACHE = 'manabi-audio';
export const DICT_CACHE = 'manabi-dict';
export const DATA_CACHE = 'manabi-data';

type Target = { url: string; cache: string };

async function json<T>(url: string): Promise<T> {
	const r = await fetch(url, { cache: 'no-cache' });
	if (!r.ok) throw new Error(`${url}: ${r.status}`);
	return (await r.json()) as T;
}

const abs = (path: string) => new URL(`${base}${path}`, location.origin).href;

/** Every URL one language needs offline, with the cache each belongs in. */
async function targetsFor(language: Language): Promise<Target[]> {
	const [audio, dict, lists] = await Promise.all([
		json<LangManifest>(abs(`/audio/manifest-${language}.json`)).catch(() => ({}) as LangManifest),
		json<DictManifest>(abs('/dict/index.json')).catch(() => ({}) as DictManifest),
		json<Record<string, { file: string }[]>>(abs('/wordlists/index.json')).catch(() => ({}) as Record<string, { file: string }[]>)
	]);
	const packs = [...new Set(Object.values(audio).map((e) => e.p))].sort();
	return [
		{ url: abs(`/audio/manifest-${language}.json`), cache: DATA_CACHE },
		{ url: abs('/wordlists/index.json'), cache: DATA_CACHE },
		...(lists[language] ?? []).map((l) => ({ url: abs(`/wordlists/${l.file}`), cache: DATA_CACHE })),
		{ url: abs('/dict/index.json'), cache: DICT_CACHE },
		...(dict[language]?.buckets ?? []).map((b) => ({ url: abs(`/dict/${language}/${b}.json`), cache: DICT_CACHE })),
		...packs.map((p) => ({ url: abs(`/audio/packs/${p}`), cache: AUDIO_CACHE }))
	];
}

export type OfflineProgress = { done: number; total: number; bytes: number };

/** Whether this browser can hold data for offline use at all. */
export const offlineSupported = () => typeof caches !== 'undefined' && 'serviceWorker' in navigator;

/** How much of a language is already stored: cached files out of all. */
export async function offlineStatus(language: Language): Promise<{ cached: number; total: number }> {
	const targets = await targetsFor(language);
	let cached = 0;
	for (const t of targets) {
		if (await (await caches.open(t.cache)).match(t.url)) cached++;
	}
	return { cached, total: targets.length };
}

/**
 * Download everything a language needs offline. Already cached files are
 * skipped, so a second run only fetches what's missing (or resumes).
 */
export async function downloadForOffline(
	language: Language,
	onProgress: (p: OfflineProgress) => void
): Promise<OfflineProgress> {
	// Ask the browser not to evict this data under storage pressure.
	await navigator.storage?.persist?.().catch(() => false);
	const targets = await targetsFor(language);
	const progress: OfflineProgress = { done: 0, total: targets.length, bytes: 0 };
	onProgress({ ...progress });
	const queue = [...targets];
	const failures: string[] = [];
	async function worker() {
		for (let t = queue.shift(); t; t = queue.shift()) {
			try {
				const cache = await caches.open(t.cache);
				// Manifests and the dictionary index are small and may change: refresh them.
				const refresh = t.cache !== AUDIO_CACHE && /(manifest-[a-z]+|index)\.json$/.test(t.url);
				if (refresh || !(await cache.match(t.url))) {
					const r = await fetch(t.url, { cache: 'no-cache' });
					if (r.status !== 200) throw new Error(String(r.status));
					const blob = await r.blob();
					progress.bytes += blob.size;
					// Fresh headers: the network's may describe the compressed transfer.
					const headers = { 'Content-Type': r.headers.get('Content-Type') ?? blob.type, 'Content-Length': String(blob.size) };
					await cache.put(t.url, new Response(blob, { status: 200, headers }));
				}
			} catch {
				failures.push(t.url);
			}
			progress.done++;
			onProgress({ ...progress });
		}
	}
	await Promise.all(Array.from({ length: 4 }, worker));
	if (failures.length) throw new Error(`${failures.length} of ${targets.length} files failed — try again`);
	return progress;
}

/** Remove one language's recordings and dictionary shards (manifests stay). */
export async function removeOffline(language: Language): Promise<void> {
	const targets = await targetsFor(language);
	for (const t of targets) {
		if (t.cache === DATA_CACHE || t.url.endsWith('/dict/index.json')) continue;
		await (await caches.open(t.cache)).delete(t.url);
	}
}
