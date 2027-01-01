/**
 * @file src/roles/vectorizer.js
 * @module roles/vectorizer
 * @purpose The vectorizer: a raster is prepared, traced by the vector model, checked, and written
 *          as an SVG document.
 * @depends image/vectorize, image/raster, image/svg
 * @usedBy roles/processor, agent/pipeline, commands/vectorize
 * @exports VECTORIZER_INSTRUCTIONS, prepareRaster, checkDocument, vectorizeAsset
 * @ai.tags roles, vector, svg
 * @ai.hint keep
 */

import path from 'node:path';
import { readFile, writeFile, mkdir, mkdtemp, rename, rm, stat, unlink } from 'node:fs/promises';
import { assessVectorSource, vectorizePicture } from '../image/vectorize.js';
import { rasterColorCount, rasterInfo } from '../image/raster.js';
import { svgToPng } from '../image/svg.js';
import { vectorModelChain, vectorModelForRequest } from '../model/vector.js';

/**
 * The instructions of the vectorizer.
 */
export const VECTORIZER_INSTRUCTIONS = `You are the vectorizer. You trace a raster into a vector SVG document.

Keep the shapes, the proportions and the palette of the source. A standalone document: a viewBox, no external references, no embedded raster, no font that is not embedded. currentColor where the recoloring matters, role="img" with a title when the picture is meaningful, or aria-hidden when it is purely decorative.

A document that does not open is worse than no document: check the XML before you answer.`;

/**
 * Prepare the raster for the tracing.
 *
 * The transparent padding around a logo is noise for the tracing and noise in the document: it
 * is cut off first. The palette is counted, so a photograph is not traced into a document nobody
 * can edit.
 * @param {{ input: string, cwd?: string, config?: object|null, maxColors?: number|null,
 *   tempDir?: string|null }} options
 * @returns {Promise<{ file: string, colors: number|null, suitable: boolean, reason: string,
 *   trimmed: boolean }>}
 * @exports
 * @ai.hint io
 */
export async function prepareRaster({ input, cwd = process.cwd(), config = null, maxColors = null,
    tempDir = null }) {
    const abs = path.resolve(cwd, input);
    const ceiling = maxColors ?? config?.image?.vectorMaxColors ?? 256;
    const engine = config?.image?.rasterEngine ?? 'auto';
    const assessment = await assessVectorSource({ input: abs, cwd, engine, maxColors: ceiling });
    let trimmed = false;
    let file = abs;
    // The transparent margins are part of the source's layout and must not disappear.
    const colors = assessment.colors ?? await rasterColorCount({ input: file, cwd, engine }).catch(() => null);
    return {
        file,
        colors,
        suitable: assessment.suitable,
        reason: assessment.reason,
        trimmed,
    };
}

/**
 * Check that the document of the model opens.
 *
 * A document that cannot be rendered is not a document: it is a piece of text that looks like
 * one. The rendering is the check — the XML is parsed by the renderer itself.
 * @param {{ bytes: Buffer }} options
 * @returns {Promise<{ ok: boolean, reason: string, width: number|null, height: number|null }>}
 * @exports
 * @ai.hint io
 */
export async function checkDocument({ bytes, allowEmbeddedRaster = false } = {}) {
    const text = Buffer.from(bytes ?? Buffer.alloc(0)).toString('utf8');
    if (!text.trim()) return { ok: false, reason: 'the document is empty', width: null, height: null };
    if (!/<svg[\s>]/i.test(text)) {
        return { ok: false, reason: 'the answer is not an SVG document', width: null, height: null };
    }
    if (/<(?:script|foreignObject)\b/i.test(text) || /\son\w+\s*=/i.test(text)) {
        return { ok: false, reason: 'the SVG contains active content or an embedded image', width: null, height: null };
    }
    if (/<image\b/i.test(text)) {
        if (!allowEmbeddedRaster) {
            return { ok: false, reason: 'the SVG contains active content or an embedded image', width: null, height: null };
        }
        // A layered SVG of Nano Banana 3 may carry raster layers as inline data URIs. Only
        // static raster data is allowed: an external address is not a self-contained document.
        for (const match of text.matchAll(/<image\b[^>]*>/gi)) {
            const href = /(?:xlink:)?href\s*=\s*["']([^"']*)["']/i.exec(match[0])?.[1] ?? '';
            if (!/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(href)) {
                return { ok: false, reason: 'the SVG contains an external or non-raster embedded image', width: null, height: null };
            }
        }
    }
    const rendered = await svgToPng(Buffer.from(bytes)).catch(() => null);
    if (!rendered) {
        return { ok: false, reason: 'the document does not open', width: null, height: null };
    }
    return { ok: true, reason: 'opened', width: rendered.width, height: rendered.height };
}

/** Compare the rendered alpha mask and aspect ratio against the original raster. */
async function checkFidelity(input, bytes, check) {
    const sharp = (await import('sharp')).default;
    const original = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = original.info;
    if (!width || !height || Math.abs((check.width / check.height) / (width / height) - 1) > 0.02) {
        return 'the SVG aspect ratio differs from the source';
    }
    const rendered = await svgToPng(bytes);
    const actual = await sharp(rendered.png).resize(width, height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    let sourceTransparent = 0;
    let mismatch = 0;
    const count = width * height;
    for (let i = 3; i < original.data.length; i += 4) {
        const sourceEmpty = original.data[i] < 16;
        if (sourceEmpty) sourceTransparent++;
        if (sourceEmpty && actual[i] > 240) mismatch++;
    }
    if (sourceTransparent > count * 0.05 && mismatch > Math.max(count * 0.02, sourceTransparent * 0.1)) {
        return 'the SVG fills transparent areas of the source';
    }
    return null;
}

/**
 * Trace a raster into an SVG document and write it.
 *
 * The document is asked of the model of the request; a model that cannot draw a document is
 * redirected to one that does (`redirect.models`, the Sunburst of OpenAI by built-in). A
 * broken answer — not a document, a document that does not open, a document that fills the
 * transparent areas of the source — is not written: the next model of the chain is asked, and
 * the target file is replaced only when a document opens. A run that dies in the middle leaves
 * the old file and not a broken one.
 * @param {{ client: object, config?: object|null, input: string, output: string,
 *   cwd?: string, signal?: AbortSignal|null, model?: string|null, prompt?: string }} options
 * @returns {Promise<{ path: string|null, model: string|null, colors: number|null,
 *   suitable: boolean, ok: boolean, reason: string, notes: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function vectorizeAsset({
    client, config = null, input, output, cwd = process.cwd(), signal = null, model = null, prompt = '',
    maxBytes = config?.limits?.maxImageBytes ?? null,
}) {
    const notes = [];
    const inputAbs = path.resolve(cwd, input);
    const inputInfo = await stat(inputAbs);
    if (maxBytes && inputInfo.size > maxBytes) {
        throw new Error(`The picture is larger than the limit of ${maxBytes} bytes: ${input}`);
    }
    const outputAbs = path.resolve(cwd, output);
    await mkdir(path.dirname(outputAbs), { recursive: true });
    const tempDir = await mkdtemp(path.join(path.dirname(outputAbs), '.ai-vectorize-'));
    try {
        const prepared = await prepareRaster({ input: inputAbs, cwd, config, tempDir });
        if (!prepared.suitable) {
            notes.push(`the source has ${prepared.colors} colors: the tracing may be heavy.`);
        }
        const temporarySvg = path.join(tempDir, path.basename(outputAbs));
        // The candidates of the document: the model of the request (or the redirect of the
        // one that cannot draw), the redirect of the failed one, the model of the house.
        const chain = vectorModelChain(config, model);
        const asked = String(model ?? '').trim();
        const first = vectorModelForRequest(config, model);
        if (asked && first !== asked) {
            notes.push(`${asked} cannot draw a document; the redirect asks ${first} instead.`);
        }
        let answeredBy = null;
        let lastError = null;
        let lastCheck = null;
        for (let index = 0; index < chain.length; index++) {
            const candidate = chain[index];
            await unlink(temporarySvg).catch(() => {});
            let result = null;
            try {
                result = await vectorizePicture({
                    client,
                    config,
                    input: prepared.file,
                    output: temporarySvg,
                    prompt,
                    model: candidate,
                    cwd,
                    signal,
                    maxBytes,
                });
            } catch (error) {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.code === 'ABORT_ERR') throw error;
                lastError = error;
                lastCheck = { ok: false, reason: error?.message ?? String(error), width: null, height: null };
                notes.push(`${candidate}: ${lastCheck.reason}`);
                const next = chain[index + 1] ?? null;
                if (next) notes.push(`the document was not drawn by ${candidate}; the redirect asks ${next} instead.`);
                continue;
            }
            answeredBy = result.model ?? candidate;
            // The model answered: the outcome of the run is the document, not an earlier network error.
            lastError = null;
            const bytes = await readFile(temporarySvg).catch(() => null);
            const answeredModel = result.model ?? candidate ?? '';
            const allowEmbeddedRaster = /(?:^|\/)(?:gemini-)?nano-banana-3(?:-ext)?$/i.test(String(answeredModel).trim());
            let check = bytes
                ? await checkDocument({ bytes, allowEmbeddedRaster })
                : { ok: false, reason: 'the document was not written', width: null, height: null };
            if (check.ok) {
                const reason = await checkFidelity(inputAbs, bytes, check);
                if (reason) check = { ...check, ok: false, reason };
            }
            if (check.ok) {
                await rename(temporarySvg, outputAbs);
                return {
                    path: path.relative(cwd, outputAbs).split(path.sep).join('/'),
                    model: result.model,
                    colors: prepared.colors,
                    suitable: prepared.suitable,
                    ok: true,
                    reason: check.reason,
                    notes,
                };
            }
            lastCheck = check;
            notes.push(`${candidate}: ${check.reason}`);
            // A broken document asks the next model of the chain: the redirect of the one
            // that failed takes the work over.
            const next = chain[index + 1] ?? null;
            if (next) {
                notes.push(`the document of ${candidate} is broken; the redirect asks ${next} instead.`);
            }
        }
        if (lastError) throw lastError;
        const check = lastCheck ?? { ok: false, reason: 'the document was not written', width: null, height: null };
        return {
            path: null,
            model: answeredBy,
            colors: prepared.colors,
            suitable: prepared.suitable,
            ok: false,
            reason: check.reason,
            notes,
        };
    } finally {
        await rm(tempDir, { recursive: true, force: true });
    }
}

/**
 * Write a document of the model to a file.
 * @param {{ bytes: Buffer, file: string, cwd?: string }} options
 * @returns {Promise<string>} the path relative to the working directory
 * @exports
 * @ai.hint io
 */
export async function writeDocument({ bytes, file, cwd = process.cwd() }) {
    const abs = path.resolve(cwd, file);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, bytes);
    return path.relative(cwd, abs).split(path.sep).join('/');
}

/**
 * The frame of a raster, for the report.
 * @param {{ input: string, cwd?: string, config?: object|null }} options
 * @returns {Promise<{ width: number, height: number }|null>}
 * @exports
 * @ai.hint io
 */
export async function rasterFrame({ input, cwd = process.cwd(), config = null }) {
    const info = await rasterInfo(path.resolve(cwd, input), {
        cwd,
        engine: config?.image?.rasterEngine ?? 'auto',
    }).catch(() => null);
    return info?.width ? { width: info.width, height: info.height } : null;
}
