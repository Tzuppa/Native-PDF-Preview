import { PdfMarginType, PdfPageSize } from '../types';

interface PageDimensionsMm {
	width: number;
	height: number;
}

const PAGE_DIMENSIONS_MM: Record<PdfPageSize, PageDimensionsMm> = {
	A3: { width: 297, height: 420 },
	A4: { width: 210, height: 297 },
	A5: { width: 148, height: 210 },
	Legal: { width: 215.9, height: 355.6 },
	Letter: { width: 215.9, height: 279.4 },
	Tabloid: { width: 279.4, height: 431.8 },
};

const CHROMIUM_DEFAULT_MARGIN_MM = 10.16; // 0.4 in
const CHROMIUM_PRINTABLE_MARGIN_MM = 4.0;

/**
 * Convert millimeters to inches for Electron's printToPDF custom margins.
 */
export function mmToInches(mm: number): number {
	return Math.max(0, mm) / 25.4;
}

/**
 * Return page width and height in millimeters, accounting for landscape orientation.
 */
export function getPageDimensionsMm(
	pageSize: PdfPageSize,
	landscape: boolean
): PageDimensionsMm {
	const base = PAGE_DIMENSIONS_MM[pageSize] ?? PAGE_DIMENSIONS_MM.A4;
	return landscape
		? { width: base.height, height: base.width }
		: { width: base.width, height: base.height };
}

/**
 * Resolve horizontal margins in millimeters for a given margin mode.
 */
export function getHorizontalMarginsMm(
	marginType: PdfMarginType,
	leftMm: number,
	rightMm: number
): { left: number; right: number } {
	switch (marginType) {
		case 'none':
			return { left: 0, right: 0 };
		case 'printableArea':
			return {
				left: CHROMIUM_PRINTABLE_MARGIN_MM,
				right: CHROMIUM_PRINTABLE_MARGIN_MM,
			};
		case 'custom':
			return {
				left: Math.max(0, leftMm),
				right: Math.max(0, rightMm),
			};
		case 'default':
		default:
			return {
				left: CHROMIUM_DEFAULT_MARGIN_MM,
				right: CHROMIUM_DEFAULT_MARGIN_MM,
			};
	}
}

/**
 * Compute the CSS layout width (in mm) that matches Chromium's printToPDF viewport width.
 */
export function computePrintableWidthMm(options: {
	pageSize: PdfPageSize;
	landscape: boolean;
	marginType: PdfMarginType;
	marginLeftMm: number;
	marginRightMm: number;
	pdfScale: number;
}): number {
	const page = getPageDimensionsMm(options.pageSize, options.landscape);
	const margins = getHorizontalMarginsMm(
		options.marginType,
		options.marginLeftMm,
		options.marginRightMm
	);
	const rawPrintableMm = Math.max(40, page.width - margins.left - margins.right);
	const clampedScale = Math.min(2, Math.max(0.1, options.pdfScale));
	return Number((rawPrintableMm / clampedScale).toFixed(2));
}
