/**
 * Smoke tests for pi-image-workflow.
 *
 *   npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Check } from "typebox/value";

import {
	bytesToBase64,
	findResult,
	providedCount,
	skippedCount,
} from "../src/types.ts";
import { ImageSpecSchema, ImageWorkflowParamsSchema } from "../src/schema.ts";
import type {
	ImageResult,
	ImageWorkflowResult,
	ProvidedImage,
	SkippedImage,
} from "../src/types.ts";

// ---------- Schema validation ----------

describe("schemas", () => {
	it("accepts a minimal image spec", () => {
		const v = Check(ImageSpecSchema, {
			id: "hero",
			purpose: "Hero image",
			prompt: "...",
		});
		assert.equal(v, true);
	});

	it("accepts a fully populated image spec", () => {
		const v = Check(ImageSpecSchema, {
			id: "feature-1",
			label: "Feature 1",
			purpose: "First feature card",
			prompt: "A beautiful illustration of ...",
			aspect: "1:1",
			style: "flat illustration",
			notes: "Should feel modern and friendly.",
			optional: true,
		});
		assert.equal(v, true);
	});

	it("rejects spec missing required fields", () => {
		const v = Check(ImageSpecSchema, {
			id: "x",
			purpose: "no prompt",
		});
		assert.equal(v, false);
	});

	it("accepts full ImageWorkflowParams with multiple images", () => {
		const v = Check(ImageWorkflowParamsSchema, {
			title: "Website pack",
			images: [
				{ id: "a", purpose: "A", prompt: "..." },
				{ id: "b", purpose: "B", prompt: "..." },
			],
		});
		assert.equal(v, true);
	});

	it("rejects empty images array", () => {
		const v = Check(ImageWorkflowParamsSchema, { images: [] });
		assert.equal(v, false);
	});
});

// ---------- Helpers ----------

describe("findResult", () => {
	const result: ImageWorkflowResult = {
		images: [],
		results: [
			{ id: "hero", type: "image", data: "AAAA", mimeType: "image/png", bytes: 100 },
			{ id: "feature", type: "skipped" },
		],
		cancelled: false,
	};

	it("finds provided image by id", () => {
		const r = findResult<ProvidedImage>(result, "hero");
		assert.equal(r?.data, "AAAA");
		assert.equal(r?.mimeType, "image/png");
	});

	it("finds skipped by id", () => {
		const r = findResult<SkippedImage>(result, "feature");
		assert.equal(r?.type, "skipped");
	});

	it("returns undefined for missing id", () => {
		assert.equal(findResult(result, "nope"), undefined);
	});
});

describe("providedCount / skippedCount", () => {
	const result: ImageWorkflowResult = {
		images: [],
		results: [
			{ id: "a", type: "image", data: "x", mimeType: "image/png", bytes: 1 },
			{ id: "b", type: "skipped" },
			{ id: "c", type: "image", data: "y", mimeType: "image/jpeg", bytes: 2 },
			{ id: "d", type: "skipped" },
		],
		cancelled: false,
	};

	it("counts provided images", () => {
		assert.equal(providedCount(result), 2);
	});

	it("counts skipped images", () => {
		assert.equal(skippedCount(result), 4 - 2);
	});
});

describe("bytesToBase64", () => {
	it("converts simple ASCII bytes", () => {
		const bytes = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
		assert.equal(bytesToBase64(bytes), "SGVsbG8=");
	});

	it("converts empty bytes", () => {
		assert.equal(bytesToBase64(new Uint8Array(0)), "");
	});

	it("handles non-ASCII bytes", () => {
		const bytes = new Uint8Array([0x00, 0xff, 0x80]);
		const b64 = bytesToBase64(bytes);
		// Decode and compare
		assert.equal(Buffer.from(b64, "base64")[0], 0x00);
		assert.equal(Buffer.from(b64, "base64")[1], 0xff);
		assert.equal(Buffer.from(b64, "base64")[2], 0x80);
	});
});

// ---------- Public API imports ----------

describe("public API", () => {
	it("re-exports ImageWorkflow and helpers from index.ts", async () => {
		const mod = await import("../src/index.ts");
		assert.equal(typeof mod.ImageWorkflow, "function");
		assert.equal(typeof mod.findResult, "function");
		assert.equal(typeof mod.providedCount, "function");
		assert.equal(typeof mod.skippedCount, "function");
		assert.equal(typeof mod.bytesToBase64, "function");
	});
});

// ---------- ImageWorkflow state machine (without TUI) ----------

import { ImageWorkflow } from "../src/image-workflow.ts";

// Fake theme that satisfies the interface (no-op styling).
// Returns a function that handles 1-arg (e.g. bold(text)) and 2-arg
// (e.g. fg(color, text)) calls by returning the last string arg.
const fakeTheme = new Proxy(
	{},
	{
		get: () => (...args: unknown[]) => {
			for (let i = args.length - 1; i >= 0; i--) {
				if (typeof args[i] === "string") return args[i];
			}
			return "";
		},
	},
) as never;

// Fake TUI with requestRender
const fakeTui = {
	requestRender: () => {},
} as never;

function makeWorkflow() {
	let result: ImageWorkflowResult | null = null;
	const wf = new ImageWorkflow({
		title: "Test",
		images: [
			{ id: "a", purpose: "First", prompt: "Prompt A" },
			{ id: "b", purpose: "Second", prompt: "Prompt B", optional: true },
			{ id: "c", purpose: "Third", prompt: "Prompt C" },
		],
		theme: fakeTheme,
		tui: fakeTui,
		refresh: () => {},
		done: (r) => {
			result = r;
		},
	});
	return {
		wf,
		getResult: () => result,
	};
}

describe("ImageWorkflow state machine", () => {
	it("renders without throwing", () => {
		const { wf } = makeWorkflow();
		const lines = wf.render(80);
		assert.ok(lines.length > 0);
		assert.ok(lines.some((l) => l.includes("First")));
	});

	it("handleInput Esc on first card cancels with no results", () => {
		const { wf, getResult } = makeWorkflow();
		wf.handleInput("\x1b"); // Esc
		const r = getResult();
		assert.equal(r?.cancelled, true);
		// Touched cards should be marked skipped; untouched too
		assert.equal(r?.results.length, 3);
		assert.ok(r?.results.every((x) => x.type === "skipped"));
	});

	it("Tab moves to next card", () => {
		const { wf } = makeWorkflow();
		wf.render(80);
		const before = wf.render(80).join("\n");
		// Tab key code
		wf.handleInput("\t");
		const after = wf.render(80).join("\n");
		assert.notEqual(before, after);
	});

	it("'s' on first card skips it and advances", () => {
		const { wf } = makeWorkflow();
		wf.handleInput("s");
		const lines = wf.render(80).join("\n");
		// After skip, should now show second card (purpose "Second")
		assert.ok(lines.includes("Second"));
	});

	it("'g' opens editor overlay; Esc closes it", () => {
		const { wf } = makeWorkflow();
		wf.handleInput("g");
		const overlay = wf.render(80).join("\n");
		// Editor overlay has a "Prompt:" header
		assert.ok(overlay.includes("Prompt"));
		// Esc closes
		wf.handleInput("\x1b");
		const after = wf.render(80).join("\n");
		// Back to card view (purpose should be visible again)
		assert.ok(after.includes("Purpose"));
	});

	it("renders the submit tab at end", () => {
		const { wf, getResult } = makeWorkflow();
		// Skip all
		wf.handleInput("s");
		wf.handleInput("s");
		wf.handleInput("s");
		// Should be on Submit tab now
		const lines = wf.render(80).join("\n");
		assert.ok(lines.includes("Review"));
		// Enter submits
		wf.handleInput("\r");
		const r = getResult();
		assert.equal(r?.cancelled, false);
		assert.equal(r?.results.length, 3);
		assert.ok(r?.results.every((x) => x.type === "skipped"));
	});

	it("Tab/Shift+Tab navigate forward and back", () => {
		const { wf } = makeWorkflow();
		const tab = "\t";
		const backTab = "\x1b[Z"; // shift+tab escape sequence
		wf.handleInput(tab);
		wf.handleInput(tab);
		wf.handleInput(backTab);
		// Just verify it doesn't throw and renders
		const lines = wf.render(80);
		assert.ok(lines.length > 0);
	});
});

// ---------- ImageResult type narrowing ----------

describe("ImageResult discriminated union", () => {
	const results: ImageResult[] = [
		{ id: "a", type: "image", data: "x", mimeType: "image/png", bytes: 1 },
		{ id: "b", type: "skipped" },
	];

	it("narrows on type field", () => {
		for (const r of results) {
			if (r.type === "image") {
				assert.equal(typeof r.data, "string");
				assert.equal(typeof r.mimeType, "string");
				assert.equal(typeof r.bytes, "number");
			} else {
				assert.equal(r.type, "skipped");
			}
		}
	});
});