/**
 * pi-image-workflow - TypeBox schemas for tool parameters.
 */

import { Type, type Static } from "typebox";

export const ImageSpecSchema = Type.Object({
	id: Type.String({
		description: "Stable unique id for this image. Used as the key in the result map.",
	}),
	label: Type.Optional(
		Type.String({
			description: "Short label for the tab bar (e.g. 'Hero'). Defaults to 'Image 1', etc.",
		}),
	),
	purpose: Type.String({
		description: "Why this image is needed (e.g. 'Hero of landing page'). Shown to user.",
	}),
	prompt: Type.String({
		description: "Full prompt to feed into an image generator. Will be copied to clipboard.",
	}),
	aspect: Type.Optional(
		Type.String({ description: "Optional aspect ratio hint, e.g. '16:9', '1:1', '3:2'." }),
	),
	style: Type.Optional(
		Type.String({ description: "Optional style hint, e.g. 'flat illustration', 'photorealistic'." }),
	),
	notes: Type.Optional(
		Type.String({ description: "Additional notes shown to the user below the prompt." }),
	),
	optional: Type.Optional(
		Type.Boolean({ description: "If true, the user can skip without warning. Default: false." }),
	),
});

export type ImageSpecInput = Static<typeof ImageSpecSchema>;

export const ImageWorkflowParamsSchema = Type.Object({
	title: Type.Optional(
		Type.String({ description: "Optional header shown above the first image card" }),
	),
	images: Type.Array(ImageSpecSchema, {
		description: "Images the agent needs the user to generate and paste back.",
		minItems: 1,
	}),
});

export type ImageWorkflowParams = Static<typeof ImageWorkflowParamsSchema>;