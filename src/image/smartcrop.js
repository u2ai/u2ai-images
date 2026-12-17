/**
 * @file src/image/smartcrop.js
 * @module image/smartcrop
 * @purpose The content-aware crop of the images package: the canonical analysis of
 *          `@u2ai/shared/utils-smartcrop` over a picture file of the project.
 *
 *   The analysis lives once in the shared package (`src/utils/smartcrop.js`) — a port of
 *   smartcrop.js with alpha-aware attention, focus regions and Node.js use without a canvas.
 *   This module is the thin adapter of the images package: it reads the file, decodes the
 *   frame with the raster layer of the package, answers the box and cuts it.
 *
 * @depends @u2ai/shared/utils-smartcrop, image/raster, image/tools
 * @usedBy image/tools, commands/crop, commands/fit, agent/tools
 * @exports smartCropBox, smartCropFrame, smartcrop, smartCropPicture, smartCropRegion
 * @ai.tags image, crop, smartcrop
 * @ai.hint io
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
    smartCropBox,
    smartCropFrame,
    smartCropAnalysis,
    smartcrop,
    parseSmartcropAspect,
    parseSmartcropFocus,
    DEFAULT_SMARTCROP_OPTIONS,
} from '@u2ai/shared/utils-smartcrop';
import { decodeRgba } from './raster.js';

export {
    smartCropBox,
    smartCropFrame,
    smartCropAnalysis,
    smartcrop,
    parseSmartcropAspect,
    parseSmartcropFocus,
    DEFAULT_SMARTCROP_OPTIONS,
};

/**
 * The smart box of a picture file: the area the content draws attention to, with the target
 * aspect ratio (a number, `"16:9"`, or `{ width, height }`) and an optional focus box.
 *
 * A focus box that names the main element (`--focus "x,y,w,h"` or a subject box from the
 * segmenter) keeps the crop centred on that element instead of the busiest region of the
 * whole picture — the important details of the main thing never end up cut.
 * @param {{ input: string, aspect?: number|string|object|null, focus?: unknown,
 *   step?: number, minScale?: number, maxScale?: number, engine?: string, cwd?: string }} options
 * @returns {Promise<{ x: number, y: number, width: number, height: number, score: object,
 *   source: { width: number, height: number } }>}
 * @exports
 * @ai.hint io
 */
export async function smartCropRegion({
    input, aspect = null, focus = null, step = null, minScale = null, maxScale = null,
    engine = 'auto', cwd = process.cwd(),
}) {
    const abs = path.isAbsolute(String(input ?? '')) ? String(input) : path.resolve(cwd, String(input ?? ''));
    const bytes = await readFile(abs);
    const frame = await decodeRgba(bytes, engine);
    const options = {
        ...(aspect != null && aspect !== '' ? { aspect: parseSmartcropAspect(aspect) || aspect } : {}),
        ...(focus != null && focus !== '' ? { focus } : {}),
        ...(Number.isFinite(Number(step)) && Number(step) > 0 ? { step: Math.round(Number(step)) } : {}),
        ...(Number.isFinite(Number(minScale)) && Number(minScale) > 0 ? { minScale: Number(minScale) } : {}),
        ...(Number.isFinite(Number(maxScale)) && Number(maxScale) > 0 ? { maxScale: Number(maxScale) } : {}),
    };
    const box = smartCropBox(frame, options);
    return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        score: box.score,
        source: { width: frame.width, height: frame.height },
    };
}

/**
 * Smart crop of a picture into a file: the box is chosen by the content analysis and cut
 * with the same raster layer the plain crop uses.
 * @param {{ input: string, output: string, aspect?: number|string|object|null, focus?: unknown,
 *   step?: number, minScale?: number, maxScale?: number, engine?: string, cwd?: string,
 *   signal?: AbortSignal|null, maxBytes?: number|null }} options
 * @returns {Promise<{ rel: string, bytes: number, width: number, height: number, changed: boolean,
 *   reason: string, source: { width: number, height: number }, box: object }>}
 * @exports
 * @ai.hint io
 */
export async function smartCropPicture({
    input, output, aspect = null, focus = null, step = null, minScale = null, maxScale = null,
    engine = 'auto', cwd = process.cwd(), signal = null, maxBytes = null,
}) {
    const { cropPicture } = await import('./tools.js');
    const region = await smartCropRegion({ input, aspect, focus, step, minScale, maxScale, engine, cwd });
    const result = await cropPicture({
        input,
        output,
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
        trim: false,
        cwd,
        signal,
        engine,
        maxBytes,
    });
    return { ...result, changed: true, reason: 'smart-crop', source: region.source, box: region };
}
