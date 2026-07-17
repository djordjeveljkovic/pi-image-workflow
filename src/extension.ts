/**
 * pi-image-workflow - pi extension entry.
 *
 * Registers:
 *   - `image_workflow` tool: lets the LLM define a list of image needs; user
 *     copies prompts, generates images externally, pastes them back. Returns
 *     a structured { id -> image | skipped } map for the LLM to use.
 *
 * Slash commands (for demo / manual testing):
 *   /img:demo      3-image demo flow (hero, feature, testimonial)
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import { ImageWorkflow, type ImageWorkflowProps } from "./image-workflow.ts";
import { ImageWorkflowParamsSchema } from "./schema.ts";
import type {
	ImageResult,
	ImageWorkflowResult,
	ProvidedImage,
} from "./types.ts";

// ---------- Helpers ----------

function formatResultsForLLM(result: ImageWorkflowResult): string {
	if (result.cancelled) {
		return "User cancelled the image workflow.";
	}
	const lines: string[] = [];
	let providedCount = 0;
	let skippedCount = 0;
	for (const r of result.results) {
		if (r.type === "image") {
			providedCount++;
			const kb = (r.bytes / 1024).toFixed(1);
			lines.push(`- ${r.id} (image, ${r.mimeType}, ${kb} KB)`);
		} else {
			skippedCount++;
			lines.push(`- ${r.id} (skipped)`);
		}
	}
	const header = `User returned ${providedCount} image(s) and skipped ${skippedCount}:`;
	return `${header}\n${lines.join("\n")}\n\nImages are attached to this tool result and available for you to use.`;
}

/** Build a tool result that carries images. */
function buildImageToolResult(
	result: ImageWorkflowResult,
): {
	content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
	details: ImageWorkflowResult;
} {
	if (result.cancelled) {
		return {
			content: [{ type: "text", text: "User cancelled the image workflow." }],
			details: result,
		};
	}
	const content: Array<
		{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
	> = [];

	// Summary text first
	content.push({ type: "text", text: formatResultsForLLM(result) });

	// Then attach images in order
	for (const r of result.results) {
		if (r.type === "image") {
			content.push({ type: "image", data: r.data, mimeType: r.mimeType });
		}
	}

	return { content, details: result };
}

function tuiModeError(mode: string): {
	content: { type: "text"; text: string }[];
	isError: true;
	details: ImageWorkflowResult;
} {
	return {
		content: [{ type: "text", text: `Error: image_workflow requires TUI mode (currently: ${mode})` }],
		isError: true,
		details: { images: [], results: [], cancelled: true },
	};
}

function emptyImagesError(): {
	content: { type: "text"; text: string }[];
	isError: true;
	details: ImageWorkflowResult;
} {
	return {
		content: [{ type: "text", text: "Error: image_workflow requires at least one image." }],
		isError: true,
		details: { images: [], results: [], cancelled: true },
	};
}

// ---------- Extension ----------

export default function imageWorkflowExtension(pi: ExtensionAPI) {
	// --- Tool: image_workflow ---
	pi.registerTool({
		name: "image_workflow",
		label: "Image Workflow",
		description:
			"Ask the user to provide one or more images interactively. For each image you describe " +
			"(id, purpose, prompt), the user copies the prompt, generates the image externally, and " +
			"pastes it back into the terminal. They can also skip any image. The returned tool result " +
			"includes each provided image as base64 + mimeType, keyed by id, so you can use them " +
			"(write to disk, embed in HTML, reference in code, etc.).",
		promptSnippet:
			"Collect one or more images from the user with copy/paste workflow and structured {id -> image} result.",
		promptGuidelines: [
			"Use image_workflow when you need images for a task (website hero, app icon, illustration, etc.) — instead of asking the user to paste them inline one by one.",
			"Each image spec needs a unique `id`, a clear `purpose` (so the user knows what it's for), and a complete `prompt` they can feed into an image generator.",
			"The returned tool result contains the images themselves as base64 + mimeType. You can write them to files or reference them in subsequent edits.",
		],
		parameters: ImageWorkflowParamsSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (ctx.mode !== "tui") {
				return tuiModeError(ctx.mode);
			}
			if (!params.images || params.images.length === 0) {
				return emptyImagesError();
			}

			const result = await ctx.ui.custom<ImageWorkflowResult | null>(
				(tui, theme, _kb, done) =>
					new ImageWorkflow({
						images: params.images,
						title: params.title,
						theme,
						tui,
						refresh: () => tui.requestRender(),
						done,
					} as ImageWorkflowProps),
				{
					overlay: true,
					overlayOptions: { anchor: "center", width: 100 as never, maxHeight: "92%" },
				},
			);

			if (!result || result.cancelled) {
				return {
					content: [{ type: "text", text: "User cancelled the image workflow." }],
					details: { images: params.images, results: [], cancelled: true },
				};
			}
			return buildImageToolResult(result);
		},

		renderCall(args, theme) {
			const imgs = (args.images as Array<{ id: string; label?: string }>) || [];
			const count = imgs.length;
			const summary = imgs.map((i) => i.label || i.id).join(", ");
			let text = theme.fg("toolTitle", theme.bold("image_workflow "));
			text += theme.fg("muted", `${count} image${count !== 1 ? "s" : ""}`);
			if (summary) text += theme.fg("dim", ` (${summary})`);
			if (args.title) text += `\n${theme.fg("dim", `  ${args.title}`)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, theme) {
			const details = result.details as ImageWorkflowResult | undefined;
			if (!details) {
				const first = result.content[0];
				return new Text(first?.type === "text" ? first.text : "", 0, 0);
			}
			if (details.cancelled) {
				return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			}
			const lines = details.results.map((r: ImageResult) => {
				if (r.type === "image") {
					const kb = ((r as ProvidedImage).bytes / 1024).toFixed(1);
					return `${theme.fg("success", "✓ ")}${theme.fg("accent", r.id)}: ${(r as ProvidedImage).mimeType}, ${kb} KB`;
				}
				return `${theme.fg("warning", "⊘ ")}${theme.fg("muted", r.id)}: skipped`;
			});
			return new Text(lines.join("\n") || theme.fg("muted", "(no images)"), 0, 0);
		},
	});

	// --- Slash command: /img:demo ---
	pi.registerCommand("img:demo", {
		description: "Demo: 3-image workflow (hero, feature, testimonial)",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/img:demo requires interactive mode", "error");
				return;
			}

			const result = await ctx.ui.custom<ImageWorkflowResult | null>(
				(tui, theme, _kb, done) =>
					new ImageWorkflow({
						title: "Demo Image Workflow",
						images: [
							{
								id: "hero",
								label: "Hero",
								purpose: "Main hero image on the landing page",
								prompt:
									"Modern minimalist hero image of a sleek laptop on a clean desk with soft natural light, premium tech product photography, 16:9 aspect ratio",
								aspect: "16:9",
								style: "photorealistic",
							},
							{
								id: "feature-auth",
								label: "Auth card",
								purpose: "Card illustration for the 'Secure Authentication' feature",
								prompt:
									"Flat illustration of a padlock with a friendly shield motif, modern pastel palette, suitable for a feature card, 1:1 aspect",
								aspect: "1:1",
								style: "flat illustration",
							},
							{
								id: "testimonial-bg",
								label: "Testimonial",
								purpose: "Background for the customer testimonial section",
								prompt:
									"Abstract soft gradient background with subtle bokeh lights, warm tones, suitable as a testimonial backdrop, 21:9 ultra-wide",
								aspect: "21:9",
								optional: true,
							},
						],
						theme: theme as never,
						tui,
						refresh: () => tui.requestRender(),
						done,
					} as ImageWorkflowProps),
				{
					overlay: true,
					overlayOptions: { anchor: "center", width: 100 as never, maxHeight: "92%" },
				},
			);

			if (!result || result.cancelled) {
				ctx.ui.notify("Cancelled", "info");
				return;
			}
			const provided = result.results.filter((r) => r.type === "image").length;
			const skipped = result.results.filter((r) => r.type === "skipped").length;
			ctx.ui.notify(`Got ${provided} image(s), skipped ${skipped}`, "info");
		},
	});
}