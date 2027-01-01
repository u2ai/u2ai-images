/**
 * @file src/roles/planner.js
 * @module roles/planner
 * @purpose The planner of the strategy: what the picture is for, of what frame, with what
 *          background, and what has to happen to the source before the model sees it.
 * @depends agent/ask, agent/schemas, agent/effort, model/purpose
 * @usedBy agent/pipeline, commands/process
 * @exports PLANNER_INSTRUCTIONS, defaultStrategy, normalizeStrategy, planStrategy,
 *          libraryWords, findInLibrary
 * @ai.tags roles, planner, strategy
 * @ai.hint keep
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { askRole } from '../agent/ask.js';
import { effortFor } from '../agent/effort.js';
import { PLANNER_SCHEMA } from '../agent/schemas.js';
import { canonicalPurpose, PURPOSE_NAMES } from '../model/purpose.js';
import { isBatchStop } from '../openai/batch.js';
import { sniffImage } from '../openai/images.js';
import { withDesignDirection } from '../core/design.js';

/**
 * The instructions of the planner.
 *
 * The planner decides before anything is paid for: the purpose, the frame, the background and
 * the local work on the source. The rules it must not break are the rules of the image processor:
 * the source is never stretched, and a bigger canvas is made by extending it to the right and
 * to the bottom.
 */
export const PLANNER_INSTRUCTIONS = `You are the planner of a picture run. You decide how the picture is made before anything is generated, and you answer with the strategy alone.

Decide:
- purpose — what the picture is for: decompose (a layout, a template, a mockup), generate (a picture from a description), edit (a picture that is changed), remove_background (a subject cut out of its background), upscale (a picture that is enlarged), unrotate (a picture that is straightened).
- size — the frame of the picture as WIDTHxHEIGHT, or null to let the model choose. Ask for a frame the model really serves.
- resolution — the tier (512, 1K, 2K, 4K) or null.
- format — png, jpeg or webp.
- background — auto, opaque, or transparent when the picture has to carry a real alpha channel.
- alphaMode — how the alpha channel is built: auto, mask (the model draws the matte), contour (the local contour), flat (the fill from the corners), key (the color of the border), off (no alpha at all).
- crop — what to do with the source before the model sees it: a box (x, y, width, height), a trim (cut the uniform or transparent padding off), or null when the source is ready.
- pad — the canvas to extend the source to (width, height, color), or null. Never scale the source to fit a canvas: extend it to the right and to the bottom, and keep the content at its own scale at the canvas origin (0,0).
- vectorize — whether the result has to become an SVG document. Only for a flat mark, a logo or an icon; never for a photograph.

    'Inspect every attached image before deciding the strategy. Source images are the actual inputs to process; visual reference images guide the requested appearance but do not replace the source. When a design brief or reference images are provided, treat them as visual guidance. Follow DESIGN.md for the style and use the attached image(s) directly; do not require measurements or call a measurer.
- For a crop that holds overlapping objects or lettering (a piece over text, a corner of the board), the cut-out is an edit with a prompt that names exactly what has to be removed and where it is and background transparent; do not choose the local contour/flat/key alpha modes for a photograph.
When a source or visual reference image is attached, set reuse to null: the run has to process the attached image (crop, trim, remove the background, vectorize as the task asks), never replace it with an asset from the shared library. A library asset may answer only a pure generation task with no attached source or reference image.

Answer with the strategy alone. Do not generate anything.`;

/**
 * The strategy of a run when nothing is known about it.
 * @param {object} [config]
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function defaultStrategy(config = null) {
    return {
        purpose: 'generate',
        size: null,
        resolution: config?.image?.resolution ?? null,
        format: config?.image?.format ?? 'png',
        background: config?.image?.background ?? 'auto',
        alphaMode: config?.image?.alphaMode ?? 'auto',
        crop: null,
        pad: null,
        vectorize: false,
        reuse: null,
        rationale: 'The default strategy: a plain generation with the settings of the configuration.',
    };
}

/**
 * Make the strategy of the model fit the pipeline.
 *
 * A model may answer with a purpose it invented, a frame it made up, or a field it left out.
 * The strategy is repaired here: the purpose has to be one the CLI knows, the format has to be
 * one the file may have, and the sizes have to be numbers.
 * @param {object} raw The answer of the model.
 * @param {object} [config]
 * @returns {object} the strategy
 * @exports
 * @ai.hint pure
 */
export function normalizeStrategy(raw, config = null) {
    const base = defaultStrategy(config);
    if (!raw || typeof raw !== 'object') return base;
    const purpose = canonicalPurpose(raw.purpose);
    const format = String(raw.format ?? '').trim().toLowerCase();
    const background = String(raw.background ?? '').trim().toLowerCase();
    const alphaMode = String(raw.alphaMode ?? '').trim().toLowerCase();
    const size = typeof raw.size === 'string' && /^\d+\s*x\s*\d+$/i.test(raw.size.trim())
        ? raw.size.trim().replace(/\s+/g, '').toLowerCase()
        : null;
    /**
     * A number of the answer, or null.
     * @param {unknown} value
     * @returns {number|null}
     * @ai.hint pure
     */
    const floor = (value) => (Number.isFinite(value) ? Math.floor(value) : null);
    const ceil = (value) => (Number.isFinite(value) ? Math.ceil(value) : null);
    return {
        purpose: PURPOSE_NAMES.includes(purpose) ? purpose : base.purpose,
        size: size ?? base.size,
        resolution: typeof raw.resolution === 'string' && raw.resolution.trim()
            ? raw.resolution.trim().toUpperCase()
            : base.resolution,
        format: ['png', 'jpeg', 'webp'].includes(format) ? format : base.format,
        background: ['auto', 'opaque', 'transparent'].includes(background) ? background : base.background,
        alphaMode: ['auto', 'mask', 'contour', 'flat', 'key', 'off'].includes(alphaMode)
            ? alphaMode
            : base.alphaMode,
        crop: raw.crop && typeof raw.crop === 'object'
            ? {
                x: floor(raw.crop.x),
                y: floor(raw.crop.y),
                width: ceil(raw.crop.width),
                height: ceil(raw.crop.height),
                trim: raw.crop.trim === true,
            }
            : null,
        pad: raw.pad && typeof raw.pad === 'object'
            ? {
                width: ceil(raw.pad.width),
                height: ceil(raw.pad.height),
                color: typeof raw.pad.color === 'string' && raw.pad.color.trim()
                    ? raw.pad.color.trim()
                    : null,
            }
            : null,
        vectorize: raw.vectorize === true,
        reuse: raw.reuse && typeof raw.reuse === 'object'
            && typeof raw.reuse.name === 'string' && raw.reuse.name.trim()
            ? {
                name: raw.reuse.name.trim(),
                path: typeof raw.reuse.path === 'string' ? raw.reuse.path.trim() : '',
            }
            : null,
        rationale: typeof raw.rationale === 'string' && raw.rationale.trim()
            ? raw.rationale.trim()
            : base.rationale,
    };
}

/**
 * The words of a task that may lead to an asset of the library.
 *
 * The words are the plain ones: the task of a run is a sentence, and the search wants the
 * nouns of it. The words of the length of three and more are kept — a word of two letters
 * finds nothing, and every search of the library costs a query.
 * @param {string} task
 * @returns {string[]} the words of the search
 */
export function libraryWords(task) {
    const words = String(task ?? '').toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [];
    const stop = new Set([
        'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'make', 'draw',
        'picture', 'image', 'asset', 'background', 'style', 'design', 'page', 'site',
        'картинка', 'картинку', 'картинки', 'изображение', 'изображения', 'для', 'что',
        'это', 'или', 'нужна', 'нужно', 'надо', 'сделай', 'сделать', 'рисуй', 'нарисуй',
    ]);
    const out = [];
    for (const word of words) {
        if (stop.has(word)) continue;
        if (!out.includes(word)) out.push(word);
    }
    return out.slice(0, 6);
}

/**
 * The asset of the library that answers the task.
 *
 * The library is asked by the words of the task, and the first answer that is a picture is
 * taken: the library is the house of the assets, and the assets there are the ones that
 * were made on purpose.
 *
 * **A task with an attached source or reference image never takes a library asset.** The
 * attached picture is the input of the run: the words of the task ("chess board",
 * "landing", "logo") are just as likely to match an old picture of another project as the
 * one the run has to cut from the reference. A library asset answers only a pure generation
 * task with no attached image.
 *
 * @param {{ config?: object|null, task?: string, cwd?: string, sources?: string[],
 *   references?: string[] }} request
 * @returns {Promise<{ name: string, path: string }|null>} the asset, or null
 */
export async function findInLibrary({
    config = null, task = '', cwd = process.cwd(), sources = [], references = [],
} = {}) {
    if (config?.assets?.enabled === false) return null;
    if (sources.length || references.length) return null;
    const words = libraryWords(task);
    if (!words.length) return null;
    const { assetTools } = await import('@u2ai/shared/assets-tools');
    const library = assetTools({ cwd, config });
    for (const word of words) {
        try {
            const answer = await library.asset_search({ query: word, kind: 'image', limit: 3 });
            const hit = (answer?.assets ?? [])[0];
            if (hit?.path) return { name: hit.name, path: hit.path };
        } catch {
            // The library is not there: the run draws the picture as it would have anyway.
            return null;
        }
    }
    return null;
}

/**
 * Ask the planner for the strategy of a run.
 *
 * When the model is not there, or answers with something the pipeline cannot use, the default
 * strategy is used: a run without a plan is better than no run at all.
 * @param {{ client: object|null, config?: object|null, task: string, references?: string[], sources?: string[],
 *   model?: string|null, signal?: AbortSignal|null, cwd?: string, design?: string }} options
 * @returns {Promise<{ strategy: object, source: 'model'|'default', errors: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function planStrategy({
    client = null, config = null, task, references = [], sources = [], model = null, signal = null,
    cwd = process.cwd(), design = '',
}) {
    const fallback = defaultStrategy(config);

    // **The library comes first, and it is free — but only for a pure generation.** The
    // library of the assets of the house is shared by every system, and an asset that is
    // already there is not drawn again. When a source or a reference picture is attached,
    // the run has to work on that picture: an old asset of the library with a matching
    // word must not replace the picture of the task.
    const hasAttachments = sources.length > 0 || references.length > 0;
    const reused = hasAttachments ? null : await findInLibrary({ config, task, cwd, sources, references });
    if (reused) {
        return {
            strategy: { ...fallback, reuse: reused },
            source: 'library',
            errors: [],
        };
    }

    if (!client?.responses) {
        return { strategy: fallback, source: 'default', errors: ['no text model is configured'] };
    }
    const input = [
        {
            type: 'input_text',
            text: [
                withDesignDirection(`The task: ${task}`, design),
                sources.length ? `The source images to process are attached: ${sources.join(', ')}.` : '',
                references.length ? `The visual reference images are attached: ${references.join(', ')}.` : '',
                sources.length || references.length ? '' : 'There are no images attached.',
            ].join('\n'),
        },
    ];
    for (const file of [...sources, ...references]) {
        const bytes = await readFile(path.resolve(cwd, file)).catch(() => null);
        if (!bytes) continue;
        const kind = sniffImage(bytes);
        input.push({ type: 'input_image', image_url: `data:${kind.mime};base64,${bytes.toString('base64')}` });
    }
    try {
        const answer = await askRole({
            client,
            model: model ?? config?.roles?.planner?.model ?? config?.model ?? null,
            instructions: PLANNER_INSTRUCTIONS,
            input,
            schema: PLANNER_SCHEMA,
            name: 'strategy',
            signal,
            effort: effortFor({ config, role: 'planner' }),
            // The contract of the role: the sub-agent of the house speaks it.
            role: 'planner',
        });
        if (!answer.data) {
            return { strategy: fallback, source: 'default', errors: answer.errors };
        }
        const strategy = normalizeStrategy(answer.data, config);
        // An attached source or reference is the input: the plan may not stand in for it
        // with an asset of the library.
        if (hasAttachments) strategy.reuse = null;
        return {
            strategy,
            source: 'model',
            errors: answer.valid ? [] : answer.errors,
        };
    } catch (error) {
        // The batch route stops the run: the answers of the planner are not here yet, and a run
        // without a plan would pay for the same work twice.
        if (isBatchStop(error)) throw error;
        return { strategy: fallback, source: 'default', errors: [error?.message ?? String(error)] };
    }
}
