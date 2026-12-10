import { App, PluginSettingTab, Setting } from 'obsidian';
import type NativePdfPreviewPlugin from './main';
import {
	NativePdfPreviewSettings,
	PdfMarginType,
	PdfPageSize,
} from './types';

export const DEFAULT_SETTINGS: NativePdfPreviewSettings = {
	pageSize: 'A4',
	landscape: false,
	marginType: 'default',
	marginTopMm: 10,
	marginBottomMm: 10,
	marginLeftMm: 10,
	marginRightMm: 10,
	pdfScale: 1.0,
	zoomScale: 1.25,
	includeTitle: true,
	autoRefresh: true,
	refreshDebounceMs: 900,
};

/**
 * Settings tab mirroring Obsidian's native PDF export parameters.
 */
export class PdfPreviewSettingTab extends PluginSettingTab {
	plugin: NativePdfPreviewPlugin;

	constructor(app: App, plugin: NativePdfPreviewPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Include file name as title')
			.setDesc('Prepend the note file name as a heading, matching native PDF export.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.includeTitle)
					.onChange(async (value) => {
						this.plugin.settings.includeTitle = value;
						await this.plugin.saveSettings();
						this.plugin.refreshOpenViews();
					})
			);

		new Setting(containerEl)
			.setName('Page size')
			.setDesc('Paper format used for pagination and page breaks.')
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({
						A4: 'A4',
						Letter: 'Letter',
						Legal: 'Legal',
						A3: 'A3',
						A5: 'A5',
						Tabloid: 'Tabloid',
					})
					.setValue(this.plugin.settings.pageSize)
					.onChange(async (value) => {
						this.plugin.settings.pageSize = value as PdfPageSize;
						await this.plugin.saveSettings();
						this.plugin.refreshOpenViews();
					})
			);

		new Setting(containerEl)
			.setName('Landscape orientation')
			.setDesc('Use landscape page orientation instead of portrait.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.landscape)
					.onChange(async (value) => {
						this.plugin.settings.landscape = value;
						await this.plugin.saveSettings();
						this.plugin.refreshOpenViews();
					})
			);

		new Setting(containerEl)
			.setName('Margins')
			.setDesc('Page margin preset matching Obsidian native PDF export.')
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({
						default: 'Default',
						printableArea: 'Minimum',
						none: 'None',
						custom: 'Custom (mm)',
					})
					.setValue(this.plugin.settings.marginType)
					.onChange(async (value) => {
						this.plugin.settings.marginType = value as PdfMarginType;
						await this.plugin.saveSettings();
						this.display();
						this.plugin.refreshOpenViews();
					})
			);

		if (this.plugin.settings.marginType === 'custom') {
			this.addMarginField(containerEl, 'Top margin (mm)', 'marginTopMm');
			this.addMarginField(containerEl, 'Bottom margin (mm)', 'marginBottomMm');
			this.addMarginField(containerEl, 'Left margin (mm)', 'marginLeftMm');
			this.addMarginField(containerEl, 'Right margin (mm)', 'marginRightMm');
		}

		new Setting(containerEl)
			.setName('Downscale percent')
			.setDesc('Content scale factor used during PDF generation (100% matches default native export).')
			.addSlider((slider) =>
				slider
					.setLimits(50, 150, 5)
					.setValue(Math.round(this.plugin.settings.pdfScale * 100))
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.pdfScale = Number((value / 100).toFixed(2));
						await this.plugin.saveSettings();
						this.plugin.refreshOpenViews();
					})
			);

		new Setting(containerEl)
			.setName('Auto-refresh on edits')
			.setDesc('Automatically re-render the preview when the active note, embeds, or CSS snippets change.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoRefresh)
					.onChange(async (value) => {
						this.plugin.settings.autoRefresh = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Refresh delay (ms)')
			.setDesc('Wait time after typing stops before re-rendering the PDF preview.')
			.addText((text) =>
				text
					.setPlaceholder('900')
					.setValue(String(this.plugin.settings.refreshDebounceMs))
					.onChange(async (value) => {
						const parsed = Number.parseInt(value, 10);
						if (!Number.isNaN(parsed) && parsed >= 200 && parsed <= 5000) {
							this.plugin.settings.refreshDebounceMs = parsed;
							await this.plugin.saveSettings();
						}
					})
			);
	}

	private addMarginField(
		containerEl: HTMLElement,
		name: string,
		key: 'marginTopMm' | 'marginBottomMm' | 'marginLeftMm' | 'marginRightMm'
	): void {
		new Setting(containerEl)
			.setName(name)
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings[key]))
					.onChange(async (value) => {
						const parsed = Number.parseFloat(value);
						if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 100) {
							this.plugin.settings[key] = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshOpenViews();
						}
					})
			);
	}
}
