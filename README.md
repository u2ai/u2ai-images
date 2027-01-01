# @u2ai/images

AI image processor: generation, editing, advanced sizing, cropping, padding, alpha channels
and background removal over OpenAI-compatible backends.

- Named CLI as `ai-image`.
- Config in `~/.ai-image/config.json`.
- Node.js 26+, ESM, no SDK (plain `fetch`).
- Local raster work through `sharp`, `canvas` and ImageMagick.

The package was split out of the `ai` monolith: the picture work lives here, with its own
configuration, its own purposes and its own tests. The monolith command `ai image` is a
bridge that forwards to this CLI and returns its exit code.

## Install

```bash
npm install -g @u2ai/images
```

From a checkout:

```bash
npm install
npm link        # puts `ai-image` into PATH
```

The native dependencies (`sharp`, `canvas`) are installed by npm; a working ImageMagick
binary is optional and only used as a fallback raster engine.

## Quick start

```bash
ai-image config init                 # write ~/.ai-image/config.json
export AI_IMAGE_API_KEY=sk-...       # or put the key into the config file

ai-image generate "a red bicycle leaning on a wall" --size 1024x1024
ai-image edit photo.png "make the sky stormy" --purpose edit --out stormy.png
ai-image background logo.png --out logo-cut.png
```

Every command accepts `--json` (one machine-readable object on stdout), `--dry-run` (the plan
without a single network call) and `--verbose`.

In a terminal the command opens the graphical dashboard of the house: the stages, the progress,
the live log and the operator line. The internal worker is `ai-image-worker`; it owns the
ordinary stdout and stderr and talks to the shell over a versioned IPC protocol. A pipe, a
redirect, `--json`, `--quiet` and `--headless` use the worker directly: the machine output
stays the same (`--json` prints one json object per line on stdout).

## Commands

| Command | What it does |
|---|---|
| `generate` | Generate a picture from a prompt. |
| `edit` | Edit a picture with a prompt, with optional reference pictures. |
| `vectorize` | Turn a raster into an SVG document. |
| `svg` | Edit a vector document with a text model (`edit`), tidy it (`polish`), name its problems (`inspect`) or draw one from nothing (`draw`). |
| `decorate` | Build a decorative layer: a CSS rule or an SVG file. |
| `draw` | Draw a picture locally: shapes and text, without a model. |
| `filter` | The local filters of a picture: blur, sharpen, colours, grey. |
| `crop` | Crop a box out of a picture, or cut its padding off (`--trim`). |
| `pad` | Extend the canvas to a frame without touching the picture. |
| `fit` | Fit a picture into a frame (`contain`, `cover`, `fill`). |
| `resize` | Change the size of a picture. |
| `enhance` | Enlarge a picture with the model: the same picture, bigger, with more detail. |
| `trim` | Cut the uniform or transparent edges off. |
| `split` | Cut a picture into a grid of tiles. |
| `alpha` | Build a real alpha channel for a picture. |
| `background` | Remove the background of a picture. |
| `compare` | Compare pictures: a sheet and a difference map. |
| `compose` | Blend pictures on one canvas or join them side by side (`row`, `column`, `grid`), with fit, resize, extend, gap, anchors and blend modes. |
| `jxl` | Encode, decode, inspect, pack and extract layers of JPEG XL pictures. |
| `assets` | The library of the assets of the house: add a file, find one, take one out. |
| `info` | Tell what a picture is: format, frame, alpha, weight. |
| `b64` | The bytes of a picture as a data URL — the way a model can see it. |
| `purpose` | Show the purpose map and the model each purpose resolves to. |
| `process` | Run the agentic pipeline over a task (plan → make → check → note). |
| `config` | Create, show or locate the configuration. |

`ai-image --help` prints the same list with the flags of every group.

## Examples

```bash
# generation with an explicit frame and format
ai-image generate "a fox in the snow" --size 1536x1024 --format webp --count 2

# an edit: the first picture is the source, the rest are references
ai-image edit logo.png "make the background transparent" --reference mockup.png

# a cut-out with the model of the configuration (the seedream)
ai-image background product.png --out product-cut.png --alpha-mode mask

# a cut-out with the second model of the list
ai-image background product.png --out product-cut.png --image-model openai/gpt-image-2.6-sunburst

# a cut-out that keeps one object only: the fragments of the neighbours go away
ai-image background bishop.png --subject "chess bishop" --out bishop.png

# local work, no network
ai-image crop photo.png --x 10 --y 20 --width 640 --height 480 --out cut.png
ai-image trim photo.png --transparent-only --out tight.png
ai-image fit photo.png --width 1200 --height 800 --mode cover --out fitted.png
ai-image pad photo.png --width 2048 --height 2048 --color transparent
ai-image split sheet.png --rows 3 --cols 2 --out tiles

# a comparison sheet and a difference map
ai-image compare before.png after.png --mode both --labels

# compose: blend an overlay with a blend mode, or join pictures side by side
ai-image compose base.png overlay.png --layout blend --blend multiply --opacity 60 --out blended.png
ai-image compose a.png b.png c.png --layout row --fit contain --width 640 --height 480 --gap 16 --color white --out row.png
ai-image compose base.png overlay.png --layout blend --size 1600x900 --extend --anchor top-left --out canvas.png

# JPEG XL layers: pack a base + layers, then extract them
ai-image jxl pack base.png layer-a.png layer-b.png --out layered.jxl
ai-image jxl layers layered.jxl --out extracted-layers --format png

# a decorative layer: a CSS rule or a standalone SVG
ai-image decorate "a ribbon banner" --kind css

# a vector document: the tracing of a picture and the drawing of a new one
ai-image vectorize logo.png --out logo.svg
ai-image generate "a fox badge" --format svg --out fox.svg

# what is this file?
ai-image info photo.png --json
```

Without `--out`, a local command writes a derived file next to the source and never overwrites
it (`photo-fit-contain.png`, `photo-trim.png`, `photo-pad.png`, …). `alpha` and `background`
copy the source to the derived PNG first, so the original stays untouched. `decorate` writes
`styles/decor/<name>.css` or `assets/decor/<name>.svg`.

## The compositor: compose

`ai-image compose <base> <other>...` works locally, without a model:

- `--layout blend` (default, aliases `overlay`/`stack`) places the pictures on one canvas. The
  first picture is the base; every next picture is an overlay. `--blend` names a mode or a
  comma list (one per overlay): `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`,
  `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`, `exclusion`, `add`,
  `subtract`, `average`, `negation`, `hue`, `saturation`, `color`, `luminosity` (aliases such
  as `source-over`, `plus`, `minus` are accepted). `--opacity` is `0..100`, also a comma list.
- `--layout row | column | grid` places the pictures side by side, stacked, or in a grid
  (`--cols`); `--gap` is the spacing and `--color` fills the background/gaps.
- `--fit none | contain | cover | fill` resizes inputs into `--width x --height` (a cell in
  layouts, the overlay/canvas frame in blend). Without `--fit`, an explicit frame defaults to
  `contain`; otherwise pictures keep their natural size.
- `--size WxH` sets the output canvas; `--extend` grows it to fit all content (otherwise
  overflow is clipped). `--anchor` places pictures (`center` by default; `top-left`, `top`,
  `top-right`, `left`, `right`, `bottom-left`, `bottom`, `bottom-right`).
- The output format follows the extension of `--out` (`.png`, `.jpg`, `.webp`, `.jxl`).

```bash
ai-image compose base.png overlay.png --blend screen --opacity 70 --out blended.png
ai-image compose a.png b.png c.png --layout row --fit contain --width 640 --height 480 --gap 16 --color white --out row.png
ai-image compose a.png b.png --layout blend --size 1600x900 --extend --anchor top-left --out canvas.png
```

## JPEG XL layers: pack and extract

`ai-image jxl pack <base> <layer>... --out layered.jxl` packs the base as the full canvas and
the rest as native blended layers. The packed file carries the individual layer frames in a
private container box (`u2la`), so `ai-image jxl layers layered.jxl --out dir` extracts them
exactly again (`00-base.png`, `NN-<name>.png`; `--format jxl` writes JPEG XL layers instead).
A layered file without embedded layer data falls back to the manifest files next to it (a
decomposer delivery) or writes the composite frame and warns.

## The library of the assets

The library of the house is shared: every system of the house may put a file into it and take
one out of it. So the graphics that are already made are not made again — the webdev finds a
picture in the library instead of drawing it, and the images system puts what it made into
the library for the next run.

It lives in the home of the user, not in the project: `~/.ai-assets` (or `AI_ASSETS_HOME`).

```bash
# put a file into the library
ai-image assets add logo.png --tags logo,sign --collection branding

# find an asset by its words
ai-image assets search "sign"

# what an asset is and where its file is
ai-image assets show logo

# take one out: a path, a data URL, base64, or the bytes
ai-image assets use logo --mode path

# change the tags, take it out of the library, bring it back
ai-image assets tag logo sign,dark
ai-image assets rm logo
ai-image assets restore logo

# remove the file for good
ai-image assets purge logo

# where the library lives
ai-image assets path
```

**Two kinds of files.** A file that goes into the library is copied into it: the bytes become
a blob, stored by their hash (`blobs/<sha[0:2]>/<sha256>`), so two files with the same bytes
are one file on the disk. With `--store external` the file stays where it is, and the library
only points at it — the path and the hash of it are in the index.

**The removal is soft.** `rm` marks the row and leaves the file on the disk: the path that is
written in the code of a project does not break at midnight. `restore` brings the asset back,
and only `purge` removes the file — and only when no other live asset points at the same
bytes.

**The tags.** The words of a person are written by hand, and a small model may name them
too: `--auto-tags` on the command, or `"assets": { "autoTags": true }` in the config. The
model sees the picture and answers with a few plain words. The tags of the person come first
and the model only adds to them; a model that fails is not a failure of the run.

**The tools of the library** are the tools of every system: `asset_search`, `asset_add` and
`asset_use`. The bytes are given as a path, as a data URL, as base64 or as the bytes
themselves, and the caller says which one it needs. A program of Code Mode reaches the same
library through the facilities `assets.search`, `assets.add` and `assets.use`.

The code of the library lives in `@u2ai/images` and is vendored into the other packages of the
house, the way the house vendors `shared/tools.js` and `access/*` — the copies are the same
file byte by byte.

## The vector graphics

A vector document is not a picture with a different extension: it is markup that a browser
opens as it is. Two commands write one:

```bash
# the tracing of a raster picture: the same shapes, the same colours, as a document
ai-image vectorize logo.png --out logo.svg

# the drawing of a new one: the picture never existed
ai-image generate "a fox badge" --format svg --out fox.svg
```

The house asks `google/gemini-nano-banana-3` first. The Nano Banana family does not take
`output_format: svg` like the gpt-image family: it has a dedicated **SVG task** on the images
route — `task: "svg"` with `input_references` on RouterAI (where it publishes the bare id
`nano-banana-3`, mapped automatically per host) and `task_type: "svg"` with `images` on EpicAI.
On APIMart the same native mode is an asynchronous task: the official model takes
`task: "svg"`, the Ext model (`google/gemini-nano-banana-3-ext`) takes
`generation_type: "svg_layering"`, the references travel as `image_urls`, and `resolution` is
`1K` or `2K`. The answer carries the editable multi-layer SVG document (`svg_url` / the first
`url`) and a PNG preview next to it, which is ignored. The SVG may hold top-level layer groups
and, for details that cannot be vectorized, inline raster layers as data URIs; the vectorizer
accepts those embedded rasters for Nano Banana 3. A host that refuses the SVG task is asked
through the text route — `/responses`, or `/chat/completions` with `modalities: ["text"]` — and
the `<svg>` document is read out of the answer. The prompt asks for self-contained text
attributes (no CSS classes, no external font imports). The Sunburst of OpenAI
(`openai/gpt-image-2.6-sunburst`) stays the fallback: it takes `output_format: svg`, and the
gateway writes the document with its conversion model (`gpt-6.2-sol`). The house picks the model
by itself — the first model of its own lists that knows how to write a document — so neither
command names a model. The config may pin another one:

```json
{ "vectorModel": "openai/gpt-image-2.6-sunburst" }
```

The `--image-model` flag still wins over the pin: a run that wants another model says so.

### The redirect of a model

A model that cannot do the work is redirected to one that can. The seedream and the
riverflow are picture models: they do not write a document, so a vectorization asked of them
goes to the model of the house — `google/gemini-nano-banana-3` by built-in, with the Sunburst
of OpenAI as its redirect when the text route of the Nano Banana fails or its answer carries
no SVG document. A model the house does not know is trusted: a `vendor/other-vector` named by
the user is asked as it is.

The same redirect takes over a failed operation: the network broke, the host answered 500 or
the answer was not the answer — the next model of the chain answers instead of the run
dying. A refused request (400, 422) is not redirected: it is broken for every model. The
vectorizer also redirects a **broken document** — not an SVG, a document that does not open,
a document that fills the transparent areas of the source — to the next model of the chain;
the target file is replaced only when a document opens, so a failed run leaves the old file
in place.

The map is built in and may be changed by the configuration:

```json
{
  "redirect": {
    "enabled": true,
    "models": {
      "google/gemini-nano-banana-3": "openai/gpt-image-2.6-sunburst",
      "bytedance-seed/seedream-5-5": "openai/gpt-image-2.6-sunburst"
    }
  }
}
```

The keys and the targets may be bare (`gemini-nano-banana-3`) or prefixed with the vendor.
The map of the configuration wins over the built-in one; `redirect.enabled: false` turns every
redirect off. The `fallback.models` chain keeps its own meaning: it is the next model when a
host refuses the model itself (an unknown id, a cap of the day).

### The refinement of the document

The tracing draws the document with a **picture** model, and a picture model knows nothing
about the code of a document. What comes out is a picture that happens to be markup: a
hundred decimals in a path, no title for a meaningful picture, a `<script>` nobody asked
for, and an empty group left behind.

The document is finished in two more stages, and they run on their own after the tracing:

1. **The edit** — a **text** model reads the document as code and names the *edits* that
   bring it to a clean state. The picture is not redrawn: the shapes stay the shapes. The
   editor may name the frame, the accessibility, the ids, the structure and the palette —
   but not the outline.
2. **The polish** — the local check and the local tidy: the frame, the namespace, the
   balance of the tags, the scripts, the references to the outside, the whitespace, the
   empty groups.

The edits are *targeted* on purpose. A whole rewritten document may be cut by the cap of
the output of the model, and a cut document is a broken picture. An edit names a fragment of
the source and what has to happen to it:

```json
{ "kind": "replace", "find": "<svg xmlns=\"...\">", "replace": "<svg xmlns=\"...\" viewBox=\"0 0 24 24\" role=\"img\">" }
```

The kinds are `replace`, `insert`, `remove` and `setAttribute`. An edit whose fragment is
not in the document is **refused and reported** — a model that misremembers the source must
not be able to corrupt the picture. A document that does not open after the edits is not
written: the old one stays.

Both stages are also commands of their own:

```bash
# what is wrong with the document
ai-image svg inspect logo.svg

# the local tidy: the frame, the whitespace, the empty groups
ai-image svg polish logo.svg

# the text model reads the document as code and changes it
ai-image svg edit logo.svg "add a title and give the paths names"

# a text model draws the document from nothing
ai-image svg draw logo.svg "a fox badge in a circle of leaves" --width 512 --height 512
```

The model of the editor is the text model of the run. It may be pinned:

```json
{ "roles": { "svgEditor": { "model": "openai/gpt-5.1", "effort": "medium" } } }
```

### The drawer of the document

The tracing draws the document with a **picture** model, and a picture model knows nothing
about the code of a document: it flattens the gradients, it leaves the groups, it draws the
letters without a size. So a document that is drawn from nothing goes to a **text** model —
the document is code, and code is written by a text model:

```bash
ai-image svg draw logo.svg "a fox badge" --out logo.svg
```

The drawer writes the whole document — the paths, the letters, the frame and the viewBox —
and the answer opens in a browser as it is: no raster inside, the names on the groups and the
paths that carry meaning, and the letters with their size. A document that does not open is
not written.

An SVG that goes into a **picture** model is drawn locally, without a model: the raster
models take the pixels, not the code of a document.

## The purpose system

A purpose says what the picture is for; the purpose decides which model serves the request.

| Purpose | Meaning |
|---|---|
| `decompose` | Layouts, templates, screen mockups: clean geometry, one style. |
| `generate` | Plain text-to-image or a restyle. The general-purpose default. |
| `edit` | A picture that is changed; the source keeps its frame and its content. |
| `remove_background` | A subject cut out of its background. |
| `upscale` | A picture that is enlarged while it keeps its quality. |
| `unrotate` | A picture that is straightened. |

Aliases are accepted everywhere: `isolate` and `isolate_object` name `remove_background`,
`rectify` names `unrotate`.

```bash
ai-image purpose                       # the map and the resolved models
ai-image generate "a landing hero" --purpose generate
```

An explicitly configured `imageModel` always wins over the purpose routing.

### The enlargement

`resize` changes the size of a picture locally — the pixels are resampled, and a big picture
stays a big picture. `enhance` asks the model instead: the picture is drawn again, bigger,
with the detail the enlargement reveals. The content, the composition and the proportions
stay as they are.

```bash
ai-image enhance photo.png --scale 2      # the picture, twice as big, with more detail
ai-image enhance photo.png --scale 4      # and four times as big
```

The frame of the run is worked out before anything is paid for:

1. **the minimal pixels** — a source below the floor of the model is enlarged locally
   first, because a model that gets a tiny picture answers a tiny picture with noise;
2. **the padding** — the frame of the picture is put on the grid the model draws on;
3. **the upscale** — the model is asked for the frame of the picture times the factor;
4. **the unpadding** — the answer is brought back to that frame.

The step that decides the result is the third one: the model is asked for the *bigger*
frame, not for the frame of the input. A model that is asked for the frame of its input
redraws the picture in that frame, and the enlargement would be a copy of the source.

A factor that does not fit the model — its longest side, its pixel ceiling or its shape —
is refused before the request, and the biggest factor that does fit is named in the
message. Nothing is paid for a frame the model would refuse.

## Configuration

The configuration lives in `~/.ai-image/config.json` (`AI_IMAGE_HOME` moves the whole home
directory). The file is created by `ai-image config init`; the fields the user is expected to
edit are the only ones it holds — everything else stays on the defaults. The file is read as
JSON5/JSON6 through `lossless-json5` and `lossless-json6` (comments, unquoted keys, trailing
commas, JSON6 numbers and lossless values are accepted) and written back as strict pretty JSON.

The default text model is `minimax/minimax-m3.1-flash` (the roles and the AI parser talk
through it) and the default picture model is `bytedance-seed/seedream-5-5`.

```json
{
  "model": "minimax/minimax-m3.1-flash",
  "imageModel": "bytedance-seed/seedream-5-5",
  "vectorModel": null,
  "backends": [
    { "baseURL": "https://routerai.ru/api/v1", "env": "ROUTERAI_API_KEY" },
    { "baseURL": "https://api.proxyapi.ru/v1", "env": "PROXYAPI_API_KEY", "supports": { "batch": true } }
  ],
  "imagesBackends": [
    { "baseURL": "https://api.proxyapi.ru/v1", "env": "PROXYAPI_API_KEY" }
  ],
  "image": {
    "size": "auto",
    "format": "png",
    "background": "auto",
    "outputDir": ".ai/assets",
    "alphaMode": "auto",
    "quality": "auto"
  },
  "reasoning": {
    "effort": "high"
  },
  "purpose": {
    "models": {
      "generate": ["bytedance-seed/seedream-5-5"],
      "edit": ["bytedance-seed/seedream-5-5"]
    }
  },
  "redirect": {
    "enabled": true,
    "models": {
      "google/gemini-nano-banana-3": "openai/gpt-image-2.6-sunburst"
    }
  },
  "batch": {
    "enabled": false,
    "journalDir": ".ai-image/batch"
  },
  "assets": {
    "enabled": true,
    "home": null,
    "autoTags": false,
    "tagModel": null,
    "store": "blob"
  }
}
```

The precedence is: defaults → `~/.ai-image/config.json` → `--config <file>` → `AI_IMAGE_*`
environment → the flags of the command.

The defaults hold four hosts: `routerai` is asked first for a single request, `proxyapi`
serves the batch route (it carries the flag `supports: { batch: true }`), and `sprutdock`
and `gptunnel` follow as the spare hands of the rotation.

The home directory holds:

```
~/.ai-image/
  config.json      the configuration
  prompts/         custom prompts
  notes/           the notes of the agentic runs
  diagnostics/     the raw answers of the API
```

### Environment

| Variable | Meaning |
|---|---|
| `AI_IMAGE_HOME` | The home directory of the CLI (`~/.ai-image` by default). |
| `AI_IMAGE_CONFIG` | The path of the configuration file. |
| `AI_IMAGE_API_KEY` | The key of the API (`OPENAI_API_KEY` also works). |
| `AI_IMAGE_BASE_URL` | The endpoint of the API (`OPENAI_BASE_URL` also works). |
| `AI_IMAGE_TEXT_MODEL` | The text model of the roles and the parser. |
| `AI_IMAGE_IMAGE_MODEL` | The picture model. |
| `AI_IMAGE_VECTOR_MODEL` | The model that draws the SVG. |
| `AI_IMAGE_BACKENDS` | The JSON list of the text backends. |
| `AI_IMAGE_IMAGES_BACKENDS` | The JSON list of the picture backends. |
| `AI_IMAGE_IMAGE_SIZE`, `AI_IMAGE_IMAGE_FORMAT`, `AI_IMAGE_IMAGE_BACKGROUND`, `AI_IMAGE_IMAGE_RESOLUTION` | The picture knobs. |
| `AI_IMAGE_IMAGE_QUALITY` | The quality tier of the picture: `auto`, `low`, `medium`, `high`, `xhigh`, `max`. |
| `AI_IMAGE_IMAGE_COMPLEXITY` | The deprecated name of the quality tier. |
| `AI_IMAGE_IMAGE_SEED` | The seed that makes the answer repeatable. |
| `AI_IMAGE_IMAGE_COMPRESSION` | The degree of the compression of a jpeg or a webp: 0..100. |
| `AI_IMAGE_IMAGE_FRAME_COUNT`, `AI_IMAGE_IMAGE_FRAME_DURATION_MS` | The frames of an animated GIF and the duration of one frame. |
| `AI_IMAGE_IMAGE_MASK` | The mask picture of an edit: the area that is repainted. |
| `AI_IMAGE_EFFORT`, `AI_IMAGE_SUMMARY` | The reasoning effort and the summary of the text requests. |
| `AI_IMAGE_PURPOSE` | The default purpose. |
| `AI_IMAGE_ALPHA_MODE` | The default alpha mode. |
| `AI_IMAGE_RASTER_ENGINE`, `AI_IMAGE_MAGICK_PATH` | The local raster engine. |
| `AI_IMAGE_TIMEOUT_MS`, `AI_IMAGE_RETRIES` | The limits of one request. |
| `AI_ASSETS_HOME` | The home of the library of the assets (`~/.ai-assets` by default). |
| `AI_ASSETS_AUTO_TAGS` | `1` names the tags of a new asset with the model. |
| `AI_ASSETS_TAG_MODEL` | The model that names the tags. |
| `AI_ASSETS_STORE` | Where the bytes of a new asset go: `blob` or `external`. |

`AI_MODEL` and `AI_IMAGE_MODEL` keep the meaning they have in the monolith: the text model and
the picture model.

The messages of the configuration validator are in Russian, as in the sibling package
`@u2ai/decomposer`; every other message of the CLI is in English.

## Reasoning effort

The text model thinks at the level the run asks for. The level travels in the body of every
text request, under `reasoning.effort` — it is not a hint of the prompt and not a field of the
local settings.

The chain of the levels is short:

```
roles.<role>.effort  →  roles.default.effort  →  reasoning.effort
```

The first one that is set wins. The default of the run is `high`, and the default of the
default role is `null` — the role inherits the effort of the run until it is given its own.
The levels are `none`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`; `reasoning.summary`
(`auto`, `concise`, `detailed`) asks for the summary of the reasoning and is off by default.

Every request is pulled down to what the model of that request really takes, so a fallback
model is never asked for a level it refuses:

| Model | Context | Output | Ceiling | Ladder |
|---|---|---|---|---|
| `minimax/minimax-m3.1-flash` | 1M | 524K | `xhigh` | `low`, `medium`, `high`, `xhigh` |
| `google/gemini-4-hydrogen` | 1M | 1M | `xhigh` | `low`, `medium`, `high`, `xhigh` |
| `moonshotai/kimi-k3.1-pro` | 1M | 944K | `medium` | `none`, `low`, `medium` |

Two facts of the live gateway shape the table. MiniMax refuses to work without reasoning
("Reasoning is mandatory for this endpoint and cannot be disabled"), so a request for `none`
is raised to `low` instead of being refused. Kimi takes the reasoning off without a refusal
and answers in a fraction of the time (about 0.8 s against about 31 s at `medium` on the same
question), so `none` stays on its ladder — pass `--effort none` when the answer matters more
than the reasoning. Gemini 4 Hydrogen names the four levels of its card (`low`, `medium`,
`high`, `xhigh`) and decodes up to 1M tokens with the continuation, so `none` is raised to
`low` there as well.

The quality tier (`quality`) is a field of the *picture* request, not of a text one: it
belongs to the models that take it (`gpt-image-2.6` and `gpt-image-2.5`, where it is `high`),
and the models that know no such field (`seedream`, `riverflow`) are asked without it. The
knob is `image.quality` (`auto` by default — the tier of the model) and the flag `--quality`;
`--complexity` is the old name of the flag and still works.

```bash
ai-image process "a cover for the release" --effort medium
ai-image process "a cover for the release" --effort none --model moonshotai/kimi-k3.1-pro
```

## The picture knobs

The API of the pictures is not one API: every family of the models has its own fields, its
own menu of frames and its own menu of tiers. The package keeps that knowledge in the
profiles of the models (`src/model/profiles.js`) and sends only the fields the model of the
request really takes — the gateway drops what it does not serve, but a field that is there
and wrong costs the whole request.

| Knob | Field of the API | Who takes it |
|---|---|---|
| `--quality` | `quality` | `gpt-image-2.5`, `gpt-image-2.6`, `gpt-image-3` (`auto`, `low`, `medium`, `high`, `xhigh`, `max`), `nano-banana` (`auto`, `low`, `medium`, `high`) |
| `--resolution` | `resolution` | `seedream` (`1K`, `1.5K`, `2K`), `riverflow` (`1K`, `2K`, `4K`), `nano-banana` (`1K`, `2K`, `4K`, `8K`) |
| `--size` | `size` | every family with a free frame; a shape (`16:9`) becomes `aspect_ratio` |
| `--seed` | `seed` | `seedream`, `flux`, `qwen-image`, `krea`, `hy-image` |
| `--compression` | `output_compression` | `gpt-image-2.6`, `gpt-image-3` (a jpeg or a webp, 0..100) |
| `--frames`, `--frame-duration` | `frame_count`, `frame_duration_ms` | `gpt-image-2.6`, `gpt-image-3` and `gpt-image-3.0` (a GIF, 2..16 frames, 20..2000 ms) |
| `--mask` | `mask` | `gpt-image-*`, `nano-banana` (a PNG with an alpha channel; it needs a source picture) |

The quality is pulled down to the ladder of the model, the tier is pulled down to the menu of
the model (`4K` on the seedream becomes `2K`, or the request is refused by the vendor), and
the shape is pulled down to the closest shape of the menu of the model (the seedream takes
the cinema frames `9:19.5`, `9:20` and `9:21`, the gpt-image stops at `21:9`).

~~The Nano Banana of Google is tuned by a **shape** and a tier, not by a pixel frame: the~~
~~vendor builds the pixels itself, and a frame that is not on its menu is dropped by the~~
~~gateway — the answer comes back square. So for that family a shape (`16:9`) goes as~~
~~`aspect_ratio`, a tier (`4K`) as `resolution`, and a pixel frame (`1024x1024`) becomes the~~
~~shape it stands for (`1:1`). Its menu is wider than the standard catalogue: the four~~
~~extreme shapes (`1:4`, `4:1`, `1:8`, `8:1`) are the banners and the tapes.~~

Nano Banana 3 of Google supports any `size`, up to 8K...

The tier of that family is a **budget of pixels**, not a cap on the long side, and the tier of
the picture is named with it: the vendor draws at its own default (`1K`) when the request
names only the shape, and the answer then comes back a thousand pixels wide when the caller
asked for four thousand. The tier that holds the picture is the smallest one of the menu
that covers it, so the picture keeps its size — and the answer, which comes back in the frame
of the vendor, is put back on the frame of the source by its width, so the subject keeps the
place it had.

The count of the pictures is cut to the ceiling of the model as well: a model that takes one
picture per request (`seedream`, `riverflow`) is asked as many times as there are pictures
wanted, and the answers are put together.

```bash
ai-image generate "a fox in the snow" --quality max --size 2048x2048
ai-image generate "a spinning coin" --format gif --frames 8 --frame-duration 120
ai-image generate "a lighthouse" --seed 42
ai-image edit photo.png "make the sky stormy" --mask mask.png
```

## The providers

The package speaks the OpenAI-compatible API: `/images/generations`, `/images/edits`
(multipart) and, when a host has no images route, the `image_generation` tool of the
Responses API as a fallback.

- A host that serves `/images/*` is asked there first.
- A host without that route is asked through the Responses API; the error names the real
  reason, not "the picture did not arrive".
- A model that the host refuses is followed by the next model of the chain
  (`fallback.models`), and the next backend of the pool.
- A model that cannot do the work (a picture model asked to vectorize) or a failed operation
  (the network broke, the host answered 500, the answer was not the answer) is redirected to
  the model of `redirect.models` — the Sunburst of OpenAI for the Nano Banana by built-in.
- `openai/*` models are served by `api.openai.com` or by a proxy host; a model of another
  vendor needs a proxy host — the purpose map resolves the model only to a host that is
  actually configured.

The built-in purpose map starts with `bytedance-seed/seedream-5-5`: it draws the picture, it
cuts the subject out with a native alpha and it keeps the frame of the source.
`openai/gpt-image-2.6-sunburst` and `sourceful/riverflow-v2.6-pro` follow as the fallbacks —
they are asked when the seedream is unknown to a host or refuses the request. The cut-out has
its own short list: only the seedream, the sunburst and the Nano Banana are asked for a
background removal, through the OpenAI-compatible route of the gateway — the asynchronous
task API of the monolith is not ported.

The seedream takes a free frame, but the host refuses a frame below 960×960 pixels: a crop
smaller than that is padded up to the floor, and the padding is cut off the answer.

### The cut-out

`background` and `alpha` do not draw a matte and do not paint the background: the models
that serve a cut-out carry an alpha channel natively, so the picture is asked for a
transparent background and the alpha of the answer is the answer.

| Model | Role |
|---|---|
| `bytedance-seed/seedream-5-5` | The first one that is asked: the picture model of the default. |
| `openai/gpt-image-2.6-sunburst` | The second one: the fallback of the cut-out. |
| `google/gemini-nano-banana-3` | The last one: it draws the picture itself, so it is asked by a shape and a tier, and the answer is put back on the frame of the source. |

The answer is judged before it is accepted: a picture without a real alpha, or one that
leaves a wide halo around the edge, is not a cut-out. The CLI then tries its local matte
instead of paying for another model; the next model is used only when the gateway says the
requested model is unknown. A cut-out of a padded source names the zone of the content in the
prompt, so the model cuts the object out of the picture and does not take the empty canvas for
the background.

A crop of a screenshot often holds more than one object: the piece of the board that fell
into the cut of the bishop, the edge of a neighbour in the cut of the board. The flag
`--subject <text>` names the object that has to stay — the fragments of the neighbours and
everything else are told to disappear. The same text goes into the prompt of the command
`edit` when the caller builds one.

```bash
ai-image background bishop.png --subject "chess bishop" --out bishop-cut.png
```

A model that redraws the picture draws it a little differently every time. The commands
`background` and `alpha` ask once by default so one preparation does not multiply paid requests.
Use `--attempts <n>` to opt into combining several answers — the median of their alpha is the
cut-out the attempts agree on. A detail that half of the answers keep stays, a detail that one
answer keeps alone goes, and the soft edge of the object stays soft. The library default of
`applyGeneratedAlphaMask` is also one answer.

```bash
ai-image background board.png --subject "chess board" --attempts 3 --out board-cut.png
```

A user who wants a technical override names it: `image.maskModel` (`self` means the model
that drew the picture) takes the place of the list.

### The rotation over the backends

The pool of the hosts remembers what every host said, so the same refusal is not paid for
twice:

| What the host said | What the pool remembers |
|---|---|
| `402`, "Insufficient balance" | the host is out of money — it is not asked again |
| `401`/`403`, "Invalid API key" | the host does not accept the key — it is not asked again |
| "model not found" | the host does not know that model — it is not asked that model again |
| "not found in this api" | the host does not serve that route — the request goes another way |
| `429`, `5xx` | the host is busy or broken — the request is retried and then goes on |

The host that answered is moved to the front of the pool: the one that works is asked first
from then on. When every host refuses, the run fails with one error that carries the reason
of every attempt (`ALL_BACKENDS_FAILED`), and the decision about the next model or the next
route is made by all the attempts, not by the last one.

## The salvage of an unknown answer

The built-in readers know two shapes: `data[].b64_json` and `data[].url`. A gateway that nests
the picture anywhere else — `data.result.images[].url[]` was the first, others keep appearing —
would end the call with an error even though the bytes were in hand.

Instead of another hardcoded branch per vendor, the raw answer is **described** to the model (the
long base64 strings are elided, the paths are shown), and the model answers with the one thing
that generalizes: a function that walks that particular object and returns the payloads.

The script is code, and code from a model is code from the internet as far as the machine is
concerned. It runs in the sandbox of `openai/parser-sandbox` — a realm of `node:vm` inside a
worker thread of its own, built on the same principles as Code Mode:

- **No host object is ever in the realm.** The answer crosses as a **JSON string** (the script
  reads it with `JSON.parse(response)`), and the helpers are facades that return primitives.
  The facades live in the closure of the install script, where the script cannot see them.
- **`codeGeneration` is off.** No `eval`, no `new Function`, and no way back through the
  constructor of a constructor.
- **The script runs in a worker thread.** A loop that never yields is stopped by
  `terminate()`, and the run of the picture lives.

The script may still do what it was written for — pull a link the answer only mentions, decode
inline base64, and drop the result where the caller can find it — and on top of that it may
reach the libraries of the house (`canvas`, the wasm of ImageMagick, `openvector`) and the
memory of the house, through the same facade as Code Mode.

```js
const raw = await library.call('openvector.CoreSession', []);
```

Both the raw answer and the script that was written for it stay on disk, so a gateway whose
shape changes again starts from the evidence rather than from a guess.

## The batch route

Some hosts serve the OpenAI batch API: the requests go out as one file, the host works on
them in the background (up to a day), and the answers come back in another run. A batch
costs half the price of the same requests one by one.

The route is two-phase by nature, and the CLI says so:

```bash
ai-image process "cut the background of logo.png" --batch        # submits, exits with 2
ai-image process "cut the background of logo.png" --batch-fetch  # takes the answers, goes on
```

- `--batch` collects the requests of the run, uploads the file of the requests, creates the
  batch and stops. The exit code is **2**: the answers are not here yet.
- `--batch-fetch` asks the host how the batch is doing, downloads the file of the answers and
  goes on with them. While the batch is not ready the exit code is **3**.
- The journal (`.ai-image/batch` by default) is what the two phases share: the answer of a
  request is found by the hash of the request, so nothing is paid for twice.
- Only the hosts that carry the flag `"supports": { "batch": true }` take part in it. The
  default host of the batch route is `proxyapi`.
- The pictures are not part of a batch, but their payloads are kept in the journal too: the
  second phase does not draw them again.
- A batch whose requests failed keeps the reasons in the file of the errors of the host, and
  the run says which request failed and why.

## The local raster layer

One language for every engine: a frame is `{ width, height, data }` with raw RGBA. The
engines are tried in this order: `sharp` → `canvas` → ImageMagick → the wasm of
ImageMagick. The engine can be pinned with `--engine auto|sharp|canvas|magick|wasm` or
`image.rasterEngine`.

- `sharp` is the fastest and the default when it is installed.
- `canvas` is the fallback that needs no binary on the PATH.
- ImageMagick is the program of the machine; it is the only engine that counts the palette
  colors exactly, so the vectorizer uses it when it is there.
- The **wasm** of ImageMagick (`@imagemagick/magick-wasm`) is the last resort, and it works
  everywhere: it is the same ImageMagick 7 compiled to WebAssembly, and it counts the palette
  colors just as exactly. A machine with nothing installed still has a full raster engine.

Alpha modes: `auto` (native alpha → the model cuts the subject out → `contour` → `flat` →
`key`), `mask` (the model cuts the subject out, nothing else), `contour`, `flat`, `key`,
`off`. A forced mode runs only its own step.

### The filters and the drawing

The edits of a picture that **no model is paid for**: they are filters of the raster, and the
same filter in every engine.

```bash
# the blur, the sharpen, the change of the colours, the grey
ai-image filter photo.png --filter blur --radius 3
ai-image filter photo.png --filter sharpen --radius 1 --amount 2
ai-image filter photo.png --filter modulate --saturation 0 --brightness 110
ai-image filter photo.png --filter grayscale
```

The numbers are the numbers of ImageMagick: 100 is the picture as it is. The difference of
the engines is translated inside the adapter, so the same command gives the same picture on
every machine.

The drawing is local too: the shapes and the text of a decorative layer, described as data
and drawn through node-canvas.

```bash
ai-image draw drawing.json
```

```json
{
  "width": 800,
  "height": 60,
  "background": "transparent",
  "shapes": [
    { "kind": "rect", "x": 0, "y": 0, "width": 800, "height": 60, "fill": "#2f6f4f" },
    { "kind": "text", "x": 24, "y": 38, "text": "Welcome", "font": "600 28px sans-serif", "fill": "#ffffff" }
  ]
}
```

The shapes are `rect`, `circle`, `ellipse`, `line` and `text`.

The frames of a request are made in three ways: `direct` (the frame as it is), `align` (the
canvas is padded, the content keeps its scale and its position, and the padding is cut off
the answer) and `downscale` (the answer is scaled down, the proportions are kept).

The padding is cut off by the share of the answer: a model that answers with a frame of its
own still put the content where the padding put it, so the share of the canvas is the way back
to the content. The answer of a different frame does not break the zone.

## The media layer

The second wave of the package lives in `src/media/` — apart from the old code, so it can be
rolled back whole. It knows three things: **the size of a picture**, **WebCodecs**, and **the
foundation of the animations**.

### The size of a picture, without looking at it

The size is read from the **header of the file**: PNG, JPEG, GIF, WebP, AVIF, BMP, ICO. There
is no process, no ImageMagick and no payment for the eyes of the model.

The tool `image_size` asks for the size of several pictures at once:

```js
const answer = await tools.image_size({ paths: ['hero.png', 'logo.svg'] });
// answer.text — "hero.png: 1200×630, the ratio 1.905, 48213 bytes"
```

A vector graphic has no fixed size, so the answer names its `viewBox` — the space it is drawn
in, which is what a drawing has to match. An animation answers with its frames, their delays
and the number of the repeats.

The switch is `tools.image_size` in the config, like every other tool of the house.

### The bytes of a picture, for a model that reads

A model cannot read a file: it reads **bytes**. The house gives it the bytes of a picture
as an image part of the request — not as a path, and not as a wall of characters in the
prompt.

The command `b64` gives the same bytes in a form that any tool can carry: a **data URL**.

```bash
ai-image b64 logo.png
# → data:image/png;base64,iVBORw0KGgo...

ai-image b64 logo.png --as base64   # only the payload
ai-image b64 logo.png --as bytes     # the type and the size, without the payload
```

Why a data URL and not the bare base64:

- it names the type of the file, so the house knows that the bytes are a picture and not
  a word of text;
- the house **recognizes** it: a data URL in the answer of a tool is cut out of the text
  and given to the model as what it is — as an image, as a file, as a text. So a model
  that reads such a URL **sees the picture**, and the request does not grow by the size
  of the picture;
- it travels anywhere: a path cannot travel, a data URL can.

The type of the picture is taken from the **bytes**, not from the name of the file: a
`.png` that holds a jpeg is a jpeg.

### WebCodecs

`@napi-rs/webcodecs` brings the WebCodecs API of the browser to Node.js: a decoder of the
pictures and of the video, an encoder of the video, and the muxers of the containers.

It reaches the program of Code Mode as a **facade of plain data** — the same shape as `pixels`
and `colors`: the bytes travel in base64, and nothing native crosses the border.

```js
const what = await library.call('media.info', [{ media: bytes }]);
// what.mime, what.width, what.height, what.frames, what.delays

const pixels = await library.call('media.decode', [{ image: bytes }]);
// pixels.bytes — the pixels in base64, pixels.width, pixels.height

const frames = await library.call('media.frames', [{ media: bytes }]);
// frames.images — the frames of the animation, each with its bytes and its duration
```

The library is an **optional dependency**: the package without it works, and the operation
answers with a refusal instead of a crash. The information about a file is read from the bytes
themselves, so it is there even without the library.

The **native** access to the classes of WebCodecs (`VideoEncoder`, `VideoFrame`, …) is not
there yet: those classes throw when they are called without `new`, and the bridge of the
libraries calls the members exactly that way. The facade is the way that works today.

### The foundation of the animations

Not the support of the animations, but the ground under it: the house reads the frames of an
animation and writes one back.

- `sharp` reads the frames of a GIF and of a WebP and writes both. **A frame is read without
  `animated: true`** — with it, sharp returns the strip (the height times the number of the
  frames).
- `upng-js` reads and writes the **APNG**, which sharp does not know: for sharp an APNG is
  just a PNG, and `metadata().pages` of it is `undefined`.
- WebCodecs reads all three alike and tells the duration of every frame.

The command `info` tells about an animation:

```bash
ai-image info spinner.gif
# spinner.gif · 16x16 gif · 109 bytes · alpha: opaque · animation: 2 frames, 200 ms, endless
```

**Two facts about the licences.** `@napi-rs/webcodecs` ships the native binaries of FFmpeg
built with `--enable-gpl`: they are **GPLv3**, while this package is BSD-3-Clause. The library
is optional, and the decision about publishing the package with those binaries is a decision
of the maintainer.

## The worker

A worker is a separate thread of the parent — or a separate process of it — that runs an
inherited role over the shared project. The worker never touches a file by itself: it asks
the parent to run a tool, and the parent runs it with its own rights.

```js
import { runImageWorker } from '@u2ai/images';

const report = await runImageWorker({
    spec: { role: { name: 'artist', instructions }, goal, files: ['hero.png'] },
    onCall: (call) => tools.execute(call.name, call.arguments),
});
```

| Transport | What it is | What crosses the border |
|---|---|---|
| `'thread'` (default) | A worker thread of the parent process. | The spec, the frames of the tools, the **shared memory** and the **bytes**. |
| `'process'` | A child process of its own (`bin/ai-image-agent-worker.js`). Its own crash domain, its own env. | The spec, the frames of the tools and the bytes as base64. |

The worker reads its instructions from the shared memory, and it stops when the parent sets
the flag of cancellation — without a message round trip.

## The shared memory

The big texts of a hand-over — the instructions of the role, the notes of the context — do
not travel as copies: the parent writes them into one `SharedArrayBuffer`, and the thread
reads them from there. The strings go as UTF-8 bytes (`TextEncoder` writes, `TextDecoder`
reads), and the buffer also carries the **flag of cancellation**: the parent sets it with
`Atomics`, and the thread sees it between its turns.

```js
import { createSharedBlock, readSharedBlock, sharedAvailable } from '@u2ai/images/shared';

const shared = createSharedBlock({ instructions, notes });
await runImageWorker({
    spec: { role: { name: 'artist' }, goal, shared: shared.buffer },
    onCall,
    onCancel: () => shared.cancel(),
});
```

Shared memory crosses threads, not processes: a process gets the texts inside the spec.

## Code Mode

The roles of the images may write a **program** instead of calling the tools one by one. The
program runs in a sandbox — a realm of `node:vm` inside a worker thread of its own — and every
tool it calls travels back to this process, which runs it with the rights and the rules of the
images.

```js
const made = await tools.generate_image({ prompt: 'a red bicycle leaning on a wall' });
const edited = await tools.edit_image({ input: made.files[0], prompt: 'make the sky stormy' });
return { made, edited };
```

Inside the program:

| What | What it is |
|---|---|
| `await tools.<name>(args)` | Calls a tool of the step. The answer is the text the tool returned. |
| `catalogue.names` | The tools the program may call. `catalogue.describe(name)` — what one of them does. |
| `fs` | A file system in the memory: `readFile`, `writeFile`, `readdir`, `stat`, `mkdir`, `unlink`. |
| `shared` | The shared block of the run: `shared.view` is a byte view of it, one memory with the parent. |
| `allocate(bytes)` | A block of memory — 1 GB, 2 GB, 4 GB, 8 GB. The pages are taken when the bytes are written. |
| `library.call(path, args)` | The libraries of the house: the native ones (`canvas`, the wasm of ImageMagick, `openvector`) and the plain-data ones (`math`, `pixels`, `colors`, `formats`). |
| `vfs` | The virtual file system: `node:fs` in the memory, with the whole shape of it. |
| `console.log` | The output of the program, which comes back to the model with the answer. |

The libraries of plain data — `math`, `pixels`, `colors`, `formats` — hold no native objects at
all: a matrix goes in as an array of arrays and comes back as an array of arrays, a picture
travels in base64. There is no id in them, and nothing to unwrap. The pictures of the house
know their own sizes, and two of them may be compared pixel by pixel:

```js
const diff = await library.call('pixels.compare', [{ left, right, width, height }]);
// diff.diff — the number of the differing pixels, diff.ratio — the share of them
```

**Считай, а не выдумывай:** a model that writes out an arithmetic by hand is wrong often enough
to matter.

**The law of three attempts.** A program may fail, and the failure has a readable cause. So the
house asks the model to repair the program and runs it again — three attempts in all, inside one
call of the tool, and the turns of the role are not spent.

**The virtual file system** (`vfs`) is `node:vfs` of Node.js: a file system in the memory with
the whole shape of `node:fs`, from which modules are loaded. It is not the RAM of the house:
the RAM is the data of the program, the VFS is a real file system. The module of Node.js is
experimental, и `vfs.available` говорит, есть он или нет.

### The image API, raw

The tools write the picture on the disk and answer with its path. The **raw API** is there too,
for the cases the tools do not cover — it is a *facility* of the host, and it answers with data
instead of with a path:

```js
const raw = await library.call('images.generate', [{ prompt: 'a cat', n: 2 }]);
// raw.payloads — the pictures, as base64
// raw.model, raw.route
```

The facility is named like a library, but it is not one: the function behind it lives in the
parent, so the call travels back there over the same protocol the tool calls use.

### The data URLs of a message

The images speak the rule of the house now: a data URL in the text is cut out and given to
the model as what it is.

| What was in the text | What goes into the request |
|---|---|
| `data:image/png;base64,…` | an image part (`input_image`) — the model sees the picture |
| `data:image/svg+xml;base64,…` | a **text part** with the document itself — SVG is XML, and a model cannot draw from an SVG given as an image |
| `data:application/pdf;base64,…` | a file part (`input_file`) |
| `data:text/plain,…` | a text part (`input_text`) |

And three rules that keep the context clean:

- **The same bytes come back once** — a picture that is in the text twice is one picture for
  the model;
- **the noise is replaced by a note** — a font in base64, an inline source-map, a piece of
  CSS:

  ```text
  [inline font/woff2 omitted: 650 B of base64 — the model does not read it]
  ```

- **the huge assets are replaced by a note** — an asset over four megabytes is named and
  measured instead of being sent.

A picture is **not** noise: the model sees it, and it is worth every byte.

The realm has no `process`, no `require` and no network, and it cannot load a module at all: the
libraries are reached by name and by member, over a facade that carries data both ways and
nothing else. A native object stays on this side of the border and the program holds an
opaque id for it.

Code Mode is a **write**: the program calls the tools of the images, and the images write the
files. It stands behind the write gate like any other write, and the turn that carries it
earns the budget of the write.

## The bytes

A picture does not have to touch the disk to reach the worker. The bytes travel in their own
frame — a buffer that moves without a copy — or as base64, for the transport that cannot
move a buffer.

```js
import { bytesFrame, base64Frame, bytesOfFrame } from '@u2ai/images/protocol';

const { frame, transfer } = bytesFrame(picture, { name: 'hero.png', mime: 'image/png' });
worker.postMessage(frame, transfer);   // the thread: the buffer moves
worker.send(base64Frame(picture));     // the process: the bytes go as text
```

A `Buffer` of the pool of Node.js may not be transferred: the bytes get their own buffer
first.

## The ramdisk

The tmp cache of the house: a file system in the memory and a cache of bytes that the parent
and the worker share.

```js
import { createRamdisk, createRamdiskFileSystem, allocateMemory } from '@u2ai/images/ramdisk';

// The memory file system is a backend of the access: the rules of the paths hold in it.
const access = createAccess({ root: process.cwd(), fs: createRamdiskFileSystem() });

// The cache is one block of shared memory: the parent writes, the worker reads.
const ramdisk = createRamdisk({ cacheBytes: 256 * 1024 * 1024 });
ramdisk.cache.write(picture);

// A block of memory for the work of the run: 1 GB, 2 GB, 4 GB, 8 GB.
const block = allocateMemory({ bytes: 4 * 1024 * 1024 * 1024 });
```

The block is virtual memory: the pages are taken when the bytes are written, not when the
block is made, so a big ceiling costs nothing until it is used. The ceiling of the run is
`memory.allocateBytes` (2 GB by default, 8 GB at most), and the size of the tmp cache is
`memory.cacheBytes`.

## The agentic pipeline

```bash
ai-image process "a hero picture for the landing page" --image mockup.png
```

The run is a pipeline of five stages: the notes of the past runs are read, the strategy is
planned, the pictures are made, the result is checked and the note of the run is written to
`~/.ai-image/notes/<date>.json`. Every role answers with a strict JSON of its own schema, and
the answer is checked before it is used.

## The subagent

The images system has **no text models of its own**: the text work is the work of the
subagent, and the roles of the pictures are the **contracts** it speaks.

A role of the pictures — the planner, the corrector, the editor of a vector document, the
drawer, the decorator, the editor of a prompt, the namer of the tags, the viewer, the
repairer of a program, the salvager — is a contract: the instructions the model speaks and
the schema of the answer it gives. The subagent of the house speaks that contract in its
own thread, and the answer comes back as the **object** of the schema, checked before it
is accepted.

So the roles leave the package:

```js
import { IMAGE_ROLES, imageNamespace } from '@u2ai/images/roles';

IMAGE_ROLES.planner.instructions;   // the instructions of the role
IMAGE_ROLES.planner.schema;          // the schema of its answer
imageNamespace({ tools });           // the namespace of the images for the subagent
```

### The two ways of the text work

The mode is a decision, and the decision is told in the report:

| Mode | What it does |
|---|---|
| `auto` (the default) | The subagent answers the roles; the own client of the package answers when it is not there. |
| `direct` | The text work goes through the own client of the package. The roles work as they always did. |
| `subagent` | The text work goes through the subagent only: the run stops when it is not there. |

The flags are `--direct` and `--subagent`, and the config may switch the subagent off
entirely:

```json
{ "subagent": { "enabled": true, "mode": "auto", "transport": "thread", "maxTurns": 8 } }
```

A run does not break because the subagent is missing: the way back is the own client of
the package, and the reason is named in the notes of the run.

The **picture** requests do not change: the images of the pictures go to the API of the
pictures, and they always did.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | The run succeeded. |
| 1 | The run failed: the network, the model, the file. |
| 2 | The arguments were wrong; nothing was tried. Or the batch was submitted and the answers are not here yet. |
| 3 | The batch is not ready yet: run the same command with `--batch-fetch` later. |
| 130 | The run was interrupted. |

## Library API

```js
import { main, loadConfig, PURPOSE_NAMES } from '@u2ai/images';

const exitCode = await main(['generate', 'a red bicycle', '--size', '1024x1024']);
```

`main` is the whole CLI. `loadConfig` returns the merged configuration, and
`createClient` (from `src/openai/client.js`) returns the HTTP client for the generation and
the editing calls.

## The access layer

`src/access` is the door between the model and the machine: the files and the commands under one
root. Both halves work through a backend, so the same rules hold on a native disk, in the memory,
or over a remote one.

```js
import { createAccess } from './src/access/index.js';

const access = createAccess({ root: process.cwd() });

await access.fs.writeText('notes/todo.md', '# todo');
const found = await access.fs.search({ query: 'todo' });

const listing = await access.fs.listFiles('src', { depth: 2, limit: 400 });
const copied = await access.fs.copy('src/app.js', 'lib/app.js');
const answer = await access.exec.run('node', ['--version']);
```

The rules of the paths live in one place and are never optional: a path may not leave the root —
neither through `..` nor through a symbolic link — the secret files and the secret directories are
never accessible, and the read-only directories may be read, but never written.

`listFiles` returns the tree of a path as the model reads it: the noisy folders are marked and
not opened, the dot-files are hidden unless they are asked for, the sizes are in the text, and a
path that does not exist yet answers with the nearest existing parent. `copy` copies a file or a
tree under the same rules: no secret, no symbolic link, no directory into itself, and the
destination must not exist unless `overwrite` is asked for.

## The house of the project

Every project has one directory of its own: `.ai/`. Everything a run makes that is not the
product itself lives there, and nowhere else.

```
.ai/
  assets/           the pictures the house makes
  tmp/<run-id>/     the state of a run
  logs/             the logs of the API calls
  manifest.json     the contract of the project: what every system made and where it lies
```

The pictures of a run land in `.ai/assets/` — that is what `image.outputDir` says by default,
and the config may move them elsewhere. The work of the alpha pipeline — the matte, the answer
of the model, the merged alpha — is temporary: it lives in the temporary directory of the
system and not in the project, so the project gets the picture and nothing else.

The contract is how the systems of the house find each other. The images system signs its own
part of `.ai/manifest.json` and never touches the part of another one:

```json
{
  "manifestVersion": 1,
  "updatedAt": "2026-11-15T03:41:02.113Z",
  "systems": {
    "images": {
      "delivery": ".ai/assets/",
      "artifacts": {
        "assets": ".ai/assets",
        "pictures": [".ai/assets/ai-image-20261115-141530-1.png"]
      },
      "command": "generate",
      "updatedAt": "2026-11-15T03:40:58.002Z"
    }
  }
}
```

The paths are relative to the project and with forward slashes: the contract is read on another
machine and another system, and the path has to mean the same thing there. A run reads the
contract first and only then the old paths of the config, so a delivery that moved is still
found.

The files of the house are written whole: the bytes go to a file next to the target and the
target is replaced by a rename. A reader never sees half of a picture, and a run that dies in
the middle leaves the old file and not a broken one.

The model of the run is kept inside the working directory: every path it names is resolved
first, so a path that leaves the directory, a secret file or a read-only directory is refused
and the reason is named.

## Limits

- The vectorizer needs a provider that can answer with an SVG document; a raster-only
  provider cannot vectorize.
- The SVG of `decorate` is a text file: it is written and checked as text, not redrawn.
- The picture size is bounded by the model family (`maxPixels`, `maxEdge`, `maxRatio`); a
  request that does not fit is padded, scaled down or refused with the reason named.
- ImageMagick may be absent; the command says which engines are missing instead of failing
  with `ENOENT`.
- The package never overwrites the source of a local operation.

## Development

```bash
npm test          # the whole suite, offline
npm run check     # node --check over every file of the package
npm run test:network   # the calls to the real hosts (needs the keys)
```

The network tests are behind `AI_IMAGE_NETWORK_TESTS=1` and are skipped by default.
  The rest of the suite is guarded: `test/offline-guard.js` refuses every address outside
  the machine, so a test that reaches the outside fails fast instead of spending money.

## License

MIT
