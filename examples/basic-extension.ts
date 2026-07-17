/**
 * Example: how to use ImageWorkflow from another pi extension.
 *
 * Setup:
 *   1. Copy this directory to ~/.pi/agent/extensions/my-image-tool/
 *   2. In that directory:
 *        npm init -y
 *        npm install file:../../image-workflow
 *   3. Add `"my-image-tool"` to settings.json `extensions` array.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	ImageWorkflow,
	type ImageSpec,
	type ImageWorkflowResult,
} from "pi-image-workflow";

export default function (pi: ExtensionAPI) {
	// Slash command: ask the user to design a logo and provide it.
	pi.registerCommand("logo", {
		description: "Collect logo images from the user (example)",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("Run /logo in interactive mode", "info");
				return;
			}

			const result = await ctx.ui.custom<ImageWorkflowResult | null>(
				(tui, theme, _kb, done) =>
					new ImageWorkflow({
						title: "Brand Logo Pack",
						images: [
							{
								id: "logo-primary",
								label: "Primary",
								purpose: "Main brand logo (icon + wordmark)",
								prompt:
									"Modern minimalist brand logo, geometric mark with wordmark, single color on white, vector-clean aesthetic",
								aspect: "1:1",
								style: "vector logo",
							},
							{
								id: "logo-icon",
								label: "Icon",
								purpose: "Icon-only version for app icons and favicons",
								prompt:
									"Same brand mark, icon-only, no wordmark, square, high contrast, recognizable at small sizes",
								aspect: "1:1",
								style: "vector logo",
							},
							{
								id: "logo-monochrome",
								label: "Mono",
								purpose: "Single-color version for dark backgrounds",
								prompt:
									"Same logo in pure white on transparent, for dark mode use",
								aspect: "1:1",
								optional: true,
							},
						] satisfies ImageSpec[],
						theme,
						tui,
						refresh: () => tui.requestRender(),
						done,
					}),
				{
					overlay: true,
					overlayOptions: { anchor: "center", width: 100 as never, maxHeight: "92%" },
				},
			);

			if (!result || result.cancelled) {
				ctx.ui.notify("Cancelled", "info");
				return;
			}

			// Save the logos to ./brand/
			// ... your code here ...
			ctx.ui.notify(
				`Got ${result.results.filter((r) => r.type === "image").length} logos`,
				"info",
			);
		},
	});

	// Tool: lets the LLM request a single image with a structured result.
	pi.registerTool({
		name: "request_image",
		label: "Request Image",
		description:
			"Ask the user to provide a single image. Returns the image as base64 + mimeType.",
		parameters: Type.Object({
			id: Type.String({ description: "Unique id for this image" }),
			purpose: Type.String({ description: "What the image is for" }),
			prompt: Type.String({ description: "Prompt to generate the image" }),
			aspect: Type.Optional(Type.String({ description: "Aspect ratio hint" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (ctx.mode !== "tui") {
				return {
					content: [{ type: "text", text: "Error: requires TUI mode" }],
					isError: true,
					details: {},
				};
			}
			const result = await ctx.ui.custom<ImageWorkflowResult | null>(
				(tui, theme, _kb, done) =>
					new ImageWorkflow({
						images: [
							{
								id: params.id,
								purpose: params.purpose,
								prompt: params.prompt,
								aspect: params.aspect,
							},
						],
						theme,
						tui,
						refresh: () => tui.requestRender(),
						done,
					}),
				{ overlay: true, overlayOptions: { anchor: "center", width: 100 as never } },
			);
			if (!result || result.cancelled) {
				return {
					content: [{ type: "text", text: "User cancelled." }],
					details: { images: [], results: [], cancelled: true },
				};
			}
			const r = result.results[0];
			if (!r || r.type !== "image") {
				return {
					content: [{ type: "text", text: "User skipped." }],
					details: result,
				};
			}
			return {
				content: [
					{ type: "text", text: `Got image ${params.id} (${r.mimeType}, ${(r.bytes / 1024).toFixed(1)} KB).` },
					{ type: "image", data: r.data, mimeType: r.mimeType },
				],
				details: result,
			};
		},
	});
}