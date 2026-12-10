import {
	ElectronPrintToPdfOptions,
	ElectronWebviewElement,
	NativePdfPreviewSettings,
} from '../types';
import { getPageDimensionsMm, mmToInches } from './geometry';
import {
	escapeHtmlAttr,
	normalizeBodyClassesForPrint,
	normalizeHtmlClassesForPrint,
	sanitizeInlineStyleForPrint,
} from './styles';

export interface PrintHtmlInput {
	htmlClassName: string;
	htmlStyleAttr: string | null;
	bodyClassName: string;
	bodyStyleAttr: string | null;
	stylesHtml: string;
	sizerHtml: string;
	globalSvgDefsHtml: string;
	noteCssClasses: string[];
}

/**
 * Build an HTML document mirroring Obsidian's native `.print` DOM structure.
 */
export function buildPrintHtmlDocument(input: PrintHtmlInput): string {
	const htmlClasses = normalizeHtmlClassesForPrint(input.htmlClassName);
	const htmlStyle = sanitizeInlineStyleForPrint(input.htmlStyleAttr);
	const bodyClasses = normalizeBodyClassesForPrint(input.bodyClassName);
	const bodyStyle = sanitizeInlineStyleForPrint(input.bodyStyleAttr);

	const previewClasses = [
		'markdown-preview-view',
		'markdown-rendered',
		...input.noteCssClasses,
	].join(' ');

	return `<!DOCTYPE html>
<html${htmlClasses ? ` class="${escapeHtmlAttr(htmlClasses)}"` : ''}${htmlStyle ? ` style="${escapeHtmlAttr(htmlStyle)}"` : ''}>
<head>
	<meta charset="utf-8">
	<style>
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
	</style>
	${input.stylesHtml}
</head>
<body class="${escapeHtmlAttr(bodyClasses)}"${bodyStyle ? ` style="${escapeHtmlAttr(bodyStyle)}"` : ''}>
	${input.globalSvgDefsHtml}
	<div class="print">
		<div class="${escapeHtmlAttr(previewClasses)}">
			<div class="markdown-preview-sizer markdown-preview-section">
				${input.sizerHtml}
			</div>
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

/**
 * Render an HTML string to PDF bytes via an offscreen Electron `<webview>`.
 */
export function printHtmlInHiddenWebview(params: {
	htmlContent: string;
	settings: NativePdfPreviewSettings;
	doc: Document;
	win: Window;
	timeoutMs?: number;
}): Promise<Uint8Array> {
	const { htmlContent, settings, doc, win, timeoutMs = 25000 } = params;
	const pageDim = getPageDimensionsMm(settings.pageSize, settings.landscape);
	const printOptions = buildElectronPrintOptions(settings);

	return new Promise((resolve, reject) => {
		const webview = createEl('webview' as 'div', {
			cls: 'native-pdf-preview-webview',
		}) as unknown as ElectronWebviewElement;

		webview.setCssProps({
			width: `${pageDim.width}mm`,
			height: `${pageDim.height}mm`,
		});
		webview.setAttribute('nodeintegration', 'false');
		webview.setAttribute('webpreferences', 'contextIsolation=true');

		const htmlBlob = new Blob([htmlContent], {
			type: 'text/html;charset=utf-8',
		});
		const htmlBlobUrl = URL.createObjectURL(htmlBlob);

		let settled = false;
		let timeoutId = 0;
		let phase = 'waiting for did-finish-load';

		const cleanup = () => {
			win.clearTimeout(timeoutId);
			URL.revokeObjectURL(htmlBlobUrl);
			webview.remove();
		};

		const succeed = (data: Uint8Array) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(data);
		};

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		};

		timeoutId = win.setTimeout(() => {
			fail(new Error(`PDF rendering timed out in offscreen webview (${phase}).`));
		}, timeoutMs);

		webview.addEventListener('did-finish-load', () => {
			void (async () => {
				try {
					phase = 'waiting for fonts and images';
					await webview.executeJavaScript(`
						Promise.race([
							Promise.all([
								document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve(),
								...Array.from(document.images).map((img) => {
									if (img.complete) return Promise.resolve();
									return new Promise((res) => {
										const timer = setTimeout(res, 2500);
										img.addEventListener('load', () => { clearTimeout(timer); res(); }, { once: true });
										img.addEventListener('error', () => { clearTimeout(timer); res(); }, { once: true });
									});
								})
							]),
							new Promise((res) => setTimeout(res, 3500))
						]);
					`);

					await new Promise<void>((r) => win.setTimeout(r, 80));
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
		});

		webview.addEventListener('did-fail-load', (event: Event) => {
			const failEvent = event as Event & { errorDescription?: string };
			fail(
				new Error(
					`Webview failed to load: ${failEvent.errorDescription ?? 'unknown error'}`
				)
			);
		});

		webview.setAttribute('src', htmlBlobUrl);
		doc.body.appendChild(webview);
	});
}
