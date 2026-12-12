import {
	ElectronPrintToPdfOptions,
	ElectronWebviewElement,
	NativePdfPreviewSettings,
} from '../types';
import { getPageDimensionsMm, mmToInches } from './geometry';
import {
	escapeCssStyleContent,
	escapeHtmlAttr,
	normalizeBodyClassesForPrint,
	normalizeHtmlClassesForPrint,
	sanitizeInlineStyleForPrint,
} from './styles';

export interface PrintHtmlInput {
	htmlClassName: string;
	htmlStyleAttr: string | null;
	htmlFontSizePx?: string | null;
	bodyClassName: string;
	bodyStyleAttr: string | null;
	stylesHtml: string;
	sizerHtml: string;
	globalSvgDefsHtml: string;
	noteCssClasses: string[];
}

/**
 * Build low-specificity base CSS for inherited `html`/`body` Appearance variables
 * (plus `html` root `font-size` matching Obsidian's print popup so `rem` spacing aligns 1:1)
 * while allowing `@media print` rules in `app.css`, themes, and snippets to override them.
 */
function buildBaseVariablesCss(
	htmlStyle: string,
	bodyStyle: string,
	htmlFontSize?: string | null
): string {
	const parts: string[] = [];
	const htmlRules: string[] = [];
	if (htmlFontSize) {
		htmlRules.push(`font-size: ${escapeCssStyleContent(htmlFontSize)}`);
	}
	if (htmlStyle) {
		htmlRules.push(escapeCssStyleContent(htmlStyle));
	}
	if (htmlRules.length > 0) {
		parts.push(`html { ${htmlRules.join('; ')}; }`);
	}
	if (bodyStyle) {
		parts.push(`body { ${escapeCssStyleContent(bodyStyle)}; }`);
	}
	return parts.join('\n');
}

/**
 * Build an HTML document mirroring Obsidian's native `.print` DOM structure.
 */
export function buildPrintHtmlDocument(input: PrintHtmlInput): string {
	const htmlClasses = normalizeHtmlClassesForPrint(input.htmlClassName);
	const htmlStyle = sanitizeInlineStyleForPrint(input.htmlStyleAttr);
	const bodyClasses = normalizeBodyClassesForPrint(input.bodyClassName);
	const bodyStyle = sanitizeInlineStyleForPrint(input.bodyStyleAttr);
	const baseVarsCss = buildBaseVariablesCss(
		htmlStyle,
		bodyStyle,
		input.htmlFontSizePx
	);

	const previewClasses = [
		'markdown-preview-view',
		'markdown-rendered',
		...input.noteCssClasses,
	].join(' ');

	return `<!DOCTYPE html>
<html${htmlClasses ? ` class="${escapeHtmlAttr(htmlClasses)}"` : ''}>
<head>
	<meta charset="utf-8">
	<style id="native-pdf-preview-base-reset">
		html, body {
			background: #ffffff;
			height: auto;
			overflow: visible;
			margin: 0;
			padding: 0;
		}
		.native-pdf-preview-excalidraw-svg {
			display: inline-block;
			vertical-align: middle;
			max-width: 100%;
			height: auto;
		}
		@media print {
			.mermaid > button,
			.mermaid [class*="pele-zoom"] {
				display: none !important;
			}
		}
	</style>
	<style id="native-pdf-preview-body-vars">${baseVarsCss}</style>
	${input.stylesHtml}
</head>
<body class="${escapeHtmlAttr(bodyClasses)}">
	${input.globalSvgDefsHtml}
	<div class="print">
		<div class="${escapeHtmlAttr(previewClasses)}">
			${input.sizerHtml}
		</div>
	</div>
</body>
</html>`;
}

/**
 * Translate plugin settings into Electron `printToPDF` options.
 */
export function buildElectronPrintOptions(
	settings: NativePdfPreviewSettings
): ElectronPrintToPdfOptions {
	const margins =
		settings.marginType === 'custom'
			? {
					marginType: 'custom' as const,
					top: mmToInches(settings.marginTopMm),
					bottom: mmToInches(settings.marginBottomMm),
					left: mmToInches(settings.marginLeftMm),
					right: mmToInches(settings.marginRightMm),
				}
			: { marginType: settings.marginType };

	return {
		printBackground: true,
		pageSize: settings.pageSize,
		landscape: settings.landscape,
		scale: settings.pdfScale,
		margins,
	};
}

const WAIT_MEDIA_JS = `
Promise.race([
	Promise.all([
		document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve(),
		...Array.from(document.images).map((img) => {
			if (img.complete) {
				return typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve();
			}
			return new Promise((res) => {
				const timer = setTimeout(res, 2500);
				img.addEventListener('load', () => { clearTimeout(timer); res(); }, { once: true });
				img.addEventListener('error', () => { clearTimeout(timer); res(); }, { once: true });
			});
		})
	]),
	new Promise((res) => setTimeout(res, 3500))
]);
`;

/**
 * Persistent offscreen Chromium `<webview>` printer that pre-warms at view open
 * and reuses the loaded `<head>` stylesheets across edits when CSS is unchanged.
 */
export class OffscreenWebviewPrinter {
	private webview: ElectronWebviewElement | null = null;
	private loadedStylesFingerprint: string | null = null;
	private isWebviewLoaded = false;
	private activeBlobUrl: string | null = null;

	/**
	 * Pre-spawn the Chromium guest renderer so the first preview is faster.
	 */
	public warmup(doc: Document): void {
		if (this.webview) return;
		const wv = this.createDetachedWebview(doc);
		wv.setCssProps({ width: '210mm', height: '297mm' });
		wv.setAttribute('src', 'about:blank');
		doc.body.appendChild(wv);
		this.webview = wv;
	}

	/**
	 * Print the rendered note using the warm `<webview>` when CSS is unchanged,
	 * falling back to a full `Blob` reload whenever styles change or on error.
	 */
	public async print(params: {
		input: PrintHtmlInput;
		stylesFingerprint: string;
		settings: NativePdfPreviewSettings;
		doc: Document;
		win: Window;
		timeoutMs?: number;
	}): Promise<Uint8Array> {
		const {
			input,
			stylesFingerprint,
			settings,
			doc,
			win,
			timeoutMs = 25000,
		} = params;

		if (
			this.webview &&
			this.isWebviewLoaded &&
			this.loadedStylesFingerprint === stylesFingerprint
		) {
			try {
				return await this.printWithDomSwap({
					webview: this.webview,
					input,
					settings,
					win,
					timeoutMs,
				});
			} catch {
				// Webview guest crashed or navigated unexpectedly; fall back cleanly
				this.dispose();
			}
		}

		const fullHtml = buildPrintHtmlDocument(input);
		return this.printWithFullLoad({
			htmlContent: fullHtml,
			stylesFingerprint,
			settings,
			doc,
			win,
			timeoutMs,
		});
	}

	public dispose(): void {
		if (this.activeBlobUrl) {
			URL.revokeObjectURL(this.activeBlobUrl);
			this.activeBlobUrl = null;
		}
		if (this.webview) {
			this.webview.remove();
			this.webview = null;
		}
		this.loadedStylesFingerprint = null;
		this.isWebviewLoaded = false;
	}

	private createDetachedWebview(doc: Document): ElectronWebviewElement {
		const webview = doc.createElement('webview') as unknown as ElectronWebviewElement;
		webview.addClass('native-pdf-preview-webview');
		webview.setAttribute('nodeintegration', 'false');
		webview.setAttribute('webpreferences', 'contextIsolation=true');
		return webview;
	}

	private async printWithDomSwap(params: {
		webview: ElectronWebviewElement;
		input: PrintHtmlInput;
		settings: NativePdfPreviewSettings;
		win: Window;
		timeoutMs: number;
	}): Promise<Uint8Array> {
		const { webview, input, settings, win, timeoutMs } = params;
		const pageDim = getPageDimensionsMm(settings.pageSize, settings.landscape);
		const printOptions = buildElectronPrintOptions(settings);

		webview.setCssProps({
			width: `${pageDim.width}mm`,
			height: `${pageDim.height}mm`,
		});

		const htmlClasses = normalizeHtmlClassesForPrint(input.htmlClassName);
		const htmlStyle = sanitizeInlineStyleForPrint(input.htmlStyleAttr);
		const bodyClasses = normalizeBodyClassesForPrint(input.bodyClassName);
		const bodyStyle = sanitizeInlineStyleForPrint(input.bodyStyleAttr);
		const baseVarsCss = buildBaseVariablesCss(
			htmlStyle,
			bodyStyle,
			input.htmlFontSizePx
		);
		const previewClasses = [
			'markdown-preview-view',
			'markdown-rendered',
			...input.noteCssClasses,
		].join(' ');

		const bodyHtml = `${input.globalSvgDefsHtml}
<div class="print">
	<div class="${escapeHtmlAttr(previewClasses)}">
		${input.sizerHtml}
	</div>
</div>`;

		const swapScript = `(() => {
			document.documentElement.className = ${JSON.stringify(htmlClasses)};
			const varsEl = document.getElementById('native-pdf-preview-body-vars');
			if (varsEl) varsEl.textContent = ${JSON.stringify(baseVarsCss)};
			document.body.className = ${JSON.stringify(bodyClasses)};
			document.body.innerHTML = ${JSON.stringify(bodyHtml)};
			return ${WAIT_MEDIA_JS};
		})()`;

		let timeoutId = 0;
		const timeoutPromise = new Promise<never>((_, reject) => {
			timeoutId = win.setTimeout(() => {
				reject(new Error('PDF rendering timed out during warm webview swap.'));
			}, timeoutMs);
		});

		try {
			await Promise.race([
				(async () => {
					await webview.executeJavaScript(swapScript);
				})(),
				timeoutPromise,
			]);
			return await Promise.race([
				webview.printToPDF(printOptions),
				timeoutPromise,
			]);
		} finally {
			win.clearTimeout(timeoutId);
		}
	}

	private printWithFullLoad(params: {
		htmlContent: string;
		stylesFingerprint: string;
		settings: NativePdfPreviewSettings;
		doc: Document;
		win: Window;
		timeoutMs: number;
	}): Promise<Uint8Array> {
		const {
			htmlContent,
			stylesFingerprint,
			settings,
			doc,
			win,
			timeoutMs,
		} = params;
		const pageDim = getPageDimensionsMm(settings.pageSize, settings.landscape);
		const printOptions = buildElectronPrintOptions(settings);

		// Recreate webview if not yet attached or if previous load was dirty
		if (!this.webview || !this.webview.isConnected) {
			this.dispose();
			this.webview = this.createDetachedWebview(doc);
			doc.body.appendChild(this.webview);
		}

		const webview = this.webview;
		this.isWebviewLoaded = false;
		this.loadedStylesFingerprint = null;

		webview.setCssProps({
			width: `${pageDim.width}mm`,
			height: `${pageDim.height}mm`,
		});

		if (this.activeBlobUrl) {
			URL.revokeObjectURL(this.activeBlobUrl);
			this.activeBlobUrl = null;
		}
		const htmlBlob = new Blob([htmlContent], {
			type: 'text/html;charset=utf-8',
		});
		const htmlBlobUrl = URL.createObjectURL(htmlBlob);
		this.activeBlobUrl = htmlBlobUrl;

		return new Promise((resolve, reject) => {
			let settled = false;
			let timeoutId = 0;
			let phase = 'waiting for did-finish-load';

			const detachListeners = () => {
				webview.removeEventListener('did-finish-load', onLoad);
				webview.removeEventListener('did-fail-load', onFail);
			};

			const revokeCurrentBlob = () => {
				if (this.activeBlobUrl === htmlBlobUrl) {
					URL.revokeObjectURL(htmlBlobUrl);
					this.activeBlobUrl = null;
				}
			};

			const succeed = (data: Uint8Array) => {
				if (settled) return;
				settled = true;
				win.clearTimeout(timeoutId);
				detachListeners();
				revokeCurrentBlob();
				this.isWebviewLoaded = true;
				this.loadedStylesFingerprint = stylesFingerprint;
				resolve(data);
			};

			const fail = (err: Error) => {
				if (settled) return;
				settled = true;
				win.clearTimeout(timeoutId);
				detachListeners();
				this.dispose();
				reject(err);
			};

			const onLoad = () => {
				void (async () => {
					try {
						phase = 'waiting for fonts and images';
						await webview.executeJavaScript(WAIT_MEDIA_JS);
						await new Promise<void>((r) => win.setTimeout(r, 16));
						phase = 'calling printToPDF';
						const pdfData = await webview.printToPDF(printOptions);
						succeed(pdfData);
					} catch (error) {
						fail(
							error instanceof Error
								? error
								: new Error(String(error))
						);
					}
				})();
			};

			const onFail = (event: Event) => {
				const failEvent = event as Event & { errorDescription?: string };
				fail(
					new Error(
						`Webview failed to load: ${failEvent.errorDescription ?? 'unknown error'}`
					)
				);
			};

			timeoutId = win.setTimeout(() => {
				fail(
					new Error(`PDF rendering timed out in offscreen webview (${phase}).`)
				);
			}, timeoutMs);

			webview.addEventListener('did-finish-load', onLoad);
			webview.addEventListener('did-fail-load', onFail);
			webview.setAttribute('src', htmlBlobUrl);
		});
	}
}
