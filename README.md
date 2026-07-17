# pi-image-workflow

Reusable interactive image-collecting workflow for [pi](https://github.com/badlogic/pi) (the coding agent) extensions.

Lets the LLM describe a list of images it needs (`id`, `purpose`, `prompt`). For each image, the user copies the prompt, generates the image externally (Midjourney, DALL-E, etc.), and pastes it back. The tool returns a structured `{id → image | skipped}` map so the LLM always knows which image is which, plus the images themselves as base64 + mimeType.

## Why

Instead of the LLM dumping a long markdown list of prompts that the user has to manually copy one by one and paste responses back in plain text, this workflow gives a structured, navigable UI per image. The user can:

- Copy each prompt with one keystroke (or open it in an editor overlay for manual select-and-copy)
- Paste the generated image back from clipboard
- Skip any image they don't want to provide
- Navigate freely between cards to revise

The LLM then gets back a typed result with images attached — ready to write to disk, embed in HTML, etc.

## Use cases

Works for anything image-related:

- **Websites**: hero images, feature illustrations, testimonial backgrounds, blog post images
- **Apps**: icons, splash screens, onboarding illustrations
- **Docs**: diagrams, cover images
- **Presentations**: slide backgrounds, decorative imagery
- **Branding**: logo pack (primary, icon-only, monochrome)

## Install

### As a pi extension (registers the `image_workflow` tool)

Symlink or copy this directory into `~/.pi/agent/extensions/image-workflow/`, then add to `~/.pi/agent/settings.json`:

```json
{
  "extensions": [
    "extensions/image-workflow/extension.ts"
  ]
}
```

Run `/reload` to load it.

### As a dependency in your own extension

```bash
cd ~/.pi/agent/extensions/my-extension
npm install file:../image-workflow
```

Then import:

```ts
import { ImageWorkflow } from "pi-image-workflow";
```

## Usage

### 1. As an AI tool

The LLM calls `image_workflow({ title, images: [...] })`. Each image is one card:

```ts
image_workflow({
  title: "Website hero pack",
  images: [
    {
      id: "hero",
      label: "Hero",
      purpose: "Main landing page hero",
      prompt: "Modern minimalist hero image of a sleek laptop on a clean desk, soft natural light, 16:9",
      aspect: "16:9",
      style: "photorealistic",
    },
    {
      id: "feature-auth",
      label: "Auth card",
      purpose: "Card illustration for the 'Secure Authentication' feature",
      prompt: "Flat illustration of a padlock with a friendly shield motif, modern pastel palette",
      aspect: "1:1",
      style: "flat illustration",
    },
    {
      id: "testimonial-bg",
      label: "Testimonial",
      purpose: "Background for the customer testimonial section",
      prompt: "Abstract soft gradient background with subtle bokeh lights, warm tones",
      aspect: "21:9",
      optional: true,    // user can skip without warning
    },
  ],
})
```

The tool returns:

```
User returned 2 image(s) and skipped 1:
- hero (image, image/png, 124.5 KB)
- feature-auth (image, image/jpeg, 88.2 KB)
- testimonial-bg (skipped)

Images are attached to this tool result and available for you to use.
```

Plus the images themselves attached as `ImageContent` parts. The LLM can then write them to disk:

```ts
// In a follow-up tool call:
write({ path: "public/images/hero.png", content: <base64 decode of image data> });
```

### 2. As a reusable component

```ts
import { ImageWorkflow } from "pi-image-workflow";

const result = await ctx.ui.custom<ImageWorkflowResult | null>(
  (tui, theme, _kb, done) =>
    new ImageWorkflow({
      title: "Brand logos",
      images: [...],
      theme, tui,
      refresh: () => tui.requestRender(),
      done,
    }),
  { overlay: true, overlayOptions: { anchor: "center", width: 100, maxHeight: "92%" } },
);
```

## UX flow per card

For each image spec, the user sees:

1. **Card title** (`1. Hero`)
2. **Purpose** — what the image is for
3. **Meta** — aspect ratio and style hints (if provided)
4. **Prompt** in a quote box — the full text to copy
5. **Status** — pending / copied / got image / skipped / paste-error
6. **Help line** — keyboard shortcuts

The user can:

| Key | Action |
|-----|--------|
| `Enter` / `c` | Copy the prompt to clipboard, then try to read an image from clipboard (covers both "copy then paste" workflows) |
| `g` / `e` | Open the prompt in an editor overlay (so the user can select-and-copy manually with terminal gestures) |
| `p` | Try to paste an image from the clipboard without copying first |
| `s` | Skip this image |
| `Tab` / `→` | Next card (without providing anything) |
| `Shift+Tab` / `←` | Previous card |
| `Esc` | Cancel the whole workflow |

The Submit tab at the end shows a summary of provided/skipped/untouched images and lets the user confirm.

## Common workflow

1. AI describes a list of image needs and calls `image_workflow`
2. User sees the first card with its prompt
3. User presses `Enter` → prompt is copied to clipboard, status shows "✓ Prompt copied"
4. User goes to Midjourney / DALL-E / Stable Diffusion, pastes the prompt, generates the image, copies it back to clipboard
5. User returns to the pi TUI, presses `Enter` again → the image is read from the clipboard, captured, and the workflow advances to the next card
6. Repeat for each card (or `s` to skip)
7. Final Submit tab confirms; the AI gets the images attached to the tool result

If `Enter` doesn't find an image in the clipboard (user hasn't generated one yet), the card shows a hint: "Generate the image, copy it to clipboard, then press Enter again."

## Image spec reference

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | yes | Stable unique id; used as the key in the result map |
| `label` | `string` | no | Short label for the tab bar (defaults to `Image 1`, `Image 2`, ...) |
| `purpose` | `string` | yes | Why this image is needed (shown to user) |
| `prompt` | `string` | yes | Full prompt to feed into an image generator |
| `aspect` | `string` | no | Aspect ratio hint, e.g. `16:9`, `1:1`, `3:2` |
| `style` | `string` | no | Style hint, e.g. `flat illustration`, `photorealistic` |
| `notes` | `string` | no | Additional notes shown below the prompt |
| `optional` | `boolean` | no | If true, the user can skip without warning. Default: `false`. |

## Result reference

```ts
type ImageResult =
  | { id: string; type: "image"; data: string /* base64 */; mimeType: string; bytes: number }
  | { id: string; type: "skipped" };

interface ImageWorkflowResult {
  images: ImageSpec[];       // all specs, in order
  results: ImageResult[];    // one per spec, in same order
  cancelled: boolean;
}
```

Helpers exported alongside:

- `findResult(result, id)` — look up a result by id
- `providedCount(result)` — count of provided images
- `skippedCount(result)` — count of skipped images
- `bytesToBase64(bytes)` — utility for raw byte conversion

## Platform support

Clipboard copy works on:
- macOS (`pbcopy`)
- Linux X11 (`xclip` / `xsel`)
- Linux Wayland (`wl-copy`)
- Windows (`clip.exe`)
- WSL
- Remote sessions (SSH, mosh) via OSC 52

Clipboard image read works on:
- macOS (native)
- Linux X11 (`xclip`)
- Linux Wayland (`wl-paste`)
- Windows (native)
- WSL (PowerShell bridge)

If clipboard image read isn't available in the user's environment, they'll see a "No image in clipboard" error and can retry once the image is on the clipboard.

## Demo slash commands

- `/img:demo` — 3-image demo flow (hero + auth card + optional testimonial)

## License

MIT