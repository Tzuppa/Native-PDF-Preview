import {
	App,
	Component,
	debounce,
	ItemView,
	loadPdfJs,
	MarkdownView,
	Notice,
	TFile,
	WorkspaceLeaf,
} from 'obsidian';
import type NativePdfPreviewPlugin from '../main';
import {
	PdfJsDocument,
	PdfJsLib,
	PdfJsPage,
	PdfJsViewport,
	PdfMarginType,
	PdfPageSize,
} from '../types';
import { computePrintableWidthMm } from '../utils/geometry';
import { renderMarkdownForPrint } from '../utils/markdown';
import { OffscreenWebviewPrinter } from '../utils/pdfRenderer';
import {
	collectDocumentStylesHtmlCached,
	StylesHtmlCache,
} from '../utils/styles';

export const VIEW_TYPE_PDF_PREVIEW = 'native-pdf-preview-view';

/**
 * Side-pane view rendering a live native Chromium PDF preview with exact page breaks.
 */
export class PdfPreviewView extends ItemView {
	plugin: NativePdfPreviewPlugin;
	currentFile: TFile | null = null;
	scrollContainerEl!: HTMLElement;
	statusEl!: HTMLElement;
	scaleInputEl!: HTMLInputElement;
	zoomInputEl!: HTMLInputElement;
	titleToggleBtn!: HTMLButtonElement;
	orientationBtn!: HTMLButtonElement;
	pageSizeSelect!: HTMLSelectElement;
	marginSelect!: HTMLSelectElement;

	private pdfjsLib: PdfJsLib | null = null;
	private pdfJsPromise: Promise<PdfJsLib> | null = null;
	private isRendering = false;
	private pendingRender = false;
	private isClosed = false;
	private renderSeq = 0;
	private lastPdfBytes: Uint8Array | null = null;
	private activePdfDoc: PdfJsDocument | null = null;
	private pageObserver: IntersectionObserver | null = null;
	private embeddedFiles = new Set<string>();
	private assetCache = new Map<string, string>();
	private stylesCache: StylesHtmlCache | null = null;
	private liveDraft: { path: string; content: string } | null = null;
	private debouncedRefreshFn: ReturnType<typeof debounce> | null = null;
	private webviewPrinter = new OffscreenWebviewPrinter();

	constructor(leaf: WorkspaceLeaf, plugin: NativePdfPreviewPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_PDF_PREVIEW;
	}

	getDisplayText(): string {
		return this.currentFile
			? `PDF preview: ${this.currentFile.basename}`
			: 'Native PDF preview';
	}

	getIcon(): string {
		return 'file-text';
	}

	private scheduleRefresh(): void {
		if (!this.debouncedRefreshFn) {
			this.debouncedRefreshFn = debounce(
				() => {
					void this.generatePdfPreview();
				},
				this.plugin.settings.refreshDebounceMs,
				true
			);
		}
		this.debouncedRefreshFn();
	}

	public resetDebounceTimer(): void {
		this.debouncedRefreshFn = null;
	}

	private async getPdfJs(): Promise<PdfJsLib> {
		if (this.pdfjsLib) return this.pdfjsLib;
		if (!this.pdfJsPromise) {
			this.pdfJsPromise = loadPdfJs() as Promise<PdfJsLib>;
		}
		this.pdfjsLib = await this.pdfJsPromise;
		return this.pdfjsLib;
	}

	async onOpen(): Promise<void> {
		this.isClosed = false;
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass('native-pdf-preview-container');

		this.buildToolbar(container);

		this.scrollContainerEl = container.createDiv({
			cls: 'native-pdf-preview-scroll',
		});

		// Preload PDF.js and warm up offscreen webview concurrently while markdown & stylesheets render
		void this.getPdfJs().catch((err) => {
			console.error('Failed to load PDF.js:', err);
		});
		this.webviewPrinter.warmup(this.containerEl.ownerDocument);

		this.registerEvents();

		const activeFile = this.app.workspace.getActiveFile();
		if (activeFile && activeFile.extension === 'md') {
			this.currentFile = activeFile;
			this.updateHeaderTitle();
			await this.generatePdfPreview();
		} else {
			this.statusEl.setText('Open a Markdown note to preview.');
		}
	}

	private buildToolbar(container: HTMLElement): void {
		const toolbar = container.createDiv({
			cls: 'native-pdf-preview-toolbar',
		});

		this.statusEl = toolbar.createSpan({
			text: 'Loading PDF engine...',
			cls: 'native-pdf-preview-status',
		});

		const controls = toolbar.createDiv({
			cls: 'native-pdf-preview-controls',
		});

		this.pageSizeSelect = controls.createEl('select', {
			cls: 'native-pdf-preview-select',
			attr: { 'aria-label': 'Page size' },
		});
		for (const size of ['A4', 'Letter', 'Legal', 'A3', 'A5', 'Tabloid'] as PdfPageSize[]) {
			const opt = this.pageSizeSelect.createEl('option', {
				text: size,
				value: size,
			});
			if (size === this.plugin.settings.pageSize) {
				opt.selected = true;
			}
		}
		this.pageSizeSelect.addEventListener('change', () => {
			this.plugin.settings.pageSize = this.pageSizeSelect.value as PdfPageSize;
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});

		this.marginSelect = controls.createEl('select', {
			cls: 'native-pdf-preview-select',
			attr: { 'aria-label': 'Margins' },
		});
		const marginOptions: Array<{ value: PdfMarginType; label: string }> = [
			{ value: 'default', label: 'Default margins' },
			{ value: 'printableArea', label: 'Minimum margins' },
			{ value: 'none', label: 'No margins' },
			{ value: 'custom', label: 'Custom margins' },
		];
		for (const m of marginOptions) {
			const opt = this.marginSelect.createEl('option', {
				text: m.label,
				value: m.value,
			});
			if (m.value === this.plugin.settings.marginType) {
				opt.selected = true;
			}
		}
		this.marginSelect.addEventListener('change', () => {
			this.plugin.settings.marginType = this.marginSelect.value as PdfMarginType;
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});

		this.orientationBtn = controls.createEl('button', {
			text: this.plugin.settings.landscape ? 'Landscape' : 'Portrait',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Toggle portrait or landscape orientation' },
		});
		this.orientationBtn.addEventListener('click', () => {
			this.plugin.settings.landscape = !this.plugin.settings.landscape;
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});

		this.titleToggleBtn = controls.createEl('button', {
			text: 'Title',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Include file name as title' },
		});
		this.titleToggleBtn.toggleClass('is-active', this.plugin.settings.includeTitle);
		this.titleToggleBtn.addEventListener('click', () => {
			this.plugin.settings.includeTitle = !this.plugin.settings.includeTitle;
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});

		const scaleGroup = controls.createDiv({ cls: 'native-pdf-preview-group' });
		const scaleDownBtn = scaleGroup.createEl('button', {
			text: 'A-',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Decrease PDF content scale' },
		});
		this.scaleInputEl = this.createPercentInput(
			scaleGroup,
			Math.round(this.plugin.settings.pdfScale * 100),
			50,
			150,
			'PDF content scale percent',
			(nextRatio) => {
				if (nextRatio === this.plugin.settings.pdfScale) return;
				this.plugin.settings.pdfScale = nextRatio;
				this.syncToolbarControls();
				void this.plugin.saveSettings();
				void this.generatePdfPreview();
			}
		);
		const scaleUpBtn = scaleGroup.createEl('button', {
			text: 'A+',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Increase PDF content scale' },
		});

		scaleDownBtn.addEventListener('click', () => {
			this.plugin.settings.pdfScale = Math.max(
				0.5,
				Number((this.plugin.settings.pdfScale - 0.05).toFixed(2))
			);
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});
		scaleUpBtn.addEventListener('click', () => {
			this.plugin.settings.pdfScale = Math.min(
				1.5,
				Number((this.plugin.settings.pdfScale + 0.05).toFixed(2))
			);
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.generatePdfPreview();
		});

		const zoomGroup = controls.createDiv({ cls: 'native-pdf-preview-group' });
		const zoomOutBtn = zoomGroup.createEl('button', {
			text: '-',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Zoom out preview' },
		});
		this.zoomInputEl = this.createPercentInput(
			zoomGroup,
			Math.round(this.plugin.settings.zoomScale * 100),
			50,
			300,
			'Preview zoom percent',
			(nextRatio) => {
				if (nextRatio === this.plugin.settings.zoomScale) return;
				this.plugin.settings.zoomScale = nextRatio;
				this.syncToolbarControls();
				void this.plugin.saveSettings();
				void this.rerenderCachedPdfPages();
			}
		);
		const zoomInBtn = zoomGroup.createEl('button', {
			text: '+',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Zoom in preview' },
		});

		zoomOutBtn.addEventListener('click', () => {
			this.plugin.settings.zoomScale = Math.max(
				0.5,
				Number((this.plugin.settings.zoomScale - 0.1).toFixed(2))
			);
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.rerenderCachedPdfPages();
		});
		zoomInBtn.addEventListener('click', () => {
			this.plugin.settings.zoomScale = Math.min(
				3.0,
				Number((this.plugin.settings.zoomScale + 0.1).toFixed(2))
			);
			this.syncToolbarControls();
			void this.plugin.saveSettings();
			void this.rerenderCachedPdfPages();
		});

		const refreshBtn = controls.createEl('button', {
			text: 'Refresh',
			cls: 'native-pdf-preview-btn',
			attr: { title: 'Re-render live PDF preview' },
		});
		refreshBtn.addEventListener('click', () => {
			this.assetCache.clear();
			this.stylesCache = null;
			this.webviewPrinter.dispose();
			void this.generatePdfPreview();
		});

		const exportBtn = controls.createEl('button', {
			text: 'Export PDF',
			cls: 'mod-cta native-pdf-preview-btn',
			attr: { title: 'Open Obsidian native PDF export for the current note' },
		});
		exportBtn.addEventListener('click', () => {
			void this.triggerNativePdfExport();
		});
	}

	private createPercentInput(
		parent: HTMLElement,
		initialPercent: number,
		minPercent: number,
		maxPercent: number,
		ariaLabel: string,
		onCommit: (ratio: number) => void
	): HTMLInputElement {
		const input = parent.createEl('input', {
			type: 'number',
			value: String(initialPercent),
			cls: 'native-pdf-preview-percent-input',
			attr: {
				min: String(minPercent),
				max: String(maxPercent),
				step: '1',
				'aria-label': ariaLabel,
				title: ariaLabel,
			},
		});
		parent.createSpan({
			text: '%',
			cls: 'native-pdf-preview-percent-unit',
		});

		const commit = () => {
			const parsed = Number.parseFloat(input.value.trim());
			if (!Number.isFinite(parsed)) {
				this.syncToolbarControls();
				return;
			}
			const clamped = Math.min(maxPercent, Math.max(minPercent, Math.round(parsed)));
			input.value = String(clamped);
			onCommit(Number((clamped / 100).toFixed(2)));
		};

		input.addEventListener('change', commit);
		input.addEventListener('keydown', (evt) => {
			if (evt.key === 'Enter') {
				evt.preventDefault();
				commit();
				input.blur();
			} else if (evt.key === 'Escape') {
				this.syncToolbarControls();
				input.blur();
			}
		});
		input.addEventListener('focus', () => {
			input.select();
		});

		return input;
	}

	public syncToolbarControls(): void {
		if (!this.pageSizeSelect) return;
		this.pageSizeSelect.value = this.plugin.settings.pageSize;
		this.marginSelect.value = this.plugin.settings.marginType;
		this.orientationBtn.setText(
			this.plugin.settings.landscape ? 'Landscape' : 'Portrait'
		);
		this.titleToggleBtn.toggleClass(
			'is-active',
			this.plugin.settings.includeTitle
		);
		this.scaleInputEl.value = String(
			Math.round(this.plugin.settings.pdfScale * 100)
		);
		this.zoomInputEl.value = String(
			Math.round(this.plugin.settings.zoomScale * 100)
		);
	}

	private registerEvents(): void {
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf?.view instanceof MarkdownView && leaf.view.file) {
					this.switchToFile(leaf.view.file);
				}
			})
		);

		this.registerEvent(
			this.app.workspace.on('file-open', (file) => {
				if (file && file.extension === 'md') {
					this.switchToFile(file);
				}
			})
		);

		this.registerEvent(
			this.app.workspace.on('quick-preview', (file, data) => {
				if (!this.plugin.settings.autoRefresh) return;
				if (file.path === this.currentFile?.path) {
					this.liveDraft = { path: file.path, content: data };
					this.statusEl.setText('Edits detected, rendering...');
					this.scheduleRefresh();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (!this.plugin.settings.autoRefresh) return;
				if (!(file instanceof TFile)) return;

				if (file.path === this.currentFile?.path) {
					this.liveDraft = null;
					this.statusEl.setText('File saved, rendering...');
					this.scheduleRefresh();
				} else if (this.embeddedFiles.has(file.path)) {
					this.assetCache.delete(file.path);
					this.statusEl.setText('Embedded file updated, rendering...');
					this.scheduleRefresh();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.assetCache.delete(oldPath);
				if (file.path === this.currentFile?.path) {
					this.updateHeaderTitle();
					if (this.plugin.settings.autoRefresh) {
						this.scheduleRefresh();
					}
				} else if (
					this.plugin.settings.autoRefresh &&
					this.embeddedFiles.has(oldPath)
				) {
					this.scheduleRefresh();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				this.assetCache.delete(file.path);
				if (
					this.plugin.settings.autoRefresh &&
					this.embeddedFiles.has(file.path)
				) {
					this.scheduleRefresh();
				}
			})
		);

		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				if (!this.plugin.settings.autoRefresh) return;
				if (file.path === this.currentFile?.path) {
					this.scheduleRefresh();
				}
			})
		);

		this.registerEvent(
			this.app.workspace.on('css-change', () => {
				this.assetCache.clear();
				this.stylesCache = null;
				if (this.currentFile) {
					this.statusEl.setText('Styles updated, rendering...');
					this.scheduleRefresh();
				}
			})
		);
	}

	private async triggerNativePdfExport(): Promise<void> {
		if (!this.currentFile) {
			new Notice('Open a Markdown note to export.');
			return;
		}

		const targetPath = this.currentFile.path;
		const markdownLeaves = this.app.workspace.getLeavesOfType('markdown');
		let targetLeaf = markdownLeaves.find(
			(leaf) =>
				leaf.view instanceof MarkdownView &&
				leaf.view.file?.path === targetPath
		);

		if (!targetLeaf) {
			targetLeaf = this.app.workspace.getLeaf('tab');
			await targetLeaf.openFile(this.currentFile);
		}

		this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });

		const appWithCommands = this.app as App & {
			commands?: { executeCommandById?: (id: string) => boolean };
		};
		const executed =
			appWithCommands.commands?.executeCommandById?.('workspace:export-pdf') ??
			false;
		if (!executed) {
			new Notice('Could not trigger Obsidian native PDF export.');
		}
	}

	private switchToFile(file: TFile): void {
		if (this.currentFile?.path === file.path) return;
		this.currentFile = file;
		this.liveDraft = null;
		this.lastPdfBytes = null;
		this.embeddedFiles.clear();
		this.updateHeaderTitle();
		this.scrollContainerEl.scrollTop = 0;
		this.scrollContainerEl.scrollLeft = 0;
		void this.generatePdfPreview();
	}

	private updateHeaderTitle(): void {
		const leafWithUpdate = this.leaf as WorkspaceLeaf & {
			updateHeader?: () => void;
		};
		leafWithUpdate.updateHeader?.();
	}

	private async cleanupPdfViewerResources(): Promise<void> {
		if (this.pageObserver) {
			this.pageObserver.disconnect();
			this.pageObserver = null;
		}
		if (this.activePdfDoc) {
			const docToDestroy = this.activePdfDoc;
			this.activePdfDoc = null;
			await docToDestroy.destroy?.();
		}
	}

	private async rerenderCachedPdfPages(): Promise<void> {
		if (!this.lastPdfBytes) {
			await this.generatePdfPreview();
			return;
		}

		const seq = ++this.renderSeq;
		await this.renderPdfBytesToDom(this.lastPdfBytes, seq);
	}

	private async renderPdfBytesToDom(
		pdfBytes: Uint8Array,
		expectedSeq: number
	): Promise<number> {
		if (this.isClosed) return 0;

		const pdfjsLib = await this.getPdfJs();
		if (this.isClosed || expectedSeq !== this.renderSeq) return 0;

		const previousScrollTop = this.scrollContainerEl.scrollTop;
		const previousScrollLeft = this.scrollContainerEl.scrollLeft;
		const viewportHeight = Math.max(this.scrollContainerEl.clientHeight, 800);

		const loadingTask = pdfjsLib.getDocument({ data: pdfBytes });
		const pdfDoc: PdfJsDocument = await loadingTask.promise;

		if (this.isClosed || expectedSeq !== this.renderSeq) {
			await pdfDoc.destroy?.();
			return pdfDoc.numPages;
		}

		const pageEntries: Array<{
			pageNum: number;
			page: PdfJsPage;
			viewport: PdfJsViewport;
			wrapper: HTMLElement;
			canvas: HTMLCanvasElement;
			rendered: boolean;
		}> = [];

		const zoomScale = this.plugin.settings.zoomScale;
		const pageMetadata = await Promise.all(
			Array.from({ length: pdfDoc.numPages }, async (_, idx) => {
				const pageNum = idx + 1;
				const page = await pdfDoc.getPage(pageNum);
				const viewport = page.getViewport({ scale: zoomScale });
				return { pageNum, page, viewport };
			})
		);

		if (this.isClosed || expectedSeq !== this.renderSeq) {
			await pdfDoc.destroy?.();
			return pdfDoc.numPages;
		}

		const fragment = createFragment();
		const win = this.containerEl.win;
		const dpr = win.devicePixelRatio || 1;

		// Scroll container CSS padding-top is 20px and vertical gap is 16px
		let currentTop = 20;
		const visibleRangeTop = Math.max(0, previousScrollTop - 400);
		const visibleRangeBottom = previousScrollTop + viewportHeight + 400;
		const priorityIndices: number[] = [];

		for (let i = 0; i < pageMetadata.length; i++) {
			const item = pageMetadata[i];
			if (!item) continue;
			const cssWidth = Math.floor(item.viewport.width);
			const cssHeight = Math.floor(item.viewport.height);

			const pageWrapper = fragment.createDiv({
				cls: 'native-pdf-preview-page',
			});
			pageWrapper.setCssProps({
				width: `${cssWidth}px`,
				height: `${cssHeight}px`,
			});
			pageWrapper.dataset.pageIndex = String(i);

			const badge = pageWrapper.createDiv({
				text: `Page ${item.pageNum} / ${pdfDoc.numPages}`,
				cls: 'native-pdf-preview-badge',
			});
			badge.setAttribute('aria-hidden', 'true');

			const canvas = pageWrapper.createEl('canvas', {
				cls: 'native-pdf-preview-canvas',
			});

			const pageBottom = currentTop + cssHeight;
			if (pageBottom >= visibleRangeTop && currentTop <= visibleRangeBottom) {
				priorityIndices.push(i);
			}
			currentTop = pageBottom + 16;

			pageEntries.push({
				pageNum: item.pageNum,
				page: item.page,
				viewport: item.viewport,
				wrapper: pageWrapper,
				canvas,
				rendered: false,
			});
		}

		if (priorityIndices.length === 0 && pageEntries.length > 0) {
			priorityIndices.push(0);
			if (pageEntries.length > 1) {
				priorityIndices.push(1);
			}
		}

		const inFlight = new Set<number>();
		const renderSinglePage = async (idx: number): Promise<void> => {
			const entry = pageEntries[idx];
			if (
				!entry ||
				entry.rendered ||
				inFlight.has(idx) ||
				this.isClosed ||
				expectedSeq !== this.renderSeq
			) {
				return;
			}
			inFlight.add(idx);
			try {
				const context = entry.canvas.getContext('2d');
				if (!context) return;

				const cssWidth = Math.floor(entry.viewport.width);
				const cssHeight = Math.floor(entry.viewport.height);
				entry.canvas.width = Math.floor(entry.viewport.width * dpr);
				entry.canvas.height = Math.floor(entry.viewport.height * dpr);
				entry.canvas.setCssProps({
					width: `${cssWidth}px`,
					height: `${cssHeight}px`,
				});

				await entry.page.render({
					canvasContext: context,
					transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
					viewport: entry.viewport,
				}).promise;

				entry.rendered = true;
			} finally {
				inFlight.delete(idx);
			}
		};

		// Render currently visible pages before swapping DOM to avoid flicker
		for (const idx of priorityIndices) {
			if (this.isClosed || expectedSeq !== this.renderSeq) {
				await pdfDoc.destroy?.();
				return pdfDoc.numPages;
			}
			await renderSinglePage(idx);
		}

		if (this.isClosed || expectedSeq !== this.renderSeq) {
			await pdfDoc.destroy?.();
			return pdfDoc.numPages;
		}

		await this.cleanupPdfViewerResources();
		if (this.isClosed || expectedSeq !== this.renderSeq) {
			await pdfDoc.destroy?.();
			return pdfDoc.numPages;
		}

		this.activePdfDoc = pdfDoc;
		this.scrollContainerEl.replaceChildren(fragment);
		this.scrollContainerEl.scrollTop = previousScrollTop;
		this.scrollContainerEl.scrollLeft = previousScrollLeft;

		// Lazily render remaining offscreen pages sequentially as the user scrolls
		const remaining = pageEntries.filter((entry) => !entry.rendered);
		const ObserverCtor = (
			win as Window & {
				IntersectionObserver?: typeof IntersectionObserver;
			}
		).IntersectionObserver;
		if (remaining.length > 0 && ObserverCtor) {
			let lazyQueue: Promise<void> = Promise.resolve();
			const observer = new ObserverCtor(
				(entries) => {
					if (this.isClosed || expectedSeq !== this.renderSeq) {
						observer.disconnect();
						return;
					}
					for (const obsEntry of entries) {
						if (!obsEntry.isIntersecting) continue;
						const target = obsEntry.target as HTMLElement;
						const idxStr = target.dataset.pageIndex;
						if (idxStr === undefined) continue;
						const idx = Number.parseInt(idxStr, 10);
						if (!Number.isNaN(idx)) {
							observer.unobserve(target);
							lazyQueue = lazyQueue.then(() => renderSinglePage(idx));
						}
					}
				},
				{
					root: this.scrollContainerEl,
					rootMargin: '1200px 0px',
				}
			);
			this.pageObserver = observer;
			for (const entry of remaining) {
				observer.observe(entry.wrapper);
			}
		} else {
			for (let i = 0; i < pageEntries.length; i++) {
				if (!pageEntries[i]?.rendered) {
					await renderSinglePage(i);
				}
			}
		}

		return pdfDoc.numPages;
	}

	async generatePdfPreview(): Promise<void> {
		if (!this.currentFile || this.isClosed) return;

		if (this.isRendering) {
			this.pendingRender = true;
			return;
		}

		this.isRendering = true;
		this.pendingRender = false;
		const seq = ++this.renderSeq;
		const targetFile = this.currentFile;

		this.statusEl.setText(`Rendering ${targetFile.basename}.pdf...`);

		const renderPassComponent = new Component();
		renderPassComponent.load();

		const doc = this.containerEl.ownerDocument;
		const win = this.containerEl.win;

		try {
			const settings = this.plugin.settings;
			const printableWidthMm = computePrintableWidthMm({
				pageSize: settings.pageSize,
				landscape: settings.landscape,
				marginType: settings.marginType,
				marginLeftMm: settings.marginLeftMm,
				marginRightMm: settings.marginRightMm,
				pdfScale: settings.pdfScale,
			});

			const rawMarkdown =
				this.liveDraft && this.liveDraft.path === targetFile.path
					? this.liveDraft.content
					: await this.app.vault.cachedRead(targetFile);

			const [rendered, stylesResult] = await Promise.all([
				renderMarkdownForPrint({
					app: this.app,
					file: targetFile,
					rawMarkdown,
					printableWidthMm,
					includeTitle: settings.includeTitle,
					renderComp: renderPassComponent,
					doc,
					win,
					assetCache: this.assetCache,
				}),
				collectDocumentStylesHtmlCached(
					doc,
					win,
					this.assetCache,
					this.stylesCache
				),
			]);

			if (this.isClosed || this.currentFile?.path !== targetFile.path) {
				return;
			}

			this.stylesCache = stylesResult;
			this.embeddedFiles = rendered.embeddedFiles;

			const pdfBytes = await this.webviewPrinter.print({
				input: {
					htmlClassName: doc.documentElement.className,
					htmlStyleAttr: doc.documentElement.getAttribute('style'),
					htmlFontSizePx: win.getComputedStyle(doc.body).fontSize,
					bodyClassName: doc.body.className,
					bodyStyleAttr: doc.body.getAttribute('style'),
					stylesHtml: stylesResult.stylesHtml,
					sizerHtml: rendered.sizerHtml,
					globalSvgDefsHtml: rendered.globalSvgDefsHtml,
					noteCssClasses: rendered.cssClasses,
				},
				stylesFingerprint: stylesResult.fingerprint,
				settings,
				doc,
				win,
			});

			if (this.isClosed || this.currentFile?.path !== targetFile.path) {
				return;
			}

			this.lastPdfBytes = pdfBytes;
			const numPages = await this.renderPdfBytesToDom(pdfBytes, seq);

			if (!this.isClosed && seq === this.renderSeq) {
				const now = new Date().toLocaleTimeString();
				this.statusEl.setText(`Synced (${now}) — ${numPages} pages`);
			}
		} catch (err) {
			console.error('Native PDF preview error:', err);
			if (!this.isClosed) {
				this.statusEl.setText('Failed to render PDF preview');
				new Notice('Failed to generate PDF preview. Check the developer console.');
			}
		} finally {
			renderPassComponent.unload();
			this.isRendering = false;
			if (this.pendingRender && !this.isClosed) {
				this.pendingRender = false;
				void this.generatePdfPreview();
			}
		}
	}

	async onClose(): Promise<void> {
		this.isClosed = true;
		this.lastPdfBytes = null;
		this.stylesCache = null;
		this.pdfJsPromise = null;
		this.assetCache.clear();
		this.embeddedFiles.clear();
		this.webviewPrinter.dispose();
		await this.cleanupPdfViewerResources();
	}
}
