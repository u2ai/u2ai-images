/**
 * @file src/agent/tool-specs.js
 * @module agent/tool-specs
 * @purpose The catalogue of the tools the roles may call: their names, their parameters and the
 *          config switch that turns each of them off.
 *
 *   The catalogue lives apart from the executor on purpose. The executor knows what a crop does;
 *   the catalogue knows what the model is told about it. The description the model reads is part
 *   of the behaviour of a tool: a vague description makes the model guess the arguments, and the
 *   guess is paid for in a failed call and a wasted turn.
 *
 *   The config switches are named after the domain (`image_crop`), not after the wire name
 *   (`crop_image`), because the switches describe what a user turns off, and a user thinks in
 *   domains. The mapping lives here, in one place.
 *
 *   The tools that mean the same thing in every package of the house — read a file, list a
 *   directory, look at a picture, cut one — come from `shared/tools.js`. The tools of the
 *   images win over them: a package that has its own `view_image` keeps its own.
 *
 * @exports TOOL_SPECS, TOOL_NAMES, CONFIG_KEYS, toolSpecs, enabledToolNames, configKeyFor,
 *          toolEnabled
 * @ai.tags tools, specs, config
 * @ai.hint keep
 */

import { mergeToolSpecs } from '@u2ai/shared/tools';

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const bool = (description) => ({ type: 'boolean', description });

/**
 * Every tool the images know, with the schema of its arguments.
 *
 * `configKey` is the switch in `config.tools` that disables the tool; `roles` lists the roles the
 * tool belongs to (an empty list means every role may use it).
 * @type {Readonly<Record<string, {configKey: string, description: string, parameters: object, required: string[], roles: string[]}>>}
 */
const OWN_TOOL_SPECS = Object.freeze({
    generate_image: {
        configKey: 'image_generate',
        description: 'Make a picture from a prompt. The picture lands in the assets of the run unless '
            + 'the output names another path.',
        parameters: {
            type: 'object',
            properties: {
                prompt: str('What the picture shows.'),
                output: str('Path of the written file, relative to the working directory.'),
                model: str('The model of the picture. Empty = the model of the run.'),
                size: str('The frame of the picture, WIDTHxHEIGHT.'),
                format: str('The format of the file: png | jpeg | webp.'),
                background: str('The background of the picture: auto | opaque | transparent.'),
                count: int('How many pictures to make. Default 1.'),
            },
            required: ['prompt'],
            additionalProperties: false,
        },
        required: ['prompt'],
        roles: [],
    },
    edit_image: {
        configKey: 'image_edit',
        description: 'Change a picture with a prompt. The source keeps its frame and its content '
            + 'unless the prompt says otherwise. For a cut-out from a crop with overlapping objects '
            + 'or lettering, use a prompt that names every unwanted thing and where it is, with '
            + '`background: "transparent"` — for example "remove background from image and chess piece '
            + 'from left-top corner" or "remove background from image and remaining/partials (of) letters, '
            + 'remove chessboard from right-bottom corner" — and a model with native alpha '
            + '(`google/gemini-nano-banana-3` or `bytedance-seed/seedream-5-5`). Then trim the '
            + 'transparent margins and look at the result with `view_image`.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture, relative to the working directory.'),
                prompt: str('What has to change. For a cut-out name exactly what to remove and where it is.'),
                output: str('Path of the written file, relative to the working directory.'),
                model: str('The model of the picture. Empty = the model of the run; use google/gemini-nano-banana-3 or bytedance-seed/seedream-5-5 for transparency.'),
                size: str('The frame of the picture, WIDTHxHEIGHT.'),
                format: str('The format of the file: png | jpeg | webp.'),
                background: str('The background of the picture: auto | opaque | transparent. Use transparent for a cut-out.'),
            },
            required: ['input', 'prompt'],
            additionalProperties: false,
        },
        required: ['input', 'prompt'],
        roles: [],
    },
    crop_image: {
        configKey: 'image_crop',
        description: 'Cut a box out of a picture, or cut its padding off.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the source itself.'),
                x: int('Left edge of the box in pixels.'),
                y: int('Top edge of the box in pixels.'),
                width: int('Width of the box in pixels.'),
                height: int('Height of the box in pixels.'),
                trim: bool('1 to cut the uniform or transparent padding off.'),
                smart: bool('1 to cut the box the content draws attention to (content-aware crop) instead of the given x/y/width/height. Give aspect (for example "16:9" or 1.5) and optionally focus "x,y,w,h" with the box of the main element that must stay inside.'),
                aspect: str('The aspect ratio of the smart crop: 16:9, 4:3 or a number (width / height). Empty = the whole frame.'),
                focus: str('The box of the element the crop must keep: "x,y,w,h" in the pixels of the source. Empty = the whole picture decides.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    pad_image: {
        configKey: 'image_pad',
        description: 'Extend the canvas of a picture to a frame, without touching the picture.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the source itself.'),
                width: int('Width of the canvas in pixels.'),
                height: int('Height of the canvas in pixels.'),
                color: str('The colour of the padding: transparent or a CSS colour.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    fit_image: {
        configKey: 'image_fit',
        description: 'Put a picture into a frame, keeping the ratio or filling it.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the source itself.'),
                width: int('Width of the frame in pixels.'),
                height: int('Height of the frame in pixels.'),
                fit: str('How the picture sits in the frame: contain | cover | fill | smart.'),
                focus: str('For fit=smart only: the box "x,y,w,h" of the element that must stay inside the frame.'),
            },
            required: ['input', 'width', 'height'],
            additionalProperties: false,
        },
        required: ['input', 'width', 'height'],
        roles: [],
    },
    enhance_image: {
        configKey: 'image_enhance',
        description: 'Enlarge a picture with the model: the same picture, bigger, with the detail '
            + 'the enlargement reveals. The proportions and the content stay as they are — the '
            + 'model is paid for this one, unlike a plain resize.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the assets of the run.'),
                scale: int('How many times bigger the picture is drawn: 2, 3 or 4. Default 2.'),
                model: str('The model of the enlargement. Empty = the model of the purpose.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    alpha_image: {
        configKey: 'image_alpha',
        description: 'Build a real alpha channel for a picture. The model modes (auto/mask) cut the '
            + 'subject out with native transparency; the local modes (contour/flat/key) work only on a '
            + 'flat uniform background and leave a plate or a halo on a photographic crop with '
            + 'overlapping text/objects. For such a crop use `edit_image` with `background: "transparent"` '
            + 'and a prompt naming what to remove (the background, the letters, the neighbour object).',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the source itself.'),
                mode: str('How the alpha channel is built: auto | mask | contour | flat | key | off.'),
                subject: str('What the cut-out has to keep: the name of the object.'),
                prompt: str('What has to go: the background, overlapping letters, a neighbour object.'),
                model: str('The model of the cut-out. Empty = the model of the purpose.'),
                attempts: int('Paid model attempts. Default 1.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    vectorize_image: {
        configKey: 'image_vectorize',
        description: 'Trace a raster into an SVG document. The document keeps the shapes and the '
            + 'palette of the source, and it is a document a browser opens as it is.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written document. Empty = next to the source.'),
                prompt: str('What the tracing has to keep.'),
                model: str('The model of the tracing. Empty = the vector model of the run.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    edit_svg: {
        configKey: 'image_vectorize',
        description: 'Edit a vector document with a text model: it reads the document as code and '
            + 'names the edits that bring it to a clean state. The picture is not redrawn.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the document, relative to the working directory.'),
                output: str('Path of the written document. Empty = the document itself.'),
                task: str('What has to change. Empty = bring the document to a clean state.'),
                model: str('The text model of the editor. Empty = the model of the run.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    draw_svg: {
        configKey: 'image_vectorize',
        description: 'Draw a vector document with a text model: it writes the whole document as code — '
            + 'the paths, the letters, the frame and the viewBox. The document is code, so a text model '
            + 'writes it: the result opens in a browser as it is, may be restyled and animated from the '
            + 'outside, and carries no raster inside.',
        parameters: {
            type: 'object',
            properties: {
                output: str('Path of the written document, relative to the working directory.'),
                prompt: str('What the document has to show.'),
                width: int('The width of the frame, in pixels.'),
                height: int('The height of the frame, in pixels.'),
                model: str('The text model of the drawer. Empty = the model of the run.'),
            },
            required: ['prompt'],
            additionalProperties: false,
        },
        required: ['prompt'],
        roles: [],
    },
    polish_svg: {
        configKey: 'image_vectorize',
        description: 'Check and tidy a vector document, without a model: the frame, the namespace, '
            + 'the balance of the tags, the scripts and the whitespace.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the document, relative to the working directory.'),
                output: str('Path of the written document. Empty = the document itself.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    filter_image: {
        configKey: 'image_filter',
        description: 'Apply a local filter to a picture: blur, sharpen, modulate the colours, or '
            + 'turn it grey. These are the edits of a picture that no model is paid for — they are '
            + 'filters of the raster, and they cost nothing.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the source picture.'),
                output: str('Path of the written file. Empty = the source itself.'),
                filter: str('The filter: blur | sharpen | modulate | grayscale.'),
                radius: int('The radius of the blur or of the sharpen, in pixels.'),
                amount: int('The amount of the sharpen.'),
                brightness: int('The brightness of the colours, 100 is the picture as it is.'),
                saturation: int('The saturation of the colours, 100 is the picture as it is.'),
                hue: int('The hue of the colours, 100 is the picture as it is.'),
            },
            required: ['input', 'filter'],
            additionalProperties: false,
        },
        required: ['input', 'filter'],
        roles: [],
    },
    compare_images: {
        configKey: 'image_compare',
        description: 'Compare pictures: a sheet of them side by side and a map of the difference.',
        parameters: {
            type: 'object',
            properties: {
                files: {
                    type: 'array',
                    description: 'The pictures of the sheet.',
                    items: str('Path of a picture, relative to the working directory.'),
                },
                output: str('Path of the written sheet. Empty = the assets of the run.'),
                layout: str('How the pictures lie in the sheet: row | column | grid.'),
                mode: str('What is made: sheet | difference | both.'),
                labels: bool('1 to write the name of every picture into the sheet.'),
            },
            required: ['files'],
            additionalProperties: false,
        },
        required: ['files'],
        roles: [],
    },
    view_image: {
        configKey: 'image_view',
        description: 'Look at a picture and describe it.',
        parameters: {
            type: 'object',
            properties: {
                input: str('Path of the picture, relative to the working directory.'),
                prompt: str('What to look for. Empty = describe the picture.'),
            },
            required: ['input'],
            additionalProperties: false,
        },
        required: ['input'],
        roles: [],
    },
    image_size: {
        configKey: 'image_size',
        description: 'Read the size of a picture of the project without looking at it: the pixels, '
            + 'the proportions and the bytes. The size is read from the header of the file, so it '
            + 'costs nothing and it is exact. A vector graphic has no fixed size, and the answer '
            + 'names its `viewBox` — the space it is drawn in, which is what a drawing has to '
            + 'match. An animation answers with its frames and their delays. '
            + 'Ask for several pictures at once when you need the size of many.',
        parameters: {
            type: 'object',
            properties: {
                paths: {
                    type: 'array',
                    description: 'The paths of the pictures, relative to the working directory.',
                    items: { type: 'string' },
                },
            },
            required: ['paths'],
            additionalProperties: false,
        },
        required: ['paths'],
        roles: [],
    },
    code_mode: {
        configKey: 'code_mode',
        description: 'Write a program (JavaScript, TypeScript, CoffeeScript 2, Civet, MoonBit, AssemblyScript, Blood, or a JSOX data document) and run it in a sandbox, instead of calling the tools '
            + 'one by one. The program runs in its own worker with its own realm: it has no process, no '
            + 'require and no network, and it cannot touch the disk by itself — but it may call your '
            + 'tools, and every call travels back to this process, which runs it with your rights and '
            + 'your rules. Use it when the work is a sequence of many calls: generating a picture and '
            + 'cutting it into three is one program, not four round trips. The program may await, and it '
            + 'may return the answer of the step. Inside it: `await tools.<name>(args)` calls a tool; '
            + '`catalogue.names` lists the tools you may call; `fs` is a file system in the memory; '
            + '`shared` is the shared block of the run; `allocate(bytes)` gives a block of memory; '
            + '`library.call("magick.ImageMagick.read", ...)` reaches the libraries of the house; '
            + '`console.log` writes to the output of the run. The program is sandboxed: a loop that never '
            + 'ends is stopped, and a mistake is an error, not a crash of the run. This tool writes: it is '
            + 'behind the write gate, and it earns the budget of the write.',
        parameters: {
            type: 'object',
            properties: {
                code: str('The program. The body of an async function: it may await, and it may return '
                    + 'the answer of the step. The tools are called as `await tools.name({ ... })`.'),
                language: { type: 'string', enum: ['js', 'typescript', 'coffee', 'civet', 'moonbit', 'assemblyscript', 'blood', 'jsox'], description: 'The language of the program: js (the default), typescript (TypeScript, native type stripping of Node.js and TypeScript 7.1+ for the full syntax), coffee (CoffeeScript 2), civet (Civet), moonbit (MoonBit), assemblyscript (AssemblyScript, compiled to WebAssembly), blood (Blood, compiled to WebAssembly) or jsox (a JSOX data document).' },
                purpose: str('One sentence: what the program has to do. It is written into the report '
                    + 'of the run.'),
                timeoutMs: int('How long the program may run, in milliseconds. The default is 60000.'),
            },
            required: ['code'],
            additionalProperties: false,
        },
        required: ['code'],
        roles: [],
    },
    asset_search: {
        configKey: 'asset_search',
        description: 'Find an asset in the library of the house: the pictures, the vectors, the icons '
            + 'and the fonts that are already there. The library is shared, and it is the reason a '
            + 'picture is not drawn twice: ask it before you draw. The answer is a list of the assets '
            + 'with their tags, their frame and the path of the file of each — the path is what the '
            + 'page links to.',
        parameters: {
            type: 'object',
            properties: {
                query: str('The words of the search: the subject of the picture, or a tag.'),
                kind: str('The kind of the asset: image | svg | video | model3d | font | icon | audio. '
                    + 'Empty = every kind.'),
                limit: int('How many assets to name. Default 20.'),
            },
            required: ['query'],
            additionalProperties: false,
        },
        required: ['query'],
        roles: [],
    },
    asset_add: {
        configKey: 'asset_add',
        description: 'Put a file into the library of the house, so that the next run finds it instead of '
            + 'making it again. The file is copied into the library, and the tags are the words that '
            + 'lead to it later.',
        parameters: {
            type: 'object',
            properties: {
                file: str('The path of the file, relative to the working directory.'),
                name: str('The name of the asset in the library. Empty = the name of the file.'),
                kind: str('The kind of the asset: image | svg | video | model3d | font | icon | audio. '
                    + 'Empty = the kind of the file.'),
                tags: str('The tags of the asset, separated by commas.'),
                collection: str('The collection the asset belongs to.'),
                description: str('One sentence about the asset: what it shows and what it is for.'),
            },
            required: ['file'],
            additionalProperties: false,
        },
        required: ['file'],
        roles: [],
    },
    asset_use: {
        configKey: 'asset_use',
        description: 'Take an asset out of the library of the house. Say how the bytes are needed: '
            + '"path" for a file that the page links to, "url" for a data URL that goes into the code, '
            + '"base64" for the bytes as they are written, "bytes" for the bytes themselves.',
        parameters: {
            type: 'object',
            properties: {
                name: str('The name of the asset in the library.'),
                mode: str('How the bytes are given: path | url | base64 | bytes. Default path.'),
            },
            required: ['name'],
            additionalProperties: false,
        },
        required: ['name'],
        roles: [],
    },
});

/**
 * The catalogue of the images: its own tools, and the tools of the house.
 *
 * The tools of the images win: a package that has its own `view_image` keeps it, and the
 * common one is not read twice.
 */
export const TOOL_SPECS = mergeToolSpecs(OWN_TOOL_SPECS);

/** The names of every tool, in catalogue order. */
export const TOOL_NAMES = Object.freeze(Object.keys(TOOL_SPECS));

/** The config switches of the tools, in catalogue order. */
export const CONFIG_KEYS = Object.freeze(TOOL_NAMES.map((name) => TOOL_SPECS[name].configKey));

/**
 * The config switch that belongs to a tool.
 * @param {string} name the name of the tool
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function configKeyFor(name) {
    return TOOL_SPECS[name]?.configKey ?? null;
}

/**
 * Whether a tool is switched on in the config.
 *
 * A tool that is not mentioned in `config.tools` is on: the config lists the exceptions, not the
 * permissions.
 * @param {object} tools the `tools` section of the config
 * @param {string} name the name of the tool
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function toolEnabled(tools, name) {
    const key = configKeyFor(name);
    if (!key) return false;
    return tools?.[key] !== false;
}

/**
 * Build the tool definitions in the Responses API shape.
 * @param {object} [tools] the `tools` section of the config; a false value switches the tool off
 * @param {{ names?: string[]|null, role?: string|null }} [options]
 *   `names` limits the list to these tools, `role` limits it to the tools of that role.
 * @returns {object[]}
 * @exports
 * @ai.hint pure
 */
export function toolSpecs(tools = {}, { names = null, role = null } = {}) {
    const wanted = new Set(names ?? TOOL_NAMES);
    const out = [];
    for (const [name, spec] of Object.entries(TOOL_SPECS)) {
        if (!wanted.has(name)) continue;
        if (!toolEnabled(tools, name)) continue;
        if (spec.roles.length && role && !spec.roles.includes(role)) continue;
        out.push({
            type: 'function',
            name,
            description: spec.description,
            parameters: spec.parameters,
        });
    }
    return out;
}

/**
 * The names of the tools that are switched on for a role.
 * @param {object} tools the `tools` section of the config
 * @param {{ role?: string|null }} [options]
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function enabledToolNames(tools = {}, { role = null } = {}) {
    return toolSpecs(tools, { role }).map((spec) => spec.name);
}
