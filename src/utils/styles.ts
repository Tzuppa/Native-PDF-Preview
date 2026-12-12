const CSS_URL_PATTERN = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
const MAX_INLINE_CSS_ASSET_BYTES = 512 * 1024;

/**
 * Escape HTML attribute special characters.
 */
export function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

/**
 * Escape closing style tags inside inline CSS text.
 */
export function escapeCssStyleContent(css: string): string {
	return css.replace(/<\/style/gi, '<\\/style');
}

/**
 * Normalize `<html>` classes for light-mode PDF printing.
 */
export function normalizeHtmlClassesForPrint(className: string): string {
	const tokens = className
		.split(/\s+/)
		.filter(Boolean)
		.map((cls) => (cls === 'theme-dark' ? 'theme-light' : cls));
	return Array.from(new Set(tokens)).join(' ');
}

/**
 * Normalize `<body>` classes for Obsidian's `.print` + `.theme-light` pipeline.
 */
export function normalizeBodyClassesForPrint(className: string): string {
	const tokens = className
		.split(/\s+/)
		.filter(Boolean)
		.map((cls) => (cls === 'theme-dark' ? 'theme-light' : cls));
	const unique = new Set(tokens);
	unique.add('theme-light');
	unique.add('print');
	return Array.from(unique).join(' ');
}

/**
 * Preserve Appearance CSS variables on `body` while stripping workspace UI `zoom` and Obsidian window vars.
 */
export function sanitizeInlineStyleForPrint(
	styleAttr: string | null | undefined
): string {
	if (!styleAttr) return '';
	return styleAttr
		.split(';')
		.map((decl) => decl.trim())
		.filter(
			(decl) =>
				decl.length > 0 &&
				!/^(zoom|--zoom-factor|--keyboard-height)\s*:/i.test(decl)
		)
		.join('; ');
}

/**
 * Rewrite relative CSS `url(...)` references against a stylesheet base URL.
 */
export function rewriteCssUrls(
	cssText: string,
	baseUrl: string,
	resolveUrl?: (absoluteUrl: string) => string
): string {
	return cssText.replace(CSS_URL_PATTERN, (fullMatch, quote: string, rawUrl: string) => {
		const trimmed = rawUrl.trim();
		if (
			!trimmed ||
			trimmed.startsWith('data:') ||
			trimmed.startsWith('blob:') ||
			trimmed.startsWith('#')
		) {
			return fullMatch;
		}

		let resolved = trimmed;
		try {
			resolved = new URL(trimmed, baseUrl).href;
		} catch {
			return fullMatch;
		}

		const finalUrl = resolveUrl ? resolveUrl(resolved) : resolved;
		const safeQuote = quote || '"';
		return `url(${safeQuote}${finalUrl}${safeQuote})`;
	});
}

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x8000;
	let binary = '';
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...chunk);
	}
	return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * Collect unique `app://` URLs referenced inside CSS so they can be cached as data URLs.
 */
function collectAppUrlsInCss(
	cssText: string,
	baseUrl: string,
	target: Set<string>
): void {
	CSS_URL_PATTERN.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = CSS_URL_PATTERN.exec(cssText)) !== null) {
		const rawUrl = (match[2] ?? '').trim();
		if (
			!rawUrl ||
			rawUrl.startsWith('data:') ||
			rawUrl.startsWith('blob:') ||
			rawUrl.startsWith('#')
		) {
			continue;
		}
		try {
			const resolved = new URL(rawUrl, baseUrl).href;
			if (resolved.startsWith('app://')) {
				target.add(resolved);
			}
		} catch {
			// Ignore malformed URLs
		}
	}
}

async function preloadAppCssAssets(
	urls: Set<string>,
	win: Window,
	cache: Map<string, string>
): Promise<void> {
	const pending = Array.from(urls).filter((url) => !cache.has(url));
	if (pending.length === 0) return;

	await Promise.all(
		pending.map(async (url) => {
			try {
				const controller = new AbortController();
				const timer = win.setTimeout(() => controller.abort(), 2000);
				const response = await win.fetch(url, {
					signal: controller.signal,
				});
				win.clearTimeout(timer);
				if (!response.ok) return;
				const blob = await response.blob();
				if (blob.size > MAX_INLINE_CSS_ASSET_BYTES) return;
				const buffer = await blob.arrayBuffer();
				const mimeType = blob.type || 'application/octet-stream';
				cache.set(url, arrayBufferToDataUrl(buffer, mimeType));
			} catch {
				// Leave uncached and fall back to resolved app:// URL
			}
		})
	);
}

interface SerializedSheetChunk {
	kind: 'style' | 'link';
	content: string;
	baseUrl: string;
	mediaText: string;
}

function serializeStyleSheet(
	sheet: CSSStyleSheet,
	fallbackBaseUrl: string,
	visited: Set<CSSStyleSheet>,
	chunks: SerializedSheetChunk[]
): void {
	if (sheet.disabled || visited.has(sheet)) return;
	visited.add(sheet);

	const ownerNode = sheet.ownerNode;
	if (
		typeof HTMLElement !== 'undefined' &&
		ownerNode instanceof HTMLElement &&
		ownerNode.dataset.nativePdfPreview === 'true'
	) {
		return;
	}

	const sheetBaseUrl = sheet.href || fallbackBaseUrl;
	const mediaText = sheet.media?.mediaText?.trim() ?? '';

	let rules: CSSRuleList;
	try {
		rules = sheet.cssRules;
	} catch {
		if (sheet.href) {
			chunks.push({
				kind: 'link',
				content: sheet.href,
				baseUrl: sheetBaseUrl,
				mediaText,
			});
		}
		return;
	}

	const ownCssParts: string[] = [];

	for (let i = 0; i < rules.length; i++) {
		const rule = rules[i];
		if (!rule) continue;

		if (typeof CSSImportRule !== 'undefined' && rule instanceof CSSImportRule) {
			if (rule.styleSheet) {
				const importMedia = rule.media?.mediaText?.trim() ?? '';
				if (ownCssParts.length > 0) {
					chunks.push({
						kind: 'style',
						content: ownCssParts.join('\n'),
						baseUrl: sheetBaseUrl,
						mediaText,
					});
					ownCssParts.length = 0;
				}
				const importedChunks: SerializedSheetChunk[] = [];
				serializeStyleSheet(
					rule.styleSheet,
					sheetBaseUrl,
					visited,
					importedChunks
				);
				for (const imp of importedChunks) {
					const combinedMedia =
						importMedia && imp.mediaText && imp.mediaText !== 'all'
							? `${importMedia} and ${imp.mediaText}`
							: importMedia || imp.mediaText;
					chunks.push({
						...imp,
						mediaText: combinedMedia,
					});
				}
				continue;
			}
		}

		ownCssParts.push(rule.cssText);
	}

	if (ownCssParts.length > 0) {
		chunks.push({
			kind: 'style',
			content: ownCssParts.join('\n'),
			baseUrl: sheetBaseUrl,
			mediaText,
		});
	}
}

export interface StylesHtmlCache {
	fingerprint: string;
	stylesHtml: string;
}

const sheetIds = new WeakMap<CSSStyleSheet, number>();
let nextSheetId = 1;

function getSheetId(sheet: CSSStyleSheet): number {
	let id = sheetIds.get(sheet);
	if (id === undefined) {
		id = nextSheetId++;
		sheetIds.set(sheet, id);
	}
	return id;
}

/**
 * Compute a lightweight O(sheets) fingerprint so unchanged CSS can be reused across renders.
 */
export function computeStylesFingerprint(doc: Document): string {
	const allSheets: CSSStyleSheet[] = [
		...Array.from(doc.styleSheets),
		...(doc.adoptedStyleSheets ?? []),
	];
	const parts: string[] = [];

	for (const sheet of allSheets) {
		const ownerNode = sheet.ownerNode;
		if (
			typeof HTMLElement !== 'undefined' &&
			ownerNode instanceof HTMLElement &&
			ownerNode.dataset.nativePdfPreview === 'true'
		) {
			continue;
		}
		let ruleCount = -1;
		try {
			ruleCount = sheet.cssRules.length;
		} catch {
			ruleCount = -1;
		}
		const ownerKey =
			typeof HTMLStyleElement !== 'undefined' &&
			ownerNode instanceof HTMLStyleElement
				? String(ownerNode.textContent?.length ?? 0)
				: (sheet.href ?? '');
		const media = sheet.media?.mediaText ?? '';
		parts.push(
			`${getSheetId(sheet)}:${sheet.disabled ? 1 : 0}:${ruleCount}:${media}:${ownerKey}`
		);
	}

	return parts.join('|');
}

/**
 * Collect all active Obsidian core, theme, snippet, and plugin stylesheets,
 * reusing a cached result when the stylesheet fingerprint is unchanged.
 */
export async function collectDocumentStylesHtmlCached(
	doc: Document,
	win: Window,
	assetCache: Map<string, string>,
	cache: StylesHtmlCache | null
): Promise<StylesHtmlCache> {
	const fingerprint = computeStylesFingerprint(doc);
	if (cache && cache.fingerprint === fingerprint) {
		return cache;
	}
	const stylesHtml = await collectDocumentStylesHtml(doc, win, assetCache);
	return { fingerprint, stylesHtml };
}

/**
 * Collect all active Obsidian core, theme, snippet, and plugin stylesheets in exact cascade order.
 */
export async function collectDocumentStylesHtml(
	doc: Document,
	win: Window,
	assetCache: Map<string, string>
): Promise<string> {
	const visited = new Set<CSSStyleSheet>();
	const chunks: SerializedSheetChunk[] = [];
	const fallbackBaseUrl = doc.baseURI || 'app://obsidian.md/';

	const allSheets: CSSStyleSheet[] = [
		...Array.from(doc.styleSheets),
		...(doc.adoptedStyleSheets ?? []),
	];

	for (const sheet of allSheets) {
		serializeStyleSheet(sheet, fallbackBaseUrl, visited, chunks);
	}

	const appUrls = new Set<string>();
	for (const chunk of chunks) {
		if (chunk.kind === 'style') {
			collectAppUrlsInCss(chunk.content, chunk.baseUrl, appUrls);
		}
	}
	await preloadAppCssAssets(appUrls, win, assetCache);

	const tags: string[] = [];
	for (const chunk of chunks) {
		if (chunk.kind === 'link') {
			const mediaAttr =
				chunk.mediaText && chunk.mediaText !== 'all'
					? ` media="${escapeHtmlAttr(chunk.mediaText)}"`
					: '';
			tags.push(
				`<link rel="stylesheet" href="${escapeHtmlAttr(chunk.content)}"${mediaAttr}>`
			);
			continue;
		}

		let cssText = rewriteCssUrls(
			chunk.content,
			chunk.baseUrl,
			(absUrl) => assetCache.get(absUrl) ?? absUrl
		);
		if (chunk.mediaText && chunk.mediaText !== 'all') {
			cssText = `@media ${chunk.mediaText} {\n${cssText}\n}`;
		}
		tags.push(`<style>\n${escapeCssStyleContent(cssText)}\n</style>`);
	}

	return tags.join('\n');
}
