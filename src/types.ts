export type PdfPageSize = 'A3' | 'A4' | 'A5' | 'Legal' | 'Letter' | 'Tabloid';

export type PdfMarginType = 'default' | 'none' | 'printableArea' | 'custom';

export interface NativePdfPreviewSettings {
	pageSize: PdfPageSize;
	landscape: boolean;
	marginType: PdfMarginType;
	marginTopMm: number;
	marginBottomMm: number;
	marginLeftMm: number;
	marginRightMm: number;
	pdfScale: number;
	zoomScale: number;
	includeTitle: boolean;
	autoRefresh: boolean;
	refreshDebounceMs: number;
}

export interface PdfJsViewport {
	width: number;
	height: number;
}

export interface PdfJsRenderTask {
	promise: Promise<void>;
}

export interface PdfJsPage {
	getViewport(params: { scale: number }): PdfJsViewport;
	render(params: {
		canvasContext: CanvasRenderingContext2D;
		transform: number[] | null;
		viewport: PdfJsViewport;
	}): PdfJsRenderTask;
}

export interface PdfJsDocument {
	numPages: number;
	getPage(pageNumber: number): Promise<PdfJsPage>;
	destroy?: () => Promise<void> | void;
}

export interface PdfJsLib {
	getDocument(src: { data: Uint8Array }): { promise: Promise<PdfJsDocument> };
}

export interface ElectronPrintMargins {
	marginType: PdfMarginType;
	top?: number;
	bottom?: number;
	left?: number;
	right?: number;
}

export interface ElectronPrintToPdfOptions {
	printBackground: boolean;
	pageSize: PdfPageSize;
	landscape: boolean;
	scale: number;
	margins: ElectronPrintMargins;
}

export interface ElectronWebviewElement extends HTMLElement {
	executeJavaScript(code: string): Promise<unknown>;
	printToPDF(options: ElectronPrintToPdfOptions): Promise<Uint8Array>;
}

export interface ExcalidrawExportSettings {
	withBackground: boolean;
	withTheme: boolean;
	isMask?: boolean;
}

export interface ExcalidrawAutomateApi {
	reset(): void;
	getExportSettings(
		withBackground: boolean,
		withTheme: boolean
	): ExcalidrawExportSettings;
	createSVG(
		templatePath?: string,
		embedFont?: boolean,
		exportSettings?: ExcalidrawExportSettings,
		loader?: unknown,
		theme?: string,
		padding?: number
	): Promise<SVGSVGElement | null>;
}

export interface ExcalidrawPluginSettingsLike {
	width?: string;
	matchTheme?: boolean;
	exportWithBackground?: boolean;
}

export interface ExcalidrawPluginLike {
	ea?: ExcalidrawAutomateApi;
	settings?: ExcalidrawPluginSettingsLike;
}
