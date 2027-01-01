/**
 * @file src/agent/tools.js
 * @module agent/tools
 * @purpose The tools of the agent: the pictures are made, cut, padded, fitted, cleaned and looked
 *          at through one interface.
 * @depends node:path, node:fs/promises, image/tools, image/alpha, image/vectorize, openai/client,
 *          agent/effort, access/paths, shared/house
 * @usedBy agent/pipeline, roles/processor
 * @exports TOOL_NAMES, createImageTools
 * @ai.tags agent, tools, images
 * @ai.hint io
 * @ai.hint legacy-0.2
 *
 * The names of the monolith are kept: the agent of the monolith calls `generate_image`,
 * `edit_image`, `crop_image`, `split_image` and `compare_images`, and the same names work here.
 * Every tool answers with a plain object: what it did, what it wrote, and what it could not do.
 *
 * The paths of the model are never taken on faith: every one of them is resolved inside the
 * working directory first. A path that leaves the directory, a secret file, a read-only
 * directory — the tool refuses it and says why.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import {
    comparePictures,
    cropPicture,
    fitPicture,
    padPicture,
    pictureInfo,
    resizePicture,
    splitPicture,
    trimPicture,
} from '../image/tools.js';
import { applyGeneratedAlphaMask } from '../image/alpha.js';
import { applyFilter } from '../image/filters.js';
import { enhancePicture } from '../image/enhance.js';
import { vectorizeAsset } from '../roles/vectorizer.js';
import { editSvgDocument, tidySvgAsset } from '../roles/svg-editor.js';
import { drawSvgDocument } from '../roles/svg-drawer.js';
import { vectorModelForRequest } from '../model/vector.js';
import { sniffImage } from '../openai/images.js';
import { jxlDecodePng, jxlToPng } from '@u2ai/shared/media-jxl';
import { effortFor } from './effort.js';
import { resolveInside } from '@u2ai/shared/access-paths';
import { writeFileAtomic } from '@u2ai/shared/house';
import { toolSpecs } from './tool-specs.js';
import { createCodeModeRunner } from '@u2ai/shared/agent-code-mode';
import { repairProgram } from '@u2ai/shared/code-repair';
import { accessFacilities, accessFacilityDescriptions } from '@u2ai/shared/facility';
import { createAccess } from '@u2ai/shared/access';
import { assetTools } from '@u2ai/shared/assets-tools';
import { mediaSize } from '@u2ai/shared/media-tools';
import { mediaDecode, mediaEncode, mediaFrames, mediaInfo } from '@u2ai/shared/media-code';
import { detectMediaMime, readAnimationInfo } from '@u2ai/shared/media-image-size';

export { TOOL_NAMES, toolSpecs, enabledToolNames } from './tool-specs.js';

/**
 * The tools of the agent.
 * @param {{ client: object, config?: object|null, cwd?: string, signal?: AbortSignal|null }} options
 * @returns {object} the tools, by name
 * @exports
 * @ai.hint io
 */
export function createImageTools({ client, config = null, cwd = process.cwd(), signal = null }) {
    const engine = config?.image?.rasterEngine ?? 'auto';
    const maxBytes = config?.limits?.maxImageBytes ?? null;

    // The tools of the library: they are the tools of every system of the house, and they
    // answer from the one library that everybody shares.
    const library = assetTools({ cwd, config, env: process.env });

    /**
     * The path of a file of the model: inside the working directory, and nowhere else.
     *
     * The rules are the rules of the access layer: the path may not leave the working
     * directory, a secret is never touched, and a write may not go into a read-only
     * directory.
     * @param {string} file
     * @param {{ forWrite?: boolean }} [options]
     * @returns {Promise<string>} the absolute path
     * @ai.hint io
     */
    const abs = async (file, { forWrite = false } = {}) => {
        const { abs: inside } = await resolveInside(cwd, String(file ?? ''), { forWrite });
        return inside;
    };

    /**
     * The path of the result, relative to the working directory.
     * @param {string} file
     * @returns {string}
     * @ai.hint pure
     */
    const rel = (file) => path.relative(
        cwd,
        path.isAbsolute(String(file ?? '')) ? String(file) : path.resolve(cwd, String(file ?? '')),
    ).split(path.sep).join('/');

    /**
     * The directory the pictures of the run land in.
     * @returns {string} the absolute path
     * @ai.hint pure
     */
    const assetsOf = () => path.resolve(cwd, config?.image?.outputDir ?? '.ai/assets');

    /**
     * The tools of the images, by name.
     *
     * The tools are a map and not a bare object: the catalogue needs their names and their
     * schemas, and the program of Code Mode needs to call them by name.
     *
     * @type {Record<string, (args: object) => Promise<object>>}
     */
    const tools = {
        /**
         * Find an asset in the library of the house.
         * @param {{ query: string, kind?: string|null, limit?: number }} args
         * @returns {Promise<object>}
         */
        async asset_search(args = {}) {
            return await library.asset_search(args ?? {});
        },

        /**
         * Put a file into the library of the house.
         * @param {{ file: string, name?: string|null, kind?: string|null, tags?: string[]|string,
         *   collection?: string|null, description?: string }} args
         * @returns {Promise<object>}
         */
        async asset_add(args = {}) {
            return await library.asset_add(args ?? {});
        },

        /**
         * Take an asset out of the library of the house.
         * @param {{ name: string, mode?: string }} args
         * @returns {Promise<object>}
         */
        async asset_use(args = {}) {
            return await library.asset_use(args ?? {});
        },

        /**
         * Make a picture from a prompt.
         * @param {{ prompt: string, output?: string, model?: string|null, size?: string|null,
         *   format?: string|null, background?: string|null, count?: number|null }} args
         * @returns {Promise<object>}
         */
        async generate_image(args = {}) {
            const answer = await client.images.generate({
                model: args.model ?? config?.imageModel ?? null,
                prompt: args.prompt ?? '',
                size: args.size ?? config?.image?.size ?? null,
                format: args.format ?? config?.image?.format ?? 'png',
                background: args.background ?? config?.image?.background ?? 'auto',
                n: args.count ?? 1,
                signal,
            });
            const files = [];
            for (const payload of answer.payloads ?? []) {
                const bytes = Buffer.from(payload, 'base64');
                const kind = sniffImage(bytes);
                const asked = args.output
                    ? args.output
                    : path.join(assetsOf(), `ai-image-${files.length + 1}.${kind.ext}`);
                // The write of the model is locked: it lands inside the working directory.
                const target = await abs(asked, { forWrite: true });
                const { mkdir } = await import('node:fs/promises');
                await mkdir(path.dirname(target), { recursive: true });
                await writeFileAtomic(target, bytes);
                files.push(rel(target));
            }
            return { files, model: answer.model ?? null, route: answer.route ?? null };
        },

        /**
         * Change a picture with a prompt.
         * @param {{ input: string, prompt: string, output?: string, model?: string|null,
         *   size?: string|null, format?: string|null, background?: string|null }} args
         * @returns {Promise<object>}
         */
        async edit_image(args = {}) {
            const source = await abs(args.input);
            let bytes = await readFile(source);
            let kind = sniffImage(bytes);
            let filename = path.basename(source);
            if (kind.ext === 'jxl') {
                bytes = await jxlToPng(bytes);
                kind = { ext: 'png', mime: 'image/png' };
                filename = `${filename.slice(0, filename.length - path.extname(filename).length)}.png`;
            }
            const background = args.background ?? null;
            const answer = await client.images.edit({
                model: args.model ?? config?.imageModel ?? null,
                purpose: 'edit',
                prompt: args.prompt ?? '',
                files: [{ filename, mime: kind.mime, bytes }],
                size: args.size ?? null,
                format: args.format ?? config?.image?.format ?? 'png',
                background,
                signal,
            });
            const files = [];
            for (const payload of answer.payloads ?? []) {
                const out = Buffer.from(payload, 'base64');
                const outKind = sniffImage(out);
                const asked = args.output
                    ? args.output
                    : path.join(assetsOf(), `ai-image-edit.${outKind.ext}`);
                const target = await abs(asked, { forWrite: true });
                const { mkdir } = await import('node:fs/promises');
                await mkdir(path.dirname(target), { recursive: true });
                await writeFileAtomic(target, out);
                // The CLI builds the alpha after a transparent edit when the model answered
                // with an opaque picture: the same guarantee is kept by the tool.
                if (String(background ?? '').toLowerCase() === 'transparent') {
                    await applyGeneratedAlphaMask({
                        client,
                        config,
                        file: target,
                        signal,
                        model: answer.model ?? args.model ?? null,
                        prompt: args.prompt ?? null,
                    });
                }
                files.push(rel(target));
            }
            return { files, model: answer.model ?? null, route: answer.route ?? null };
        },

        /**
         * Enlarge a picture with the model of the house.
         * @param {{ input: string, output?: string, scale?: number, model?: string|null }} args
         * @returns {Promise<object>}
         */
        async enhance_image(args = {}) {
            const source = await abs(args.input);
            const asked = args.output
                ? args.output
                : path.join(assetsOf(), `ai-image-enhanced.png`);
            const target = await abs(asked, { forWrite: true });
            const result = await enhancePicture({
                client,
                config,
                input: source,
                output: target,
                scale: args.scale ?? 2,
                model: args.model ?? null,
                format: 'png',
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return {
                file: rel(target),
                width: result.width,
                height: result.height,
                model: result.model,
                input: `${result.geometry.input.width}x${result.geometry.input.height}`,
            };
        },

        /**
         * Cut a box out of a picture, or cut its padding off.
         * @param {{ input: string, output?: string, x?: number, y?: number, width?: number,
         *   height?: number, trim?: boolean }} args
         * @returns {Promise<object>}
         */
        async crop_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await cropPicture({
                input,
                output,
                x: args.x ?? 0,
                y: args.y ?? 0,
                width: args.width ?? null,
                height: args.height ?? null,
                trim: args.trim === true,
                smart: args.smart === true,
                aspect: args.aspect ?? null,
                focus: args.focus ?? null,
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return {
                file: rel(output),
                width: result.width,
                height: result.height,
                changed: result.changed,
                ...(result.box ? { box: result.box } : {}),
            };
        },

        /**
         * Extend the canvas of a picture, without touching the picture.
         * @param {{ input: string, output?: string, width?: number, height?: number, color?: string }} args
         * @returns {Promise<object>}
         */
        async pad_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await padPicture({
                input,
                output,
                width: args.width ?? null,
                height: args.height ?? null,
                color: args.color ?? 'transparent',
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return { file: rel(output), width: result.width, height: result.height };
        },

        /**
         * Put a picture into a frame.
         * @param {{ input: string, output?: string, width: number, height: number, fit?: string }} args
         * @returns {Promise<object>}
         */
        async fit_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await fitPicture({
                input,
                output,
                width: args.width,
                height: args.height,
                fit: args.fit ?? 'cover',
                focus: args.focus ?? null,
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return { file: rel(output), width: result.width, height: result.height, fit: result.fit };
        },

        /**
         * Build a real alpha channel for a picture.
         * @param {{ input: string, output?: string, mode?: string, subject?: string|null,
         *   prompt?: string|null, model?: string|null, attempts?: number|null }} args
         * @returns {Promise<object>}
         */
        async alpha_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            if (output !== input) {
                const { copyFile, mkdir } = await import('node:fs/promises');
                await mkdir(path.dirname(output), { recursive: true });
                await copyFile(input, output);
            }
            const attempts = Number.isSafeInteger(Number(args.attempts)) && Number(args.attempts) > 0
                ? Number(args.attempts)
                : 1;
            const result = await applyGeneratedAlphaMask({
                client,
                config,
                file: output,
                signal,
                model: args.model ?? null,
                alphaMode: args.mode ?? config?.image?.alphaMode ?? 'auto',
                subject: args.subject ?? null,
                prompt: args.prompt ?? null,
                attempts,
            });
            return {
                file: rel(output),
                changed: result.changed,
                reason: result.reason,
                ...(result.model ? { model: result.model } : {}),
            };
        },

        /**
         * Trace a raster into an SVG document.
         * @param {{ input: string, output?: string, prompt?: string, model?: string|null }} args
         * @returns {Promise<object>}
         */
        async vectorize_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output
                ? await abs(args.output, { forWrite: true })
                : await abs(`${args.input}.svg`, { forWrite: true });
            const result = await vectorizeAsset({
                client,
                config,
                input,
                output,
                prompt: args.prompt ?? '',
                model: vectorModelForRequest(config, args.model),
                cwd,
                signal,
                maxBytes,
            });
            if (!result.ok) throw new Error(`The SVG was not saved: ${result.reason}`);
            return { file: result.path, model: result.model, colors: result.colors, suitable: result.suitable, notes: result.notes };
        },

        /**
         * Edit a vector document with a text model.
         *
         * The model reads the document as code and names the edits; the code applies them.
         * The drawing itself is not redrawn: the shapes stay the shapes.
         * @param {{ input: string, output?: string, task?: string, model?: string|null }} args
         * @returns {Promise<object>}
         */
        async edit_svg(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await editSvgDocument({
                client,
                config,
                input,
                output,
                cwd,
                task: args.task ?? '',
                model: args.model ?? config?.roles?.svgEditor?.model ?? null,
                signal,
            });
            return {
                file: result.ok ? rel(result.path) : null,
                ok: result.ok,
                reason: result.reason,
                applied: result.applied,
                failed: result.failed.length,
                problems: result.problems,
                model: result.model,
            };
        },

        /**
         * Check and tidy a vector document, without a model.
         * @param {{ input: string, output?: string }} args
         * @returns {Promise<object>}
         */
        async polish_svg(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await tidySvgAsset({ input, output, cwd });
            return {
                file: result.ok ? rel(result.path) : null,
                ok: result.ok,
                reason: result.reason,
                changed: result.changed,
                problems: result.problems,
            };
        },

        /**
         * Draw a vector document with a text model.
         *
         * The model writes the document as code, so the result opens in a browser as it is.
         * @param {{ prompt: string, output?: string, width?: number|null, height?: number|null,
         *   model?: string|null }} args
         * @returns {Promise<object>}
         */
        async draw_svg(args = {}) {
            const output = args.output
                ? await abs(args.output, { forWrite: true })
                : await abs(path.join(assetsOf(), 'vector.svg'), { forWrite: true });
            const result = await drawSvgDocument({
                client,
                config,
                prompt: args.prompt ?? '',
                output,
                cwd,
                width: args.width ?? null,
                height: args.height ?? null,
                model: args.model ?? config?.roles?.svgDrawer?.model ?? null,
                signal,
            });
            return {
                file: result.ok ? rel(result.path) : null,
                ok: result.ok,
                reason: result.reason,
                model: result.model,
                problems: result.problems,
            };
        },

        /**
         * Apply a local filter to a picture: the edits that no model is paid for.
         * @param {{ input: string, output?: string, filter: string, radius?: number|null,
         *   amount?: number|null, brightness?: number|null, saturation?: number|null,
         *   hue?: number|null }} args
         * @returns {Promise<object>}
         */
        async filter_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await applyFilter({
                input,
                filter: args.filter,
                cwd,
                radius: args.radius ?? null,
                amount: args.amount ?? null,
                brightness: args.brightness ?? null,
                saturation: args.saturation ?? null,
                hue: args.hue ?? null,
                engine,
            });
            if (!result.changed) {
                return { file: rel(output), changed: false, reason: result.reason };
            }
            await writeFileAtomic(output, result.bytes);
            return { file: rel(output), changed: true, filter: args.filter };
        },

        /**
         * Compare pictures: a sheet and a map of the difference.
         * @param {{ files: string[], output?: string, layout?: string, mode?: string, labels?: boolean }} args
         * @returns {Promise<object>}
         */
        async compare_images(args = {}) {
            const output = args.output
                ? await abs(args.output, { forWrite: true })
                : await abs(path.join(assetsOf(), 'comparison.png'), { forWrite: true });
            const result = await comparePictures({
                files: await Promise.all((args.files ?? []).map((file) => abs(file))),
                output,
                cwd,
                layout: args.layout ?? 'row',
                frame: args.frame ?? '',
                gap: args.gap ?? 8,
                background: args.background ?? 'transparent',
                maxSide: args.maxSide ?? 768,
                labels: args.labels === true,
                mode: args.mode ?? 'sheet',
                engine,
                maxBytes,
                signal,
            });
            return {
                file: result.rel ? rel(result.rel) : null,
                diff: result.diff ? rel(result.diff.rel) : null,
                items: result.items,
                similarity: result.diff?.similarity ?? null,
            };
        },

        /**
         * Look at a picture and describe it.
         * @param {{ input: string, prompt?: string }} args
         * @returns {Promise<object>}
         */
        async view_image(args = {}) {
            const source = await abs(args.input);
            const bytes = await readFile(source);
            const kind = sniffImage(bytes);
            const image = kind.ext === 'jxl'
                ? { mime: 'image/png', dataUrl: (await jxlDecodePng(bytes)).dataUrl }
                : { mime: kind.mime, dataUrl: `data:${kind.mime};base64,${bytes.toString('base64')}` };
            const answer = await client.responses.create({
                model: config?.model ?? null,
                input: [
                    {
                        type: 'input_text',
                        text: args.prompt
                            ?? 'Describe this picture: what is in it, how it is composed, and what is wrong with it, if anything.',
                    },
                    { type: 'input_image', image_url: image.dataUrl },
                ],
                signal,
                // The effort of the run: the tool has no role of its own.
                effort: effortFor({ config }),
                // The description is a text request of the run: it may go out as a part of a batch.
                batchable: true,
                // The contract of the role: the sub-agent of the house speaks it.
                contract: { role: 'viewer', schema: null, schemaName: 'description' },
            });
            return { file: rel(source), description: client.responses.text(answer) };
        },

        /**
         * Tell what a picture is.
         *
         * Анимация отвечает ещё и своими кадрами: их число, задержки и повторы.
         *
         * @param {{ input: string }} args
         * @returns {Promise<object>}
         */
        async info_image(args = {}) {
            const source = await abs(args.input);
            const info = await pictureInfo({ input: source, cwd, engine });
            const bytes = await readFile(source).catch(() => null);
            const mime = bytes ? detectMediaMime(source, bytes) : null;
            const animation = mime ? readAnimationInfo(bytes, mime) : null;
            return {
                file: rel(source),
                ...info,
                frames: animation?.frames ?? 0,
                delays: animation?.delays ?? [],
                loop: animation?.loop ?? null,
                duration: animation?.duration ?? 0,
            };
        },

        /**
         * Read the size of a picture, from its own bytes.
         *
         * Размер читается из заголовка файла: без процесса, без ImageMagick и без платы
         * за глаза модели. Несколько картинок — один вызов.
         *
         * @param {{ paths: string[] }} args
         * @returns {Promise<object>}
         */
        async image_size(args = {}) {
            const list = Array.isArray(args.paths)
                ? args.paths
                : String(args.paths ?? '').split(',').map((item) => item.trim());
            const wanted = list.map((item) => String(item ?? '').trim()).filter(Boolean);
            if (!wanted.length) {
                throw new Error('The size of a picture needs the paths of the pictures: paths.');
            }
            const answer = await mediaSize({ root: cwd, paths: wanted });
            if (!answer.ok && !answer.text) {
                throw new Error(answer.error ?? 'The size of the pictures is not read.');
            }
            return { sizes: answer.sizes, text: answer.text };
        },

        /**
         * Change the size of a picture.
         * @param {{ input: string, output?: string, width?: number, height?: number,
         *   maxSide?: number, factor?: number }} args
         * @returns {Promise<object>}
         */
        async resize_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await resizePicture({
                input,
                output,
                width: args.width ?? null,
                height: args.height ?? null,
                maxSide: args.maxSide ?? null,
                factor: args.factor ?? null,
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return { file: rel(output), width: result.width, height: result.height };
        },

        /**
         * Cut the uniform or transparent edges off.
         * @param {{ input: string, output?: string, fuzz?: number, transparentOnly?: boolean }} args
         * @returns {Promise<object>}
         */
        async trim_image(args = {}) {
            const input = await abs(args.input);
            const output = args.output ? await abs(args.output, { forWrite: true }) : input;
            const result = await trimPicture({
                input,
                output,
                fuzz: args.fuzz ?? 6,
                transparentOnly: args.transparentOnly === true,
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return { file: rel(output), changed: result.changed, reason: result.reason };
        },

        /**
         * Cut a picture into a grid of tiles.
         * @param {{ input: string, outputDir?: string, rows?: number, cols?: number }} args
         * @returns {Promise<object>}
         */
        async split_image(args = {}) {
            const outputDir = args.outputDir
                ? await abs(args.outputDir, { forWrite: true })
                : await abs(path.join(assetsOf(), 'tiles'), { forWrite: true });
            const result = await splitPicture({
                input: await abs(args.input),
                outputDir,
                rows: args.rows ?? 1,
                cols: args.cols ?? 1,
                cwd,
                engine,
                maxBytes,
                signal,
            });
            return { source: result.source, tiles: result.tiles.map((tile) => rel(tile.rel)) };
        },

        /**
         * Run a program of the model in the sandbox.
         *
         * The program calls the tools of this map — the image API among them — and every
         * call travels back here, to be run by the very same code with the very same rights.
         *
         * @param {{ code: string, purpose?: string, timeoutMs?: number }} args
         * @returns {Promise<string>}
         */
        async code_mode(args = {}) {
            // The facilities of the host: the API of the pictures, raw, and the **access**
            // of the run — the files and the commands of the project, with the rules of the
            // access. A program that asks the model for a picture takes the bytes itself,
            // and a program that works with the files of the project does not need a tool
            // for each one of them.
            const access = accessFacilities({
                root: cwd,
                config,
                env: process.env,
                timeoutMs: 120_000,
                // **The access of the run comes from the package.** The shared package
                // knows the *calls* of the access, and the package knows how the files of
                // the project are opened — so the access is given here, and the program
                // writes through the same rules as the tools of the package.
                access: createAccess({ root: cwd, config, env: process.env, timeoutMs: 120_000 }),
                write: async (target, content) => {
                    const inside = await abs(target, { forWrite: true });
                    const { mkdir } = await import('node:fs/promises');
                    await mkdir(path.dirname(inside), { recursive: true });
                    await writeFileAtomic(inside, content);
                    return { path: rel(inside), bytes: Buffer.byteLength(content, 'utf8') };
                },
                writeBytes: async (target, bytes) => {
                    const inside = await abs(target, { forWrite: true });
                    const { mkdir } = await import('node:fs/promises');
                    await mkdir(path.dirname(inside), { recursive: true });
                    await writeFileAtomic(inside, Buffer.from(bytes));
                    return { path: rel(inside), bytes: bytes.byteLength };
                },
            });
            const runner = createCodeModeRunner({
                execute: async (name, toolArgs) => {
                    const tool = tools[name];
                    if (typeof tool !== 'function') {
                        throw new Error(`There is no tool named ${name}.`);
                    }
                    return await tool(toolArgs ?? {});
                },
                specs: toolSpecs(config?.tools),
                tools: Object.keys(tools),
                // The API of the pictures, raw: the program may ask the model for a picture
                // without going through the tool, and take the bytes itself.
                facilities: {
                    ...access,
                    // **Медиа дома.** Декодер WebCodecs, сведения о файле и кадры анимации —
                    // то, что есть у программы, но чего нет у инструментов. Фасад
                    // плоских данных: байты входят в base64 и выходят в base64.
                    'media.decode': async (params = {}) => await mediaDecode(params ?? {}),
                    'media.info': async (params = {}) => await mediaInfo(params ?? {}),
                    'media.frames': async (params = {}) => await mediaFrames(params ?? {}),
                    'media.encode': async (params = {}) => await mediaEncode(params ?? {}),
                    'assets.search': async (params = {}) => await library.asset_search(params ?? {}),
                    'assets.add': async (params = {}) => await library.asset_add(params ?? {}),
                    'assets.use': async (params = {}) => await library.asset_use(params ?? {}),
                    'images.generate': async (params = {}) => {
                        const answer = await client.images.generate({
                            model: params.model ?? config?.imageModel ?? null,
                            prompt: params.prompt ?? '',
                            size: params.size ?? config?.image?.size ?? null,
                            format: params.format ?? config?.image?.format ?? 'png',
                            background: params.background ?? config?.image?.background ?? 'auto',
                            n: params.n ?? 1,
                            signal,
                        });
                        return {
                            payloads: answer.payloads ?? [],
                            model: answer.model ?? null,
                            route: answer.route ?? null,
                        };
                    },
                    'images.edit': async (params = {}) => {
                        const source = await abs(params.input);
                        const bytes = await readFile(source);
                        const kind = sniffImage(bytes);
                        const answer = await client.images.edit({
                            model: params.model ?? config?.imageModel ?? null,
                            purpose: 'edit',
                            prompt: params.prompt ?? '',
                            files: [{ filename: path.basename(source), mime: kind.mime, bytes }],
                            size: params.size ?? null,
                            format: params.format ?? config?.image?.format ?? 'png',
                            signal,
                        });
                        return {
                            payloads: answer.payloads ?? [],
                            model: answer.model ?? null,
                            route: answer.route ?? null,
                        };
                    },
                },
                signal,
                facilityDescriptions: {
                    ...accessFacilityDescriptions(),
                    'images.generate': {
                        summary: 'Ask the model for a picture and answer with the pictures, raw.',
                        arguments: {
                            prompt: 'What the picture shows.',
                            size: 'The size of the picture, for one "1024x1024".',
                            format: 'The format of the picture: png, jpeg or webp.',
                            background: 'The background of the picture: auto, opaque or transparent.',
                            n: 'How many pictures to make.',
                        },
                    },
                    'images.edit': {
                        summary: 'Change a picture with a prompt and answer with the pictures, raw.',
                        arguments: {
                            input: 'The path of the picture to change.',
                            prompt: 'What the picture must become.',
                            size: 'The size of the picture.',
                            format: 'The format of the picture: png, jpeg or webp.',
                        },
                    },
                    'assets.search': {
                        summary: 'Find an asset in the library of the house.',
                        arguments: {
                            query: 'The words of the search.',
                            kind: 'The kind of the asset. Empty = every kind.',
                            limit: 'How many assets to name.',
                        },
                    },
                    'assets.add': {
                        summary: 'Put a file into the library of the house.',
                        arguments: {
                            file: 'The path of the file.',
                            name: 'The name of the asset. Empty = the name of the file.',
                            tags: 'The tags of the asset, separated by commas.',
                            description: 'One sentence about the asset.',
                        },
                    },
                    'assets.use': {
                        summary: 'Take an asset out of the library of the house.',
                        arguments: {
                            name: 'The name of the asset.',
                            mode: 'How the bytes are given: path | url | base64 | bytes.',
                        },
                    },
                    'media.decode': {
                        summary: 'Decode a picture into its pixels and answer with raw RGBA in `bytes` '
                            + '(base64), plus `png` and a ready `dataUrl` (data:image/png;base64,...) '
                            + 'that the model sees as a picture. JPEG XL, GIF, WebP, APNG and still '
                            + 'images are supported.',
                        arguments: {
                            image: 'The bytes of the picture, in base64.',
                            format: 'The mime type of the picture. Empty = told by the bytes.',
                        },
                    },
                    'media.info': {
                        summary: 'Tell what a media file is: the format, the frame, and the animation '
                            + 'inside it — the frames, their delays and the number of the repeats.',
                        arguments: {
                            media: 'The bytes of the file, in base64.',
                        },
                    },
                    'media.frames': {
                        summary: 'The frames of an animation (GIF, WebP, APNG, animated JPEG XL): their '
                            + 'number, delays and the asked frames. Every frame answers with its pixels '
                            + 'in `bytes`, a PNG in `png` and a ready `dataUrl` (data:image/png;base64,...) '
                            + 'to return so the model sees the frame. Empty indexes = every frame.',
                        arguments: {
                            media: 'The bytes of the file, in base64.',
                            indexes: 'The numbers of the frames to read. Empty = every frame.',
                        },
                    },
                    'media.encode': {
                        summary: 'Encode RGBA pixels into a picture: PNG in memory or JPEG XL '
                            + '(lossless or lossy), and answer with base64 and a data URL.',
                        arguments: {
                            pixels: 'The RGBA pixels, in base64.',
                            width: 'The width of the picture.',
                            height: 'The height of the picture.',
                            format: 'png (default) or jxl.',
                            quality: 'The quality tier of a lossy JPEG XL: 1..100.',
                            lossless: 'true for exact JPEG XL (the default).',
                        },
                    },
                },
                // **Закон трёх попыток.** Провал программы чинит модель: дом спрашивает
                // её узким запросом и запускает починенную программу снова.
                repair: client?.responses?.create
                    ? async ({ code, language, reason, output, error, attempt }) => await repairProgram({
                        client,
                        model: null,
                        effort: null,
                        code,
                        language,
                        reason,
                        output,
                        error,
                        attempt,
                        signal,
                        // The contract of the role: the sub-agent of the house speaks it.
                        // The repair answers with the program itself, and the house reads
                        // the code as it comes.
                        contract: { role: 'codeRepairer', schema: null, schemaName: 'program' },
                    })
                    : null,
            });
            return await runner(args ?? {});
        },
    };

    // The specs of the tools: the catalogue of the house and the tools of the images.
    const specs = toolSpecs(config?.tools);

    /**
     * Run one tool by name.
     *
     * @param {string} name the name of the tool
     * @param {object} args the arguments of the call
     * @returns {Promise<object>}
     */
    const execute = async (name, args = {}) => {
        const tool = tools[name];
        if (typeof tool !== 'function') {
            throw new Error(`There is no tool named ${name}.`);
        }
        return await tool(args ?? {});
    };

    return {
        // The tools themselves: a call of a tool is a call of the toolset.
        ...tools,
        execute,
        specs,
        /**
         * The names of the tools the toolset may run.
         *
         * The program of Code Mode may call the tools of this toolset and nothing else: the
         * catalogue of the program is the catalogue of the turn.
         *
         * @returns {string[]}
         */
        toolNames: () => Object.keys(tools),
        /**
         * The tool list of one role: the catalogue, cut down to what that role may call.
         * @param {string} roleName
         * @param {string[]|null} names
         * @returns {object[]}
         */
        specsFor(roleName, names = null) {
            if (!names) return specs;
            const wanted = new Set(names);
            return specs.filter((spec) => wanted.has(spec.name));
        },
    };
}
