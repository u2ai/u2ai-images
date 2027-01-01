/**
 * @file src/image/filters.js
 * @module image/filters
 * @purpose The local filters of a picture: the blur, the sharpen, the change of the colours
 *          and the grey.
 *
 *   These are the edits of a picture that **no model has to be paid for**. They are filters
 *   of the raster, and the same filter in every engine: the number of the blur is the same
 *   in sharp and in the wasm of ImageMagick, and so are the three numbers of the colours.
 *
 *   The order of the engines is the order of the rest of the layer: sharp first (it is the
 *   fastest and it starts no process), then node-canvas, then the wasm of ImageMagick — the
 *   fallback of the fallback, the one that works where nothing is installed.
 *
 *   Every filter answers with the bytes of the result. The caller writes them; the filter
 *   knows nothing about the disk.
 *
 * @depends node:fs/promises
 * @usedBy image/tools, commands/filters, agent/tools
 * @exports FILTER_NAMES, applyFilter, blurBytes, sharpenBytes, modulateBytes, grayscaleBytes
 * @ai.tags image, filters, raster
 * @ai.hint io
 */

import { readFile } from 'node:fs/promises';

/**
 * The filters of the layer, by the name the caller uses.
 * @type {ReadonlyArray<string>}
 */
export const FILTER_NAMES = Object.freeze(['blur', 'sharpen', 'modulate', 'grayscale']);

/**
 * The blur of the bytes of a picture.
 * @param {Buffer} bytes
 * @param {{ radius?: number, engine?: string }} [options]
 * @returns {Promise<Buffer|null>} the bytes of the blurred picture, or null
 */
export async function blurBytes(bytes, { radius = 2, engine = 'auto' } = {}) {
    const sharp = await import('./sharp.js');
    if (engine !== 'canvas' && engine !== 'wasm' && await sharp.sharpAvailable()) {
        const out = await sharp.sharpFilter(bytes, { blur: Math.max(0, Number(radius) || 0) }).catch(() => null);
        if (out) return out;
    }
    const wasm = await import('./magick-wasm.js');
    if (await wasm.wasmAvailable()) {
        const out = await wasm.wasmBlur(bytes, radius).catch(() => null);
        if (out) return out;
    }
    return null;
}

/**
 * The sharpen of the bytes of a picture.
 * @param {Buffer} bytes
 * @param {{ radius?: number, amount?: number, engine?: string }} [options]
 * @returns {Promise<Buffer|null>} the bytes of the sharpened picture, or null
 */
export async function sharpenBytes(bytes, { radius = 1, amount = 1, engine = 'auto' } = {}) {
    const sharp = await import('./sharp.js');
    if (engine !== 'canvas' && engine !== 'wasm' && await sharp.sharpAvailable()) {
        const out = await sharp.sharpFilter(bytes, {
            sharpen: { radius: Math.max(0, Number(radius) || 0), amount: Math.max(0, Number(amount) || 0) },
        }).catch(() => null);
        if (out) return out;
    }
    const wasm = await import('./magick-wasm.js');
    if (await wasm.wasmAvailable()) {
        const out = await wasm.wasmSharpen(bytes, { radius, amount }).catch(() => null);
        if (out) return out;
    }
    return null;
}

/**
 * The change of the colours of the bytes of a picture.
 * @param {Buffer} bytes
 * @param {{ brightness?: number, saturation?: number, hue?: number, engine?: string }} [options]
 * @returns {Promise<Buffer|null>} the bytes of the changed picture, or null
 */
export async function modulateBytes(bytes, { brightness = 100, saturation = 100, hue = 100, engine = 'auto' } = {}) {
    const sharp = await import('./sharp.js');
    if (engine !== 'canvas' && engine !== 'wasm' && await sharp.sharpAvailable()) {
        const out = await sharp.sharpFilter(bytes, { modulate: { brightness, saturation, hue } }).catch(() => null);
        if (out) return out;
    }
    const wasm = await import('./magick-wasm.js');
    if (await wasm.wasmAvailable()) {
        const out = await wasm.wasmModulate(bytes, { brightness, saturation, hue }).catch(() => null);
        if (out) return out;
    }
    return null;
}

/**
 * The grey of the bytes of a picture.
 * @param {Buffer} bytes
 * @param {{ engine?: string }} [options]
 * @returns {Promise<Buffer|null>} the bytes of the grey picture, or null
 */
export async function grayscaleBytes(bytes, { engine = 'auto' } = {}) {
    const sharp = await import('./sharp.js');
    if (engine !== 'canvas' && engine !== 'wasm' && await sharp.sharpAvailable()) {
        const out = await sharp.sharpFilter(bytes, { grayscale: true }).catch(() => null);
        if (out) return out;
    }
    const wasm = await import('./magick-wasm.js');
    if (await wasm.wasmAvailable()) {
        const out = await wasm.wasmGrayscale(bytes).catch(() => null);
        if (out) return out;
    }
    return null;
}

/**
 * Apply one filter to a file.
 *
 * The filter is named by the caller, and the numbers it takes are the numbers of the
 * filter. A filter that is not known is a refusal, not a picture that comes back unchanged.
 * @param {{ input: string, filter: string, output?: string|null, cwd?: string,
 *   radius?: number|null, amount?: number|null, brightness?: number|null,
 *   saturation?: number|null, hue?: number|null, engine?: string, signal?: AbortSignal|null }} options
 * @returns {Promise<{ bytes: Buffer|null, changed: boolean, reason: string }>}
 * @exports
 * @ai.hint io
 */
export async function applyFilter({
    input, filter, output = null, cwd = process.cwd(), radius = null, amount = null,
    brightness = null, saturation = null, hue = null, engine = 'auto', signal = null,
}) {
    signal?.throwIfAborted();
    const name = String(filter ?? '').trim().toLowerCase();
    if (!FILTER_NAMES.includes(name)) {
        throw new Error(`The filter must be one of: ${FILTER_NAMES.join(', ')}. Got "${filter}".`);
    }
    const abs = String(input ?? '').trim();
    if (!abs) throw new Error('The picture of the filter is needed.');
    const bytes = await readFile(abs).catch(() => null);
    if (!bytes) throw new Error(`The picture is not readable: ${input}`);

    const { isJxlBytes, jxlToPng } = await import('@u2ai/shared/media-jxl');
    let work = bytes;
    const isJxl = isJxlBytes(bytes);
    if (isJxl) {
        const { decodeRgba, encodeRgba } = await import('./raster.js');
        work = await encodeRgba(await decodeRgba(bytes, engine), { format: 'png' }, engine);
    }
    let out = null;
    if (name === 'blur') out = await blurBytes(work, { radius: radius ?? 2, engine });
    else if (name === 'sharpen') out = await sharpenBytes(work, { radius: radius ?? 1, amount: amount ?? 1, engine });
    else if (name === 'modulate') {
        out = await modulateBytes(work, {
            brightness: brightness ?? 100,
            saturation: saturation ?? 100,
            hue: hue ?? 100,
            engine,
        });
    } else out = await grayscaleBytes(work, { engine });

    if (!out) {
        return { bytes: null, changed: false, reason: 'no local engine of the filters is available' };
    }
    if (isJxl) {
        const { decodeRgba, encodeRgba } = await import('./raster.js');
        out = await encodeRgba(await decodeRgba(out, engine), { format: 'jxl', lossless: true }, engine);
    }
    return { bytes: out, changed: true, reason: 'the picture was filtered' };
}
