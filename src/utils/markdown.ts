import {
	App,
	Component,
	MarkdownRenderer,
	resolveSubpath,
	TFile,
} from 'obsidian';
import { ExcalidrawPluginLike } from '../types';

const IMAGE_EXTENSIONS = new Set([
	'png',
	'jpg',
	'jpeg',
	'gif',
	'webp',
	'svg',
	'bmp',
	'avif',
	'ico',
]);

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	svg: 'image/svg+xml',
	bmp: 'image/bmp',
	avif: 'image/avif',
	ico: 'image/x-icon',
};

const MAX_EMBED_DEPTH = 6;

export interface ParsedEmbedTarget {
	linkPath: string;
	subpath: string;
}

/**
 * Split an internal embed `src` on the first `#`, preserving nested heading subpaths.
 */
export function parseEmbedTarget(src: string): ParsedEmbedTarget {
	const hashIdx = src.indexOf('#');
	if (hashIdx === -1) {
		return { linkPath: src.trim(), subpath: '' };
	}
	return {
		linkPath: src.slice(0, hashIdx).trim(),
		subpath: src.slice(hashIdx).trim(),
	};
}

/**
 * Parse Obsidian image sizing metadata from `alt` (e.g. `300x200`, `300`) and element attributes.
 */
export function parseImageDimensions(
	altAttr: string | null,
	widthAttr: string | null,
	heightAttr: string | null
): { width?: number; height?: number } {
	let width =
		widthAttr && /^\d+$/.test(widthAttr.trim())
			? Number.parseInt(widthAttr.trim(), 10)
			: undefined;
	let height =
		heightAttr && /^\d+$/.test(heightAttr.trim())
			? Number.parseInt(heightAttr.trim(), 10)
			: undefined;

	if (altAttr && width === undefined) {
		const parts = altAttr.split('|');
		const lastPart = parts[parts.length - 1]?.trim() ?? '';
		const dimMatch = /^(\d+)(?:x(\d+))?$/.exec(lastPart);
		if (dimMatch && dimMatch[1]) {
			width = Number.parseInt(dimMatch[1], 10);
			if (dimMatch[2]) {
				height = Number.parseInt(dimMatch[2], 10);
			}
		}
	}

	return { width, height };
}

/**
 * Extract valid CSS class tokens from Obsidian's `cssclasses` / `cssclass` frontmatter fields.
 */
export function extractCssClasses(
	frontmatter: Record<string, unknown> | undefined
): string[] {
	if (!frontmatter) return [];

	const rawValues: unknown[] = [];
	if (frontmatter.cssclasses !== undefined) {
		rawValues.push(frontmatter.cssclasses);
	}
	if (frontmatter.cssclass !== undefined) {
		rawValues.push(frontmatter.cssclass);
	}

	const classes = new Set<string>();
	for (const val of rawValues) {
		if (Array.isArray(val)) {
			for (const item of val) {
				if (typeof item === 'string') {
					for (const token of item.split(/[\s,]+/)) {
						if (token && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(token)) {
							classes.add(token);
						}
					}
				}
			}
		} else if (typeof val === 'string') {
			for (const token of val.split(/[\s,]+/)) {
				if (token && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(token)) {
					classes.add(token);
				}
			}
		}
	}

	return Array.from(classes);
}

/**
 * Strip YAML frontmatter using Obsidian's parsed frontmatter offset when available.
 */
export function stripYamlFrontmatter(
	rawMarkdown: string,
	frontmatterEndOffset?: number
): string {
	if (
		frontmatterEndOffset !== undefined &&
		frontmatterEndOffset > 0 &&
		frontmatterEndOffset <= rawMarkdown.length
	) {
		return rawMarkdown.slice(frontmatterEndOffset).replace(/^\r?\n/, '');
	}
	return rawMarkdown;
}

/**
 * Resolve the MIME type for a file extension.
 */
export function getMimeTypeForExtension(ext: string): string {
	return MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x4000;
	let binary = '';
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

function hasPotentialAsyncElements(container: HTMLElement): boolean {
	return Boolean(
		container.querySelector(
			'.internal-embed, pre.mermaid, [class*="dataview"], [class*="block-language-"], mjx-container'
		)
	);
}

function waitForDomSettle(
	container: HTMLElement,
	win: Window,
	quietPeriodMs = 150,
	maxWaitMs = 4000,
	mutatedQuietMs = 150
): Promise<void> {
	return new Promise((resolve) => {
		let quietTimer = 0;
		let maxTimer = 0;

		const done = () => {
			observer.disconnect();
			win.clearTimeout(quietTimer);
			win.clearTimeout(maxTimer);
			resolve();
		};

		const observer = new MutationObserver(() => {
			win.clearTimeout(quietTimer);
			quietTimer = win.setTimeout(done, mutatedQuietMs);
		});

		observer.observe(container, {
			childList: true,
			subtree: true,
			attributes: true,
			characterData: true,
		});

		quietTimer = win.setTimeout(done, quietPeriodMs);
		maxTimer = win.setTimeout(done, maxWaitMs);
	});
}

function waitForAdaptiveDomSettle(
	container: HTMLElement,
	win: Window
): Promise<void> {
	if (hasPotentialAsyncElements(container)) {
		return waitForDomSettle(container, win, 150, 4000, 150);
	}
	return waitForDomSettle(container, win, 35, 1500, 150);
}

async function waitForPendingRenderers(
	container: HTMLElement,
	win: Window,
	maxWaitMs = 2000
): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < maxWaitMs) {
		const pendingMermaid = Array.from(
			container.querySelectorAll('pre.mermaid')
		).some((pre) => !pre.querySelector('svg'));
		const pendingExcalidraw = Array.from(
			container.querySelectorAll('.internal-embed')
		).some((embed) => {
			const src = (embed.getAttribute('src') ?? '').toLowerCase();
			return (
				(src.endsWith('.excalidraw') || src.endsWith('.excalidraw.md')) &&
				!embed.querySelector('img, svg') &&
				!embed.classList.contains('is-loaded')
			);
		});
		const pendingImages = Array.from(container.querySelectorAll('img')).some(
			(img) => Boolean(img.getAttribute('src')) && !img.complete
		);
		if (!pendingMermaid && !pendingExcalidraw && !pendingImages) {
			return;
		}
		await new Promise<void>((r) => win.setTimeout(r, 40));
	}
}

function isExcalidrawFile(app: App, file: TFile): boolean {
	if (file.extension.toLowerCase() === 'excalidraw') return true;
	if (file.name.toLowerCase().endsWith('.excalidraw.md')) return true;
	const cache = app.metadataCache.getFileCache(file);
	return Boolean(cache?.frontmatter?.['excalidraw-plugin']);
}

function getExcalidrawPlugin(app: App): ExcalidrawPluginLike | null {
	const appWithPlugins = app as App & {
		plugins?: {
			plugins?: Record<string, ExcalidrawPluginLike | undefined>;
		};
	};
	return appWithPlugins.plugins?.plugins?.['obsidian-excalidraw-plugin'] ?? null;
}

function resolveExcalidrawTargetWidth(
	embedEl: Element,
	existingChild: Element | null,
	rawSvgWidth: string | null,
	excalidrawPlugin: ExcalidrawPluginLike
): string | null {
	const dims = parseImageDimensions(
		embedEl.getAttribute('alt'),
		embedEl.getAttribute('width'),
		embedEl.getAttribute('height')
	);
	if (dims.width !== undefined) {
		return `${dims.width}px`;
	}

	if (existingChild) {
		const childWidthAttr = existingChild.getAttribute('width');
		if (childWidthAttr && /^\d+(\.\d+)?(px|%)?$/.test(childWidthAttr.trim())) {
			const val = childWidthAttr.trim();
			return /^\d+(\.\d+)?$/.test(val) ? `${val}px` : val;
		}
		if (existingChild.instanceOf(HTMLElement) || existingChild.instanceOf(SVGElement)) {
			const inlineWidth = existingChild.style?.width?.trim();
			if (inlineWidth) {
				return inlineWidth;
			}
		}
	}

	const pluginWidth = excalidrawPlugin.settings?.width?.trim();
	if (pluginWidth) {
		if (/^\d+(\.\d+)?$/.test(pluginWidth)) {
			const numericSetting = Number.parseFloat(pluginWidth);
			const parsedRaw = rawSvgWidth ? Number.parseFloat(rawSvgWidth) : Number.NaN;
			if (!Number.isNaN(parsedRaw) && parsedRaw > 0) {
				return `${Math.min(numericSetting, parsedRaw)}px`;
			}
			return `${numericSetting}px`;
		}
		if (/^\d+(\.\d+)?(px|%|mm|cm|em|rem)$/.test(pluginWidth)) {
			return pluginWidth;
		}
	}

	if (rawSvgWidth) {
		const parsedRaw = Number.parseFloat(rawSvgWidth);
		if (!Number.isNaN(parsedRaw) && parsedRaw > 0) {
			return `${parsedRaw}px`;
		}
	}

	return null;
}

async function renderExcalidrawToSvg(
	app: App,
	file: TFile,
	embedEl: Element,
	doc: Document
): Promise<boolean> {
	const excalidrawPlugin = getExcalidrawPlugin(app);
	const existingChild = embedEl.querySelector('img, svg');
	const isDarkTheme = doc.body.classList.contains('theme-dark');
	const matchesTheme = excalidrawPlugin?.settings?.matchTheme !== false;

	// When Obsidian is already in light mode (or Excalidraw doesn't match dark theme),
	// keep Excalidraw's own rendered embed DOM verbatim for 1:1 parity.
	if (existingChild && (!isDarkTheme || !matchesTheme)) {
		return true;
	}

	if (!excalidrawPlugin?.ea) return Boolean(existingChild);

	try {
		const ea = excalidrawPlugin.ea;
		ea.reset();
		const exportSettings = ea.getExportSettings(false, false);
		const svgEl = await ea.createSVG(
			file.path,
			true,
			exportSettings,
			undefined,
			'light',
			1
		);
		if (!svgEl) return Boolean(existingChild);

		const rawW = svgEl.getAttribute('width');
		const rawH = svgEl.getAttribute('height');
		if (!svgEl.getAttribute('viewBox') && rawW && rawH) {
			const parsedW = Number.parseFloat(rawW);
			const parsedH = Number.parseFloat(rawH);
			if (!Number.isNaN(parsedW) && !Number.isNaN(parsedH)) {
				svgEl.setAttribute('viewBox', `0 0 ${parsedW} ${parsedH}`);
			}
		}

		const targetWidth = resolveExcalidrawTargetWidth(
			embedEl,
			existingChild,
			rawW,
			excalidrawPlugin
		);

		svgEl.removeAttribute('width');
		svgEl.removeAttribute('height');
		svgEl.addClass('native-pdf-preview-excalidraw-svg');
		if (targetWidth) {
			svgEl.setCssProps({ width: targetWidth });
		}

		embedEl.addClass('excalidraw-svg', 'is-loaded');
		embedEl.empty();
		embedEl.appendChild(svgEl);
		return true;
	} catch (err) {
		console.warn(`Excalidraw SVG render failed for ${file.path}:`, err);
		return Boolean(existingChild);
	}
}

function extractMarkdownContent(
	app: App,
	rawMarkdown: string,
	file: TFile,
	subpath: string
): string {
	const cache = app.metadataCache.getFileCache(file);
	if (subpath && cache) {
		const resolved = resolveSubpath(cache, subpath);
		if (resolved?.start) {
			const startOffset = resolved.start.offset;
			const endOffset = resolved.end
				? resolved.end.offset
				: rawMarkdown.length;
			return rawMarkdown.slice(startOffset, endOffset);
		}
	}
	return stripYamlFrontmatter(
		rawMarkdown,
		cache?.frontmatterPosition?.end?.offset
	);
}

async function readVaultFileAsDataUrl(
	app: App,
	file: TFile,
	cache: Map<string, string>
): Promise<string | null> {
	const cached = cache.get(file.path);
	if (cached) return cached;

	try {
		const buffer = await app.vault.readBinary(file);
		const mime = getMimeTypeForExtension(file.extension);
		const dataUrl = `data:${mime};base64,${arrayBufferToBase64(buffer)}`;
		cache.set(file.path, dataUrl);
		return dataUrl;
	} catch (err) {
		console.warn(`Failed to read embedded binary ${file.path}:`, err);
		return null;
	}
}

async function resolveEmbedsRecursive(
	app: App,
	container: HTMLElement,
	sourceFile: TFile,
	renderComp: Component,
	doc: Document,
	win: Window,
	embeddedFiles: Set<string>,
	binaryCache: Map<string, string>,
	ancestors: Set<string>,
	depth: number
): Promise<boolean> {
	if (depth > MAX_EMBED_DEPTH) return false;

	await waitForAdaptiveDomSettle(container, win);
	await waitForPendingRenderers(container, win, 1500);

	const internalEmbeds = Array.from(
		container.querySelectorAll('.internal-embed')
	);
	let renderedMarkdownEmbed = false;

	for (const embed of internalEmbeds) {
		if (embed.getAttribute('data-pdf-inlined') === 'true') continue;
		embed.setAttribute('data-pdf-inlined', 'true');

		const src = embed.getAttribute('src');
		if (!src) continue;

		const { linkPath, subpath } = parseEmbedTarget(src);
		const targetFile =
			linkPath === ''
				? sourceFile
				: app.metadataCache.getFirstLinkpathDest(linkPath, sourceFile.path);
		if (!targetFile) continue;

		embeddedFiles.add(targetFile.path);
		const ext = targetFile.extension.toLowerCase();

		if (isExcalidrawFile(app, targetFile)) {
			const rendered = await renderExcalidrawToSvg(app, targetFile, embed, doc);
			if (rendered) continue;
		}

		// Preserve embeds already rendered by Obsidian or community plugins
		const alreadyPopulated =
			embed.classList.contains('is-loaded') &&
			embed.children.length > 0 &&
			!embed.classList.contains('markdown-embed-empty');
		if (alreadyPopulated) {
			continue;
		}

		if (IMAGE_EXTENSIONS.has(ext)) {
			if (!embed.querySelector('img')) {
				const dataUrl = await readVaultFileAsDataUrl(
					app,
					targetFile,
					binaryCache
				);
				if (!dataUrl) continue;

				embed.empty();
				const img = embed.createEl('img');
				img.setAttribute('src', dataUrl);

				const altAttr = embed.getAttribute('alt');
				if (altAttr) {
					img.setAttribute('alt', altAttr);
				}

				const dims = parseImageDimensions(
					altAttr,
					embed.getAttribute('width'),
					embed.getAttribute('height')
				);
				if (dims.width !== undefined) {
					img.setAttribute('width', String(dims.width));
				}
				if (dims.height !== undefined) {
					img.setAttribute('height', String(dims.height));
				}
				embed.addClass('image-embed', 'is-loaded');
			}
			continue;
		}

		if (ext === 'md') {
			const cycleKey = `${targetFile.path}${subpath}`;
			if (ancestors.has(cycleKey)) continue;

			const rawEmbedMd = await app.vault.cachedRead(targetFile);
			const slicedMd = extractMarkdownContent(
				app,
				rawEmbedMd,
				targetFile,
				subpath
			);

			embed.addClass('markdown-embed', 'inline-embed', 'is-loaded');
			embed.empty();

			const embedContent = embed.createDiv({ cls: 'markdown-embed-content' });
			const embedClasses = extractCssClasses(
				app.metadataCache.getFileCache(targetFile)?.frontmatter
			);
			const embedRendered = embedContent.createDiv({
				cls: [
					'markdown-preview-view',
					'markdown-rendered',
					...embedClasses,
				].join(' '),
			});
			const embedSizer = embedRendered.createDiv({
				cls: 'markdown-preview-sizer markdown-preview-section',
			});

			await MarkdownRenderer.render(
				app,
				slicedMd,
				embedSizer,
				targetFile.path,
				renderComp
			);

			renderedMarkdownEmbed = true;
			const nextAncestors = new Set(ancestors);
			nextAncestors.add(cycleKey);
			await resolveEmbedsRecursive(
				app,
				embedSizer,
				targetFile,
				renderComp,
				doc,
				win,
				embeddedFiles,
				binaryCache,
				nextAncestors,
				depth + 1
			);
		}
	}

	return renderedMarkdownEmbed;
}

async function fetchUrlAsDataUrl(
	url: string,
	win: Window,
	cache: Map<string, string>
): Promise<string | null> {
	const isBlob = url.startsWith('blob:');
	if (!isBlob) {
		const cached = cache.get(url);
		if (cached) return cached;
	}

	try {
		const response = await win.fetch(url);
		if (!response.ok) return null;
		const blob = await response.blob();
		const buffer = await blob.arrayBuffer();
		const mime = blob.type || 'application/octet-stream';
		const dataUrl = `data:${mime};base64,${arrayBufferToBase64(buffer)}`;
		if (!isBlob) {
			cache.set(url, dataUrl);
		}
		return dataUrl;
	} catch {
		return null;
	}
}

async function inlineImagesAndSvgAssets(
	container: HTMLElement,
	win: Window,
	assetCache: Map<string, string>
): Promise<void> {
	const images = Array.from(container.querySelectorAll('img'));
	await Promise.all(
		images.map(async (img) => {
			const src = img.getAttribute('src');
			if (!src || src.startsWith('data:')) {
				return;
			}
			if (src.startsWith('http://') || src.startsWith('https://')) {
				return;
			}
			const dataUrl = await fetchUrlAsDataUrl(src, win, assetCache);
			if (dataUrl) {
				img.setAttribute('src', dataUrl);
			}
		})
	);

	const svgImages = Array.from(container.querySelectorAll('svg image'));
	await Promise.all(
		svgImages.map(async (svgImg) => {
			const href =
				svgImg.getAttribute('href') ||
				svgImg.getAttribute('xlink:href');
			if (!href || href.startsWith('data:') || href.startsWith('#')) {
				return;
			}
			if (href.startsWith('http://') || href.startsWith('https://')) {
				return;
			}
			const dataUrl = await fetchUrlAsDataUrl(href, win, assetCache);
			if (dataUrl) {
				svgImg.setAttribute('href', dataUrl);
				svgImg.removeAttribute('xlink:href');
			}
		})
	);
}

/**
 * Snapshot rendered `<canvas>` elements (Charts, Tracker, Leaflet) into `<img>` tags
 * on a cloned root so drawn bitmap state survives `innerHTML` serialization.
 */
function snapshotCanvasesOnClone(
	liveRoot: HTMLElement,
	cloneRoot: HTMLElement
): void {
	const liveCanvases = Array.from(liveRoot.querySelectorAll('canvas'));
	const cloneCanvases = Array.from(cloneRoot.querySelectorAll('canvas'));

	for (let i = 0; i < liveCanvases.length; i++) {
		const liveCanvas = liveCanvases[i];
		const cloneCanvas = cloneCanvases[i];
		if (!liveCanvas || !cloneCanvas) continue;
		if (liveCanvas.width === 0 || liveCanvas.height === 0) continue;

		try {
			const dataUrl = liveCanvas.toDataURL('image/png');
			const img = createEl('img');
			img.setAttribute('src', dataUrl);
			if (liveCanvas.className) {
				img.className = liveCanvas.className;
			}
			const styleAttr = liveCanvas.getAttribute('style');
			if (styleAttr) {
				img.setAttribute('style', styleAttr);
			}
			const rect = liveCanvas.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				img.setCssProps({
					width: `${rect.width}px`,
					height: `${rect.height}px`,
				});
			}
			cloneCanvas.replaceWith(img);
		} catch {
			// Tainted canvas cannot be exported; leave original element
		}
	}
}

/**
 * Collect global SVG `<defs>` containers (e.g. MathJax `#MJX-SVG-global-cache`)
 * referenced by `<use href="#...">` inside the rendered note.
 */
function collectReferencedGlobalSvgDefs(
	container: HTMLElement,
	doc: Document
): string {
	const uses = Array.from(container.querySelectorAll('use'));
	const externalSvgs = new Set<SVGSVGElement>();

	for (const useEl of uses) {
		const ref =
			useEl.getAttribute('href') || useEl.getAttribute('xlink:href');
		if (!ref || !ref.startsWith('#')) continue;
		const targetId = ref.slice(1);
		if (!targetId) continue;

		// Check if defined locally inside the rendered container
		if (container.querySelector(`[id="${CSS.escape(targetId)}"]`)) {
			continue;
		}

		const globalTarget = doc.getElementById(targetId);
		const ownerSvg = globalTarget?.closest('svg');
		if (ownerSvg && ownerSvg.instanceOf(SVGSVGElement)) {
			externalSvgs.add(ownerSvg);
		}
	}

	return Array.from(externalSvgs)
		.map((svg) => svg.outerHTML)
		.join('\n');
}

/**
 * Wrap each top-level markdown block (except `<hr>`) in a plain `<div>` directly under
 * `.markdown-preview-view`, mirroring Obsidian's native `print()` DOM so `.el-*` and
 * bare sibling heading-spacing selectors match identically.
 */
export function wrapBlocksForPrint(
	container: HTMLElement,
	skipFirstTitleElement = false
): void {
	const children = Array.from(container.children);
	const startIndex = skipFirstTitleElement ? 1 : 0;

	for (let i = startIndex; i < children.length; i++) {
		const child = children[i];
		if (!child || child.tagName === 'HR') continue;
		if (child.tagName === 'DIV' && child.attributes.length === 0) continue;

		const wrapper = createDiv();
		container.replaceChild(wrapper, child);
		wrapper.appendChild(child);
	}
}

export interface RenderedMarkdownResult {
	sizerHtml: string;
	globalSvgDefsHtml: string;
	cssClasses: string[];
	embeddedFiles: Set<string>;
}

/**
 * Render a Markdown file into an offscreen `.print.theme-light` host sized to the target PDF width,
 * wait for async plugins, resolve embeds/images/canvases, and return serializable HTML.
 */
export async function renderMarkdownForPrint(params: {
	app: App;
	file: TFile;
	rawMarkdown: string;
	printableWidthMm: number;
	includeTitle: boolean;
	renderComp: Component;
	doc: Document;
	win: Window;
	assetCache: Map<string, string>;
}): Promise<RenderedMarkdownResult> {
	const {
		app,
		file,
		rawMarkdown,
		printableWidthMm,
		includeTitle,
		renderComp,
		doc,
		win,
		assetCache,
	} = params;

	const cache = app.metadataCache.getFileCache(file);
	const frontmatterClasses = extractCssClasses(cache?.frontmatter);
	const vaultWithConfig = app.vault as App['vault'] & {
		getConfig?: (key: string) => unknown;
	};
	const viewClasses = [...frontmatterClasses];
	if (vaultWithConfig.getConfig?.('rightToLeft') === true) {
		viewClasses.push('rtl');
	}
	if (vaultWithConfig.getConfig?.('propertiesInDocument') !== 'hidden') {
		viewClasses.push('show-properties');
	}
	const cssClasses = Array.from(new Set(viewClasses));

	const cleanMarkdown = stripYamlFrontmatter(
		rawMarkdown,
		cache?.frontmatterPosition?.end?.offset
	);

	const liveHostDiv = doc.body.createDiv({
		cls: 'native-pdf-preview-offscreen-host print theme-light',
	});
	liveHostDiv.setCssProps({
		width: `${printableWidthMm}mm`,
		'--font-text': 'var(--font-print)',
		'--file-line-width': '100%',
	});

	const previewViewDiv = liveHostDiv.createDiv({
		cls: [
			'markdown-preview-view',
			'markdown-rendered',
			...cssClasses,
		].join(' '),
	});

	try {
		await MarkdownRenderer.render(
			app,
			cleanMarkdown,
			previewViewDiv,
			file.path,
			renderComp
		);

		if (includeTitle) {
			const titleEl = createEl('h1', { text: file.basename });
			previewViewDiv.prepend(titleEl);
		}

		const embeddedFiles = new Set<string>();
		const ancestors = new Set<string>([file.path]);
		const hasNestedMarkdown = await resolveEmbedsRecursive(
			app,
			previewViewDiv,
			file,
			renderComp,
			doc,
			win,
			embeddedFiles,
			assetCache,
			ancestors,
			0
		);

		if (hasNestedMarkdown) {
			await waitForDomSettle(previewViewDiv, win, 120, 2000, 120);
			await waitForPendingRenderers(previewViewDiv, win, 1500);
		}
		await inlineImagesAndSvgAssets(previewViewDiv, win, assetCache);

		if (doc.fonts) {
			await doc.fonts.ready;
		}

		const clonePreview = previewViewDiv.cloneNode(true) as HTMLElement;
		snapshotCanvasesOnClone(previewViewDiv, clonePreview);
		wrapBlocksForPrint(clonePreview, includeTitle);
		const globalSvgDefsHtml = collectReferencedGlobalSvgDefs(previewViewDiv, doc);

		return {
			sizerHtml: clonePreview.innerHTML,
			globalSvgDefsHtml,
			cssClasses,
			embeddedFiles,
		};
	} finally {
		liveHostDiv.remove();
	}
}
