/**
 * pi-image-workflow - Type definitions.
 *
 * The AI describes images it needs (id, purpose, prompt). For each, the user
 * copies the prompt, generates the image externally, and pastes it back.
 * The component returns a structured map of { id -> provided image | skipped }.
 */

// ---------- Input: an image spec ----------

export interface ImageSpec {
	/** Stable id; used as the key in the result map. Required, unique. */
	id: string;
	/** Short label for the tab bar (e.g. "Hero"). Defaults to "Image 1", etc. */
	label?: string;
	/** Why this image is needed (e.g. "Hero of landing page", "Auth feature card"). */
	purpose: string;
	/** The full prompt to feed into an image generator. */
	prompt: string;
	/** Optional aspect ratio hint (e.g. "16:9", "1:1", "3:2"). Shown to user. */
	aspect?: string;
	/** Optional style hint (e.g. "flat illustration", "photorealistic"). */
	style?: string;
	/** Additional notes shown to the user below the prompt. */
	notes?: string;
	/** If true, this image is optional and can be skipped without warning. */
	optional?: boolean;
}

// ---------- Result: what the user returned ----------

export interface ProvidedImage {
	id: string;
	type: "image";
	/** Base64-encoded image data (PNG/JPEG/etc). */
	data: string;
	/** MIME type, e.g. "image/png". */
	mimeType: string;
	/** Approximate byte size of the decoded image. */
	bytes: number;
}

export interface SkippedImage {
	id: string;
	type: "skipped";
}

export type ImageResult = ProvidedImage | SkippedImage;

export interface ImageWorkflowResult {
	/** All image specs shown, in order. */
	images: ImageSpec[];
	/** Per-id results, in the same order as `images`. */
	results: ImageResult[];
	/** True if the user pressed Esc and aborted the whole workflow. */
	cancelled: boolean;
}

// ---------- Per-image state (component-internal) ----------

export type CardStatus =
	| "pending" // first view, nothing done yet
	| "copied" // prompt copied to clipboard, waiting for image
	| "awaiting-paste" // actively waiting for the user to paste an image
	| "provided" // image was pasted and captured
	| "skipped" // user chose to skip
	| "paste-error"; // tried to paste but no image in clipboard

// ---------- Helpers ----------

/** Look up a result by id. */
export function findResult<T extends ImageResult = ImageResult>(
	result: ImageWorkflowResult,
	id: string,
): T | undefined {
	return result.results.find((r) => r.id === id) as T | undefined;
}

/** Count of provided images. */
export function providedCount(result: ImageWorkflowResult): number {
	return result.results.filter((r) => r.type === "image").length;
}

/** Count of skipped images. */
export function skippedCount(result: ImageWorkflowResult): number {
	return result.results.filter((r) => r.type === "skipped").length;
}

/** Convert Uint8Array to base64 string (browser-safe). */
export function bytesToBase64(bytes: Uint8Array): string {
	// Use Buffer when available (Node), fall back to btoa for browsers.
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes).toString("base64");
	}
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return (globalThis as any).btoa(binary);
}