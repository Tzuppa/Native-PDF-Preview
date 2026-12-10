import { Plugin, WorkspaceLeaf } from 'obsidian';
import { DEFAULT_SETTINGS, PdfPreviewSettingTab } from './settings';
import { NativePdfPreviewSettings } from './types';
import {
	PdfPreviewView,
	VIEW_TYPE_PDF_PREVIEW,
} from './ui/pdfPreviewView';

/**
 * Plugin entry point managing lifecycle, settings persistence, and commands.
 */
export default class NativePdfPreviewPlugin extends Plugin {
	settings!: NativePdfPreviewSettings;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(
			VIEW_TYPE_PDF_PREVIEW,
			(leaf) => new PdfPreviewView(leaf, this)
		);

		this.addRibbonIcon('file-text', 'Open live preview', () => {
			void this.activateView();
		});

		this.addCommand({
			id: 'open-preview',
			name: 'Open live preview',
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: 'refresh-preview',
			name: 'Refresh preview',
			callback: () => {
				this.refreshOpenViews();
			},
		});

		this.addSettingTab(new PdfPreviewSettingTab(this.app, this));
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<NativePdfPreviewSettings> | null
		);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	refreshOpenViews(): void {
		const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_PDF_PREVIEW);
		for (const leaf of leaves) {
			if (leaf.view instanceof PdfPreviewView) {
				leaf.view.syncToolbarControls();
				leaf.view.resetDebounceTimer();
				void leaf.view.generatePdfPreview();
			}
		}
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		const leaves = workspace.getLeavesOfType(VIEW_TYPE_PDF_PREVIEW);
		let leaf: WorkspaceLeaf | null = leaves[0] ?? null;

		if (!leaf) {
			leaf = workspace.getLeaf('split', 'vertical');
			await leaf.setViewState({
				type: VIEW_TYPE_PDF_PREVIEW,
				active: true,
			});
		}

		if (leaf) {
			workspace.setActiveLeaf(leaf, { focus: true });
		}
	}
}
