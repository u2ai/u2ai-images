/**
 * @file src/help.js
 * @module help
 * @purpose The command table and the help text of `ai-image`.
 * @exports COMMANDS, HELP, commandNames, helpFor
 * @ai.hint keep
 */

/**
 * Every command of the CLI: the name, what it does, and how it is called.
 *
 * The table is the single source of truth: the help text is built from it, and the dispatcher
 * looks the command up here before it loads the module that runs it.
 * @type {ReadonlyArray<{ name: string, summary: string, usage: string }>}
 */
export const COMMANDS = Object.freeze([
    { name: 'generate', summary: 'Generate a picture from a prompt.', usage: 'ai-image generate "<prompt>" [--image <file>] [--purpose <name>] [--size <WxH>]' },
    { name: 'edit', summary: 'Edit a picture with a prompt.', usage: 'ai-image edit <file> "<prompt>" [--reference <file>] [--purpose <name>]' },
    { name: 'vectorize', summary: 'Turn a raster into SVG.', usage: 'ai-image vectorize <file> [--out <file.svg>]' },
    { name: 'svg', summary: 'Edit a vector document with a text model, or tidy it.', usage: 'ai-image svg edit|polish|inspect|draw <file.svg> ["what to change"] [--out <file.svg>]' },
    { name: 'decorate', summary: 'Build a decorative layer: a CSS rule or an SVG file.', usage: 'ai-image decorate "<description>" [--kind css|svg] [--out <file>]' },
    { name: 'crop', summary: 'Crop a box out of a picture, cut its padding off or crop by content (smartcrop).', usage: 'ai-image crop <file> [--x <n> --y <n> --width <n> --height <n>] [--trim] [--smart --aspect 16:9 --focus x,y,w,h]' },
    { name: 'pad', summary: 'Extend the canvas to a frame, without touching the picture.', usage: 'ai-image pad <file> --width <n> --height <n> [--color <css>]' },
    { name: 'fit', summary: 'Fit a picture into a frame.', usage: 'ai-image fit <file> --width <n> --height <n> [--mode contain|cover|fill]' },
    { name: 'resize', summary: 'Change the size of a picture.', usage: 'ai-image resize <file> [--width <n>] [--height <n>]' },
    { name: 'enhance', summary: 'Enlarge a picture with the model: more detail, same picture.', usage: 'ai-image enhance <file> [--scale <n>]' },
    { name: 'trim', summary: 'Cut the uniform or transparent edges off.', usage: 'ai-image trim <file> [--fuzz <n>]' },
    { name: 'split', summary: 'Cut a picture into a grid of tiles.', usage: 'ai-image split <file> --rows <n> --cols <n>' },
    { name: 'alpha', summary: 'Build a real alpha channel for a picture.', usage: 'ai-image alpha <file> [--alpha-mode auto|mask|contour|flat|key|off] [--subject <text>] [--prompt <text>] [--attempts <n>]' },
    { name: 'background', summary: 'Remove the background of a picture.', usage: 'ai-image background <file> [--alpha-mode auto|mask|contour|flat|key|off] [--subject <text>] [--prompt <text>] [--attempts <n>]' },
    { name: 'compare', summary: 'Compare pictures: a sheet and a difference map.', usage: 'ai-image compare <file> <file> [--mode sheet|difference|both]' },
    { name: 'compose', summary: 'Compose pictures: blend them on one canvas or place them side by side.', usage: 'ai-image compose <file> <file>... [--layout blend|row|column|grid] [--blend <mode>] [--out <file>]' },
    { name: 'draw', summary: 'Draw a picture locally: shapes and text, without a model.', usage: 'ai-image draw <drawing.json>' },
    { name: 'filter', summary: 'The local filters of a picture: blur, sharpen, colours, grey.', usage: 'ai-image filter <file> --filter blur|sharpen|modulate|grayscale' },
    { name: 'info', summary: 'Tell what a picture is: format, frame, alpha, weight.', usage: 'ai-image info <file>' },
    { name: 'b64', summary: 'The bytes of a picture as a data URL — so a model can see it.', usage: 'ai-image b64 <file> [--as url|base64|bytes]' },
    { name: 'jxl', summary: 'Encode, decode, inspect and pack/extract layers of JPEG XL pictures (ISO/IEC 18181).', usage: 'ai-image jxl encode|decode|info|layers|pack <file> [--out <file|dir>] [--lossless] [--as url|base64|bytes]' },
    { name: 'purpose', summary: 'Show the purpose map and the model each purpose resolves to.', usage: 'ai-image purpose [--list]' },
    { name: 'process', summary: 'Run the agentic pipeline over a task.', usage: 'ai-image process "<task>" [--image <file>] [--reference <file>]' },
    { name: 'assets', summary: 'The library of the assets: add a file, find one, remove one.', usage: 'ai-image assets add|list|search|show|use|tag|rm|restore|purge|tags|path [args]' },
    { name: 'config', summary: 'Create, show or locate the configuration.', usage: 'ai-image config [init|show|path]' },
    { name: 'acp', summary: 'Run the Agent Client Protocol agent: stdio, for an editor.', usage: 'ai-image acp' },
    { name: 'help', summary: 'Show the help of a command.', usage: 'ai-image help [command]' },
]);

/**
 * The extra notes of a command: its modes, sub-commands and the flags that are easy to
 * confuse. Shown by `ai-image <command> --help` and `ai-image help <command>`.
 * @type {Readonly<Record<string, { notes: string[], flags?: string[] }>>}
 */
const COMMAND_NOTES = Object.freeze({
    generate: {
        notes: [
            'The prompt comes from the arguments or from stdin (a pipe).',
            '`--format svg` draws a vector document; `--purpose` picks the model of the task.',
            'Without `--out` the picture lands in the output directory (`.ai/assets` by default, or `image.outputDir`).',
        ],
    },
    edit: {
        notes: [
            'The first positional is the source picture; the prompt follows it.',
            '`--reference <file>` adds another reference picture (repeatable); `--purpose remove_background` cuts the subject out.',
            'For a cut-out from a crop with overlapping objects or lettering: name every unwanted thing and where it is, add `--background transparent` and pick a model with native alpha (`google/gemini-nano-banana-3` or `bytedance-seed/seedream-5-5`). Example: `ai-image edit board-crop.png "remove background from image and chess piece from left-top corner" --background transparent --image-model google/gemini-nano-banana-3 --out assets/images/chessboard.png`.',
            'Then run `ai-image trim <file> --transparent-only --out <file>` when the transparent margins must be cut off, and check the result with `view_image`.',
        ],
    },
    vectorize: { notes: ['A raster picture becomes an SVG document. Without `--out` the SVG lies next to the source (`<name>.svg`).'] },
    svg: {
        notes: [
            'Modes: edit | polish | inspect | draw (the mode is the first word, otherwise the first word is the file and the mode is edit).',
            '`ai-image svg inspect logo.svg` — name the problems (exit code 1 when there are some).',
            '`ai-image svg polish logo.svg` — local tidy. `ai-image svg edit logo.svg "what to change"` — a text model edits the document.',
            '`ai-image svg draw logo.svg "a fox badge" --width 512 --height 512` — draw a document from nothing with a text model.',
        ],
    },
    decorate: { notes: ['`--kind css` writes a CSS rule into styles/decor/, `--kind svg` an SVG file into assets/decor/. `--image` adds a reference picture.'] },
    crop: { notes: ['`--x --y --width --height` cuts a box; `--trim` cuts its padding off instead (`--fuzz`, `--transparent-only`). `--smart` ignores the box and cuts the content-aware box (smartcrop) for `--aspect <ratio>` (for example 16:9 or 1.5); `--focus "x,y,w,h"` names the main element whose details must stay inside the crop.'] },
    pad: { notes: ['Grows the canvas to `--width x --height`, the picture keeps its place. `--color` is any CSS color or `transparent`.'] },
    fit: { notes: ['Modes: `--mode contain | cover | fill | smart` (default cover). `smart` covers the frame with the content-aware box; `--focus "x,y,w,h"` names the element that must stay inside.'] },
    resize: { notes: ['Give `--width`, `--height`, `--max-side` or `--factor`; the missing side keeps the proportions.'] },
    enhance: { notes: ['`--scale <n>` is how many times bigger the model is asked to draw (2 by default).'] },
    trim: { notes: ['`--fuzz <0-255>` is the tolerance of the edge; `--transparent-only` trims only transparent pixels.'] },
    split: { notes: ['`--rows` and `--cols`; without `--out` the tiles are written next to the source (`<name>-tiles/`).'] },
    alpha: { notes: ['`--alpha-mode auto|mask|contour|flat|key|off`, `--subject "<object>"` to keep, `--prompt "<text>"` to name what has to go, `--attempts <n>` paid model attempts.', 'For a photographic crop with overlapping objects or letters, use `ai-image edit <crop> "<what to remove>" --background transparent --image-model <model>` — the local `contour`/`flat`/`key` modes leave halos and plates there.'] },
    background: { notes: ['Same flags as `alpha`; the result is a PNG with a transparent background (`<name>-background.png`).', '`--trim` removes transparent margins after a successful cutout; without it the original canvas is kept. Use it for tightly bounded assets, not when the original alignment is needed.', '`--subject "<object>"` names what has to stay; `--prompt "<text>"` names exactly what has to go (the background, overlapping letters, a neighbour object).', 'For a crop with overlapping objects or lettering, use `ai-image edit <crop> "<what to remove>" --background transparent --image-model <model> --out <file.png>` instead of the local `contour`/`flat`/`key` modes: the local modes only work on a flat background.'] },
    compare: { notes: ['`--mode sheet | difference | both`, `--layout row | column | grid`, `--labels`, `--gap`, `--frame`.'] },
    compose: {
        notes: [
            'Layouts: `blend` (default, overlay on one canvas), `row` (side by side), `column` (stacked), `grid` (with `--cols`).',
            'Blend modes: normal, multiply, screen, overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion, add, subtract, average, negation, hue, saturation, color, luminosity. A comma list maps one mode per overlay (the last repeats).',
            '`--opacity <n[,n]>` is 0..100 per overlay; `--fit none|contain|cover|fill` resizes inputs into `--width x --height` (a cell in layouts, the overlay/canvas frame in blend); `--size WxH` is the output canvas; `--extend` grows the canvas to fit all content; `--anchor` places images (`center`, `top-left`, `top-right`, `bottom-left`, `bottom-right`, `top`, `bottom`, `left`, `right`); `--color` is the background or gap colour; `--gap` and `--cols` shape the layout.',
            'Examples: `ai-image compose base.png overlay.png --blend multiply --opacity 60 --out blend.png`; `ai-image compose a.png b.png c.png --layout row --fit contain --width 640 --height 480 --gap 16 --color white --out row.png`; `ai-image compose a.png b.png --layout blend --size 1600x900 --extend --anchor top-left --out canvas.png`.',
        ],
    },
    draw: { notes: ['The drawing is JSON (a file or an inline JSON argument): `{ "width": 800, "height": 600, "shapes": [ ... ] }`.'] },
    filter: { notes: ['`--filter blur | sharpen | modulate | grayscale`; the local knobs: `--radius`, `--amount`, `--brightness`, `--saturation`, `--hue`.'] },
    info: { notes: ['Prints the format, the frame, the bytes, the alpha, the animation and the purpose of the picture.'] },
    b64: { notes: ['`--as url` (default) prints a data URL, `--as base64` only the payload, `--as bytes` the type and the size. In `--json` the payload is in the JSON object.', 'A JPEG XL picture is decoded to PNG first: `image/jxl` is not accepted by model providers, and the PNG data URL is seen directly without a temporary file.'] },
    jxl: {
        notes: [
            '`encode <file> [--out <file.jxl>] [--lossless] [--compression 92]` writes JPEG XL from any picture the raster layer reads.',
            '`decode <file.jxl> [--out <file.png>]` writes PNG, or with `--as url|base64|bytes` prints the PNG as a data URL/base64 without a temporary file — the way a model sees it.',
            '`info <file.jxl>` prints the frame, alpha and animation of the JPEG XL file.',
            '`layers <file.jxl> [--out <dir>] [--format png|jxl]` extracts the layers of a layered JPEG XL (the embedded layer frames of a packed file; `00-base` plus `NN-<name>` layers). A layered file without embedded layer data writes its composite frame and says so.',
            '`pack <base> <layer>... [--out <file.jxl>]` packs pictures into one layered JPEG XL with the base as the canvas and the rest as blended layers; the layer data travels with the file so `layers` can extract it later.',
        ],
    },
    purpose: { notes: ['Lists the purposes (decompose, generate, edit, remove_background, upscale, unrotate) and the model each resolves to.'] },
    process: { notes: ['The agentic pipeline over a task: plan, make, check, note. `--image <file>` gives the source, `--reference <file>` extra references.'] },
    assets: {
        notes: [
            'Actions: add <file> --tags a,b | list | search "<words>" | show <name> | use <name> --mode path|url|base64|bytes | tag <name> <tags> | rm <name> | restore <name> | purge <name> | tags | path',
            '`add` takes `--name`, `--collection`, `--description`, `--store blob|external`, `--auto-tags` (a model names tags).',
            'The library lives in ~/.ai-assets (AI_ASSETS_HOME changes it). `rm` is soft: the file stays.',
            'In PowerShell quote the tag list: --tags "logo,sign" (an unquoted comma splits the argument).',
        ],
    },
    config: { notes: ['`init` creates ~/.ai-image/config.json, `show` prints the resolved config (secrets shortened), `path` prints the file path.'] },
    acp: { notes: ['Speaks the Agent Client Protocol over stdin/stdout for an editor.'] },
});

/**
 * The help text of one command.
 * @param {string} name the command name
 * @returns {string|null} null when the command is unknown
 * @exports
 * @ai.hint pure
 */
export function helpFor(name) {
    const key = String(name ?? '').trim().toLowerCase();
    const command = COMMANDS.find((item) => item.name === key && item.name !== 'help');
    if (!command) return null;
    const notes = COMMAND_NOTES[key]?.notes ?? [];
    return [
        `ai-image ${command.name} — ${command.summary}`,
        '',
        'Usage:',
        `  ${command.usage}`,
        ...(notes.length ? ['', 'Notes:', ...notes.map((line) => `  ${line}`)] : []),
        '',
        'Shared options: --out <file|dir>, --json, --dry-run, --verbose, -c/--config <path>, -h/--help.',
        'Run `ai-image --help` for every command and the full list of options.',
    ].join('\n');
}

/**
 * The names of every command, in the order of the table.
 * @returns {string[]}
 */
export function commandNames() {
    return COMMANDS.map((command) => command.name);
}

/**
 * The help text of `ai-image`.
 * @type {string}
 */
export const HELP = `ai-image — AI image processor: generate, edit, size, crop, pad and clean up pictures

Usage:
  ai-image <command> [options]

Interface:
  In a terminal, ai-image opens the graphical dashboard of the house: the stages,
  the progress, the live log and the operator line. The internal worker is
  ai-image-worker; it owns the ordinary stdout and stderr and talks to the shell
  over a versioned IPC protocol.

  A pipe, a redirect, --json, --quiet and --headless use the worker directly. The
  machine output stays the same: --json prints one json object per line on stdout.

Commands:
${COMMANDS.map((command) => `  ${command.name.padEnd(11)} ${command.summary}`).join('\n')}

Common options:
  -c, --config <path>   Path to ~/.ai-image/config.json.
  -o, --out <path>      Output file or directory (the command decides which).
      --json            Machine-readable answer on stdout.
      --quiet           Only the result of the run.
      --headless        The worker without the graphical shell.
      --ascii           The symbols of the terminal without the unicode ones.
      --dry-run         Show what would be done, without calling the API.
      --direct          The text work through the own client of the package, without the sub-agent.
      --subagent        The text work through the sub-agent only: the run stops without it.
  -v, --verbose         More detail about what happens.
  -h, --help            This text.
      --version         The version of the package.

Batch options:
      --batch           Submit the requests of the run as one batch and stop (exit code 2).
      --batch-fetch     Take the answers of the submitted batches and go on (exit code 3 while
                        the batch is not ready yet).
                        Only the hosts with "supports": { "batch": true } take part in it.

Host options:
      --base-url <url>  The host that serves the request — the pools of the run are replaced
                        by it, and to nowhere else. The key of the host is found by itself:
                        the entry of the configuration with the same address, the variable
                        the address suggests (APIMART_API_KEY for api.apimart.ai), or the
                        variable of --key-env.
      --api-key <key>   The key of that host, given right here.
      --key-env <name>  The name of the variable of the system that carries the key.

Background removal:
  The cut-out is asked of bytedance-seed/seedream-5-5, of openai/gpt-image-2.6-sunburst and
  of google/gemini-nano-banana-3: all three carry an alpha channel natively, so the picture is
  asked for a transparent background and the alpha of the answer is the answer. The mode auto
  takes the native alpha of the picture first, then asks the model, and falls back to the
  local contour.
  For a crop that holds more than one object (overlapping lettering, a neighbour piece, a
  board fragment), name exactly what has to go in a prompt and use the edit route:
    ai-image edit <crop> "remove background and <unwanted objects and where they are>" \
      --background transparent --image-model google/gemini-nano-banana-3 --out <file.png>
  The local contour/flat/key modes only work on a flat background; do not loop on them when
  a photographic crop leaves a plate or a halo.

Generation options:
  -m, --model <name>    Model override.
      --image-model <name>  Image model override.
      --effort <level>   Reasoning effort of the text requests: none | minimal | low | medium |
                         high | xhigh | max (high by default; the level is pulled down to what
                         the model of the request really takes).
      --summary <mode>   The summary of the reasoning: auto | concise | detailed (none by default).
      --quality <tier>   The quality tier of the picture: auto | low | medium | high | xhigh | max
                         (auto by default — the tier of the model: high for gpt-image-2.6, nothing
                         for the models that know no such field; the tier is pulled down to the
                         ladder of the model).
      --complexity <tier>  The old name of --quality.
      --purpose <name>  Purpose: decompose | generate | edit | remove_background | upscale |
                        unrotate (aliases: isolate, isolate_object, rectify).
      --size <WxH>      Frame of the picture.
      --resolution <tier>  Resolution tier: 512 | 1K | 1.5K | 2K | 3K | 4K | 8K.
      --format <fmt>    Output format: png | jpeg | webp | gif | svg.
      --background <b>  Background: auto | opaque | transparent.
      --seed <n>        The seed that makes the answer repeatable (the models that keep it).
      --compression <n>  The degree of the compression of a jpeg or a webp: 0..100.
      --frames <n>      The frames of an animated GIF: 2..16.
      --frame-duration <ms>  The duration of one frame of an animated GIF: 20..2000.
      --mask <file>     The mask of the area to repaint: a PNG with an alpha channel, of the
                         size of the source. It needs a source picture (--image or an edit).
  -n, --count <n>       How many pictures to make.
      --reference <file>  An extra reference for an edit (repeatable).
      --image <file>    A reference picture for a generation or a decoration.

Local options:
      --engine <name>   Raster engine: auto | sharp | canvas | magick | wasm.
      --filter <name>  The local filter: blur | sharpen | modulate | grayscale.
      --radius <n>     The radius of the blur or of the sharpen, in pixels.
      --amount <n>     The amount of the sharpen.
      --brightness <n> The brightness of the colours, 100 is the picture as it is.
      --saturation <n> The saturation of the colours, 100 is the picture as it is.
      --hue <n>        The hue of the colours, 100 is the picture as it is.
      --x <n> --y <n>  Corner of the crop.
      --width <n> --height <n>  Frame of the result.
      --max-side <n>    The longest side of the result.
      --factor <n>      How many times bigger the result is.
      --scale <n>       How many times bigger the model is asked to draw the picture (enhance).
      --trim            Cut the uniform or transparent edges off.
      --fuzz <n>        How far a color may differ and still be the same edge (0-255).
      --transparent-only  Trim only the transparent edges.
      --rows <n> --cols <n>  Grid of the split or of the compose grid.
      --fit <name>      Fit of a composed picture into its frame or cell: none | contain | cover | fill.
      --blend <mode>    Blend mode of compose: normal | multiply | screen | overlay | darken | lighten |
                        color-dodge | color-burn | hard-light | soft-light | difference | exclusion |
                        add | subtract | average | negation | hue | saturation | color | luminosity
                        (a comma list maps one mode per overlay).
      --opacity <n>     Opacity of compose overlays, 0..100 (a comma list maps one per overlay).
      --anchor <name>   Anchor of a composed picture: center | top | bottom | left | right |
                        top-left | top-right | bottom-left | bottom-right.
      --extend          Grow the compose canvas to fit all content (and the requested size).
      --mode <name>     Mode of the command: compare (sheet|difference|both), fit (contain|cover|fill,
                        the default), alpha (auto|mask|contour|flat|key|off) or assets use
                        (path|url|base64|bytes). Not the mode of the text work — use --direct
                        or --subagent for that.
      --as <name>       The shape of the answer of \`b64\`: url | base64 | bytes.
      --alpha-mode <name>  Alpha mode: auto | mask | contour | flat | key | off.
                           The mode mask asks the model to cut the subject out; the mode auto
                           takes the native alpha of the picture first.
      --subject <text>    What the cut-out has to keep: the name of the object.
                           Everything else goes away, the fragments of the neighbours too.
      --attempts <n>      How many times the model is asked for the cut-out (1 by default).
                           Extra attempts are paid requests; their answers are combined.
      --layout <name>   Layout of compare or compose: row | column | grid (compose also blend).
      --frame <shape>   Frame of the comparison: 16:9, 2.39:1, 800x600.
      --gap <n>         The gap between the cells of the comparison.
      --labels          Write the name of every picture on the sheet.
      --kind <css|svg>  The technique of a decoration.

Vector graphics:
  The house asks google/gemini-nano-banana-3 for a document through the native SVG task of
  the images route: RouterAI takes task: "svg" with input_references, EpicAI takes
  task_type: "svg" with images, APIMart takes task: "svg" as an async task with image_urls
  (the Ext model google/gemini-nano-banana-3-ext takes generation_type: "svg_layering" and
  aspect_ratio). The answer is an editable multi-layer SVG; for Nano Banana 3 the document
  may carry inline raster layers as data URIs. A host without that task is asked through
  the text route (Responses API). The Sunburst of OpenAI is the fallback: it takes
  "output_format: svg". The config may pin another model with "vectorModel".

  ai-image vectorize picture.png --out picture.svg     trace a raster as a document
  ai-image generate "a fox badge" --format svg --out fox.svg   draw a new document

  The document that comes out of the tracing is finished in two stages: a text model reads
  it as code and names the edits, and the local stage tidies what is left. The picture is
  never redrawn — the shapes stay the shapes.

  ai-image svg inspect picture.svg                     name the problems of a document
  ai-image svg polish picture.svg                     the local check and the local tidy
  ai-image svg edit picture.svg "add a title"         edit the document with a text model

Configuration:
  ~/.ai-image/config.json  The configuration file.
  AI_IMAGE_*              Environment overrides (AI_IMAGE_HOME changes the directory).

The library of the assets:
  The library is shared: every system of the house may put a file into it and take one out of
  it. It lives in ~/.ai-assets (AI_ASSETS_HOME changes the directory).

  ai-image assets add picture.png --tags logo,sign     put a file into the library
  ai-image assets search "sign"                       find an asset by its words
  ai-image assets show logo                            what an asset is and where its file is
  ai-image assets use logo --mode path                take an asset out: path | url | base64 | bytes
  ai-image assets tag logo sign,dark                   change the tags of an asset
  ai-image assets rm logo                              take an asset out; the file stays
  ai-image assets restore logo                         bring it back
  ai-image assets purge logo                           remove the file for good
  ai-image assets path                                 where the library lives

  A file that goes into the library is copied into it, and the index keeps the name, the
  tags and the collection. With --store external the file stays where it is and the library
  only points at it. The removal marks the row and leaves the file on the disk: the path
  that is written in the code of a project does not break.

  The tags of a new asset may be named by a model that looks at it: --auto-tags on the
  command, or "assets": { "autoTags": true } in the configuration. The model is a small one
  and it is paid for once — at the moment the asset goes into the library. The tags of the
  person come first, and the model only adds to them.

Examples:
  ai-image vectorize example.png --out example.svg
  ai-image svg edit example.svg "add a title and name the paths"
  ai-image svg polish example.svg
  ai-image generate "a fox badge" --format svg --out fox.svg
  ai-image generate "a red bicycle leaning on a wall" --size 1024x1024
  ai-image edit photo.png "make the sky stormy" --purpose edit
  ai-image edit photo.png "remove uncertain objects and remove background" --background transparent
  ai-image edit board-crop.png "remove background from image and chess piece from left-top corner" --background transparent --image-model google/gemini-nano-banana-3 --out assets/images/chessboard.png
  ai-image edit piece-crop.png "remove background from image and remaining/partials (of) letters, remove chessboard from right-bottom corner" --background transparent --image-model bytedance-seed/seedream-5-5 --out assets/images/chess-piece.png
  ai-image crop photo.png --x 10 --y 20 --width 640 --height 480 --out cut.png
  ai-image trim photo.png --transparent-only --out tight.png
  ai-image fit photo.png --width 1200 --height 800 --mode cover
  ai-image enhance photo.png --scale 2                a bigger picture with more detail
  ai-image background logo.png --out logo-cut.png
  ai-image background bishop.png --subject "chess bishop" --out bishop.png
  ai-image background piece.png --prompt "remove background and remaining letters, remove chessboard from right-bottom corner" --image-model bytedance-seed/seedream-5-5 --out piece.png
  ai-image compare before.png after.png --mode both --labels
  ai-image filter photo.png --filter blur --radius 3     a local filter, no model is paid
  ai-image draw drawing.json                            shapes and text, drawn locally
  ai-image info photo.png --json
  ai-image b64 photo.png                           a data URL the model can see
  ai-image b64 photo.png --as bytes                the type and the size only
  ai-image generate --help                         the help of one command
  ai-image help assets                             the actions and flags of assets
  ai-image purpose
  ai-image process "cut the background of logo.png" --batch
  ai-image process "cut the background of logo.png" --batch-fetch
  ai-image assets add logo.png --tags logo,sign
  ai-image assets search "sign"
`;
