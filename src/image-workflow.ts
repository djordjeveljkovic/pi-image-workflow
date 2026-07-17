/**
 * ImageWorkflow - Reusable interactive image-collecting component for pi extensions.
 *
 * For each image spec:
 *   - User copies the prompt (or opens it in an editor for manual copy)
 *   - User generates the image externally (Midjourney, DALL-E, etc.) and copies to clipboard
 *   - User pastes the image (tool reads from clipboard)
 *   - User can also skip if they don't want to provide an image
 *
 * Usage:
 *
 *   import { ImageWorkflow, type ImageSpec, type ImageWorkflowResult } from "pi-image-workflow";
 *
 *   const result = await ctx.ui.custom<ImageWorkflowResult | null>(
 *     (tui, theme, _kb, done) => new ImageWorkflow({
 *       title: "Website hero images",
 *       images: [
 *         { id: "hero", purpose: "Landing page hero", prompt: "..." },
 *       ],
 *       theme, tui, refresh: () => tui.requestRender(), done,
 *     }),
 *     { overlay: true, overlayOptions: { anchor: "center", width: "min(96, 95%)", maxHeight: "90%" } },
 *   );
 */

import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	Key,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type TUI,
} from "@earendil-works/pi-tui";

// `readClipboardImage` isn't re-exported from the package's public surface.
// We import the internal file directly via a require rooted in the package
// directory (which bypasses the package's `exports` allowlist).
// Falls back to null if the import fails.
type ReadClipboardImageFn = (opts?: {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
}) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;

let cachedReader: Promise<ReadClipboardImageFn | null> | null = null;
function getReadClipboardImage(): Promise<ReadClipboardImageFn | null> {
	if (cachedReader) return cachedReader;
	cachedReader = (async () => {
		try {
			const { createRequire } = await import("module");
			const { fileURLToPath, pathToFileURL } = await import("url");
			const { dirname } = await import("path");
			const mainUrl = await import.meta.resolve("@earendil-works/pi-coding-agent");
			const pkgDir = dirname(dirname(fileURLToPath(mainUrl)));
			const pkgRequire = createRequire(pathToFileURL(pkgDir + "/index.js").href);
			const mod: { readClipboardImage: ReadClipboardImageFn } = pkgRequire(
				"./dist/utils/clipboard-image.js",
			);
			return mod.readClipboardImage;
		} catch {
			return null;
		}
	})();
	return cachedReader;
}

async function readClipboardImage(): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
	const fn = await getReadClipboardImage();
	if (!fn) return null;
	try {
		return await fn();
	} catch {
		return null;
	}
}

import {
	bytesToBase64,
	type CardStatus,
	type ImageResult,
	type ImageSpec,
	type ImageWorkflowResult,
	type ProvidedImage,
	type SkippedImage,
} from "./types.ts";

// ---------- Per-card state ----------

interface ImageCardState {
	status: CardStatus;
	/** Stored result when status is "provided" or "skipped". */
	result?: ProvidedImage | SkippedImage;
	/** Last error message to display (e.g. "No image in clipboard"). */
	errorMessage?: string;
}

// ---------- Props ----------

export interface ImageWorkflowProps {
	/** Image specs to collect, in order. */
	images: ImageSpec[];
	/** Optional header shown above the first card. */
	title?: string;
	/** Theme instance from pi's ctx.ui.custom() callback. */
	theme: Theme;
	/** TUI instance from pi's ctx.ui.custom() callback. */
	tui: TUI;
	/** Trigger a UI re-render. Typically: () => tui.requestRender() */
	refresh: () => void;
	/** Called once when the user submits or cancels. */
	done: (result: ImageWorkflowResult) => void;
	/** Optional initial tab. */
	initialTab?: number;
}

// ---------- Component ----------

export class ImageWorkflow {
	private props: ImageWorkflowProps;
	private currentTab: number;
	private states: ImageCardState[];
	private results: Map<string, ImageResult>;
	private showEditor: boolean = false;
	private cachedLines: string[] | undefined;
	private cachedWidth = -1;

	constructor(props: ImageWorkflowProps) {
		this.props = props;
		this.currentTab = Math.max(0, Math.min(props.initialTab ?? 0, props.images.length));
		this.states = props.images.map(() => ({ status: "pending" }));
		this.results = new Map();
	}

	// ---------- Component interface ----------

	invalidate(): void {
		this.cachedLines = undefined;
	}

	handleInput(data: string): void {
		// Editor overlay: any key closes it (Esc, Enter, q, etc.)
		if (this.showEditor) {
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter) || data === "q") {
				this.showEditor = false;
				this.invalidate();
				this.props.refresh();
			}
			return;
		}

		// Esc cancels whole workflow from anywhere.
		if (matchesKey(data, Key.escape)) {
			this.submit(true);
			return;
		}

		// Submit tab
		if (this.isSubmitTab()) {
			if (matchesKey(data, Key.enter)) {
				this.submit(false);
			}
			return;
		}

		const spec = this.props.images[this.currentTab];
		if (!spec) return;

		// Tab navigation (between cards)
		if (matchesKey(data, Key.tab)) {
			this.moveTab(1);
			return;
		}
		if (matchesKey(data, Key.shift("tab"))) {
			this.moveTab(-1);
			return;
		}
		if (matchesKey(data, Key.right)) {
			this.moveTab(1);
			return;
		}
		if (matchesKey(data, Key.left)) {
			this.moveTab(-1);
			return;
		}

		// Per-card actions
		const state = this.states[this.currentTab]!;

		// Skip is always available
		if (data === "s" || data === "S") {
			this.skipCurrent();
			return;
		}

		// Open prompt in editor overlay
		if (data === "g" || data === "G" || data === "e" || data === "E") {
			this.showEditor = true;
			this.invalidate();
			this.props.refresh();
			return;
		}

		// Copy prompt + try to paste (combined action — common workflow)
		if (matchesKey(data, Key.enter) || data === "c" || data === "C" || data === "p" || data === "P") {
			void this.copyAndMaybePaste(spec, state, /* forceCopy */ data === "c" || data === "C" || matchesKey(data, Key.enter));
			return;
		}
	}

	async handleInputAsync(data: string): Promise<void> {
		// Same as handleInput but awaits async operations (clipboard).
		// We keep both because handleInput is sync; the async work happens via
		// fire-and-forget + state updates.
		this.handleInput(data);
	}

	render(width: number): string[] {
		const W = Math.max(40, width);
		if (this.cachedLines && this.cachedWidth === W) return this.cachedLines;

		const lines: string[] = [];
		const theme = this.props.theme;

		// Editor overlay takes the whole frame.
		if (this.showEditor) {
			lines.push(...this.renderEditorOverlay(W));
			this.cachedLines = lines;
			this.cachedWidth = W;
			return lines;
		}

		// Top border
		const titlePart = this.props.title ? ` ${this.props.title} ` : " Image Workflow ";
		const titleLen = visibleWidth(titlePart);
		const left = Math.max(0, Math.floor((W - titleLen) / 2));
		const right = Math.max(0, W - left - titleLen);
		lines.push(
			theme.fg("borderAccent", "─".repeat(Math.max(0, left - 1))) +
				theme.fg("accent", titlePart) +
				theme.fg("borderAccent", "─".repeat(right)),
		);

		// Tab bar (always show, even for single image, since we have a final Submit tab)
		lines.push(this.renderTabBar(W));

		// Body
		if (this.isSubmitTab()) {
			lines.push(...this.renderSubmitTab(W));
		} else {
			const spec = this.props.images[this.currentTab];
			if (spec) {
				lines.push(...this.renderCard(spec, this.currentTab, W));
			}
		}

		// Bottom border
		lines.push(theme.fg("borderAccent", "─".repeat(W)));

		this.cachedLines = lines;
		this.cachedWidth = W;
		return lines;
	}

	// ---------- State helpers ----------

	private isSubmitTab(): boolean {
		return this.currentTab === this.props.images.length;
	}

	private totalTabs(): number {
		return this.props.images.length + 1;
	}

	private moveTab(delta: number): void {
		const total = this.totalTabs();
		this.currentTab = ((this.currentTab + delta) % total + total) % total;
		this.invalidate();
		this.props.refresh();
	}

	private setState(idx: number, patch: Partial<ImageCardState>): void {
		this.states[idx] = { ...this.states[idx]!, ...patch };
	}

	private skipCurrent(): void {
		const spec = this.props.images[this.currentTab];
		if (!spec) return;
		const skipped: SkippedImage = { id: spec.id, type: "skipped" };
		this.results.set(spec.id, skipped);
		this.setState(this.currentTab, { status: "skipped", result: skipped, errorMessage: undefined });
		this.advanceAfterDecision();
	}

	private advanceAfterDecision(): void {
		// Auto-advance if possible
		if (this.currentTab < this.props.images.length - 1) {
			this.currentTab++;
		} else {
			this.currentTab = this.props.images.length; // Submit tab
		}
		this.invalidate();
		this.props.refresh();
	}

	private async copyAndMaybePaste(
		spec: ImageSpec,
		state: ImageCardState,
		forceCopy: boolean,
	): Promise<void> {
		// Step 1: copy prompt to clipboard (always — even on Enter, the user is likely
		// about to go generate the image and want the prompt already on clipboard).
		if (state.status !== "provided" || forceCopy) {
			try {
				await copyToClipboard(spec.prompt);
				if (state.status !== "provided") {
					this.setState(this.currentTab, { status: "copied", errorMessage: undefined });
				}
				this.invalidate();
				this.props.refresh();
			} catch (err) {
				this.setState(this.currentTab, {
					status: state.status,
					errorMessage: `Copy failed: ${(err as Error).message}. Press g to open in editor.`,
				});
				this.invalidate();
				this.props.refresh();
				return;
			}
		}

		// Step 2: try to read an image from clipboard right now.
		// If the user already generated and copied an image before pressing Enter,
		// we'll get it immediately. Otherwise we show "awaiting paste".
		const img = await readClipboardImage();
		if (img) {
			this.captureImage(spec, img.bytes, img.mimeType);
		} else {
			// No image yet — show the paste-error state with instructions.
			this.setState(this.currentTab, {
				status: "copied",
				errorMessage:
					"✓ Prompt copied. Generate the image, copy it to clipboard, then press Enter again to paste.",
			});
			this.invalidate();
			this.props.refresh();
		}
	}

	private async tryPaste(spec: ImageSpec): Promise<void> {
		const img = await readClipboardImage();
		if (img) {
			this.captureImage(spec, img.bytes, img.mimeType);
		} else {
			this.setState(this.currentTab, {
				status: "copied",
				errorMessage:
					"No image in clipboard. Copy the image, then press Enter again.",
			});
			this.invalidate();
			this.props.refresh();
		}
	}

	private captureImage(spec: ImageSpec, bytes: Uint8Array, mimeType: string): void {
		const data = bytesToBase64(bytes);
		const provided: ProvidedImage = {
			id: spec.id,
			type: "image",
			data,
			mimeType,
			bytes: bytes.length,
		};
		this.results.set(spec.id, provided);
		this.setState(this.currentTab, { status: "provided", result: provided, errorMessage: undefined });
		this.advanceAfterDecision();
	}

	private submit(cancelled: boolean): void {
		// Ensure skipped state is recorded for any cards the user didn't touch
		for (const spec of this.props.images) {
			if (!this.results.has(spec.id)) {
				this.results.set(spec.id, { id: spec.id, type: "skipped" });
			}
		}
		const results: ImageResult[] = this.props.images.map(
			(spec) => this.results.get(spec.id) ?? { id: spec.id, type: "skipped" },
		);
		this.props.done({
			images: this.props.images,
			results,
			cancelled,
		});
	}

	// ---------- Render: tab bar ----------

	private renderTabBar(W: number): string {
		const theme = this.props.theme;
		const tabs: string[] = [];

		tabs.push(theme.fg("dim", " "));

		for (let i = 0; i < this.props.images.length; i++) {
			const spec = this.props.images[i]!;
			const isActive = i === this.currentTab;
			const state = this.states[i]!;
			const lbl = spec.label ?? `Image ${i + 1}`;
			let icon: string;
			let color: ThemeColor;
			switch (state.status) {
				case "provided":
					icon = "■";
					color = "success";
					break;
				case "skipped":
					icon = "⊘";
					color = "warning";
					break;
				case "copied":
				case "paste-error":
					icon = "◐";
					color = "muted";
					break;
				default:
					icon = "□";
					color = "muted";
			}
			const text = ` ${icon} ${lbl} `;
			const styled = isActive
				? theme.bg("selectedBg", theme.fg("text", text))
				: theme.fg(color, text);
			tabs.push(`${styled} `);
		}

		// Submit tab
		const isSubmitTab = this.isSubmitTab();
		const submitText = " ✓ Submit ";
		const submitStyled = isSubmitTab
			? theme.bg("selectedBg", theme.fg("text", submitText))
			: theme.fg("dim", submitText);
		tabs.push(submitStyled);

		tabs.push(theme.fg("dim", " "));

		const line = tabs.join("");
		return truncateToWidth(line, W, "");
	}

	// ---------- Render: card ----------

	private renderCard(spec: ImageSpec, idx: number, W: number): string[] {
		const theme = this.props.theme;
		const state = this.states[idx]!;
		const lines: string[] = [];

		// Label
		const lbl = spec.label ?? `Image ${idx + 1}`;
		lines.push(
			truncateToWidth(
				theme.fg("accent", theme.bold(`${idx + 1}. ${lbl}`)),
				W,
				"",
			),
		);

		// Purpose
		lines.push("");
		lines.push(
			...wrapTextWithAnsi(theme.fg("muted", "Purpose: ") + theme.fg("text", spec.purpose), W),
		);

		// Meta (aspect, style)
		const meta: string[] = [];
		if (spec.aspect) meta.push(`aspect ${spec.aspect}`);
		if (spec.style) meta.push(`style ${spec.style}`);
		if (meta.length > 0) {
			lines.push("");
			lines.push(truncateToWidth(theme.fg("muted", `(${meta.join(" • ")})`), W, ""));
		}

		// Prompt (boxed)
		lines.push("");
		lines.push(truncateToWidth(theme.fg("accent", " Prompt:"), W, ""));
		const promptLines = wrapTextWithAnsi(theme.fg("text", spec.prompt), W - 4);
		for (const ln of promptLines) {
			lines.push(truncateToWidth(`   ${theme.fg("dim", "│")} ${ln}`, W, ""));
		}

		// Notes
		if (spec.notes) {
			lines.push("");
			lines.push(truncateToWidth(theme.fg("muted", "Notes:"), W, ""));
			for (const ln of wrapTextWithAnsi(theme.fg("text", spec.notes), W - 2)) {
				lines.push(truncateToWidth(`  ${ln}`, W, ""));
			}
		}

		// Status / result
		lines.push("");
		lines.push(...this.renderStatus(spec, state, W));

		// Help line
		lines.push("");
		lines.push(truncateToWidth(theme.fg("dim", this.helpLine(state)), W, ""));

		return lines;
	}

	private renderStatus(spec: ImageSpec, state: ImageCardState, W: number): string[] {
		const theme = this.props.theme;
		const lines: string[] = [];

		if (state.errorMessage) {
			lines.push(truncateToWidth(theme.fg("warning", ` ${state.errorMessage}`), W, ""));
		}

		switch (state.status) {
			case "pending":
				lines.push(truncateToWidth(theme.fg("muted", " Status: pending"), W, ""));
				break;
			case "copied":
				lines.push(
					truncateToWidth(
						theme.fg("success", " ✓ Prompt copied to clipboard") +
							theme.fg("muted", " — generate the image, then press Enter to paste."),
						W,
						"",
					),
				);
				break;
			case "provided": {
				const r = state.result as ProvidedImage;
				const sizeKb = (r.bytes / 1024).toFixed(1);
				lines.push(
					truncateToWidth(
						theme.fg("success", ` ✓ Got image (${r.mimeType}, ${sizeKb} KB)`),
						W,
						"",
					),
				);
				break;
			}
			case "skipped":
				lines.push(truncateToWidth(theme.fg("warning", " ⊘ Skipped"), W, ""));
				break;
			case "paste-error":
				lines.push(
					truncateToWidth(
						theme.fg("warning", " ✗ Paste failed — try again or skip"),
						W,
						"",
					),
				);
				break;
		}

		// Optional badge
		if (spec.optional) {
			lines.push(truncateToWidth(theme.fg("dim", " (optional)"), W, ""));
		}

		return lines;
	}

	private helpLine(state: ImageCardState): string {
		const tabs = "Tab/←→ navigate • ";
		const esc = "Esc cancel";
		switch (state.status) {
			case "pending":
				return `${tabs}Enter/c copy & paste • g open in editor • s skip • ${esc}`;
			case "copied":
				return `${tabs}Enter paste image • c recopy • g editor • s skip • ${esc}`;
			case "provided":
				return `${tabs}Enter next • ← previous • ${esc}`;
			case "skipped":
				return `${tabs}Enter next • ← previous • ${esc}`;
			case "paste-error":
				return `${tabs}Enter retry • s skip • ${esc}`;
			default:
				return `${tabs}${esc}`;
		}
	}

	// ---------- Render: submit tab ----------

	private renderSubmitTab(W: number): string[] {
		const theme = this.props.theme;
		const lines: string[] = [];

		lines.push(truncateToWidth(theme.fg("accent", theme.bold(" Review")), W, ""));
		lines.push("");

		for (let i = 0; i < this.props.images.length; i++) {
			const spec = this.props.images[i]!;
			const state = this.states[i]!;
			const lbl = spec.label ?? `Image ${i + 1}`;
			let status: string;
			if (state.status === "provided") {
				const r = state.result as ProvidedImage;
				const sizeKb = (r.bytes / 1024).toFixed(1);
				status = theme.fg("success", `✓ provided (${r.mimeType}, ${sizeKb} KB)`);
			} else if (state.status === "skipped") {
				status = theme.fg("warning", "⊘ skipped");
			} else {
				status = theme.fg("dim", "(not touched — will be marked skipped)");
			}
			lines.push(
				truncateToWidth(
					` ${theme.fg("muted", lbl + ": ")}${status}`,
					W,
					"",
				),
			);
		}

		lines.push("");
		const provided = this.states.filter((s) => s.status === "provided").length;
		const skipped = this.states.filter((s) => s.status === "skipped").length;
		const untouched = this.props.images.length - provided - skipped;
		lines.push(
			truncateToWidth(
				theme.fg(
					"muted",
					` ${provided} provided • ${skipped} skipped • ${untouched} untouched (will be skipped)`,
				),
				W,
				"",
			),
		);
		lines.push("");
		lines.push(truncateToWidth(theme.fg("success", " Press Enter to submit"), W, ""));
		return lines;
	}

	// ---------- Render: editor overlay ----------

	private renderEditorOverlay(W: number): string[] {
		const theme = this.props.theme;
		const spec = this.props.images[this.currentTab];
		if (!spec) return [];
		const lines: string[] = [];

		// Top border
		const titlePart = ` Prompt for ${spec.label ?? "image"} `;
		const titleLen = visibleWidth(titlePart);
		const left = Math.max(0, Math.floor((W - titleLen) / 2));
		const right = Math.max(0, W - left - titleLen);
		lines.push(
			theme.fg("borderAccent", "─".repeat(Math.max(0, left - 1))) +
				theme.fg("accent", titlePart) +
				theme.fg("borderAccent", "─".repeat(right)),
		);

		// Purpose reminder
		lines.push("");
		lines.push(
			...wrapTextWithAnsi(
				theme.fg("muted", "Purpose: ") + theme.fg("text", spec.purpose),
				W,
			),
		);
		lines.push("");

		// Prompt in a quote box
		lines.push(truncateToWidth(theme.fg("accent", " Prompt:"), W, ""));
		const promptLines = spec.prompt.split("\n");
		for (const ln of promptLines) {
			const wrapped = wrapTextWithAnsi(theme.fg("text", ln), W - 4);
			for (const w of wrapped) {
				lines.push(truncateToWidth(` ${theme.fg("dim", "│")} ${w}`, W, ""));
			}
		}

		lines.push("");
		lines.push("");
		lines.push(
			truncateToWidth(
				theme.fg(
					"muted",
					" Select this text in your terminal and copy it (Ctrl/Cmd+Shift+C or your terminal's copy gesture).",
				),
				W,
				"",
			),
		);
		lines.push("");
		lines.push(truncateToWidth(theme.fg("dim", " Press Esc, Enter, or q to close"), W, ""));

		// Bottom border
		lines.push(theme.fg("borderAccent", "─".repeat(W)));

		return lines;
	}
}