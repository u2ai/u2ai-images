/**
 * @file src/image/enhance.js
 * @module image/enhance
 * @purpose Enlarge a picture with a model: the frame of the model is worked out first, the
 *          source is prepared for it, the model draws the bigger picture, and the answer is
 *          brought to the frame that was asked for.
 * @depends node:path, node:fs/promises, image/raster, model/profiles, model/purpose
 * @usedBy commands/enhance, agent/tools
 * @exports ENHANCE_SCALES, DEFAULT_ENHANCE_SCALE, DEFAULT_MIN_SIDE, DEFAULT_PAD_MULTIPLE,
 *          DEFAULT_ENHANCE_PROMPT, upscaleGeometry, upscaleGeometryFor, prepareEnhanceInput,
 *          bringAnswerToFrame, enhancePicture
 * @ai.tags image, upscale, enhance, detail
 * @ai.hint io
 *
 * The rule of the house: the content keeps its proportions and its place, and only the frame
 * grows around it. A picture that is enlarged is not stretched — the pixels of the source
 * are never stretched by the request, the model draws the bigger version of the same picture.
 *
 * The order of the calculations is the order of the pipeline, and every step names itself:
 *
 *   1. the minimal pixels — a source below the floor of the model is enlarged locally first,
 *      because a model that gets a tiny picture answers a tiny picture with noise;
 *   2. the padding — the frame of the picture is put on the grid the model draws on;
 *   3. the upscale — the model is asked for the frame of the picture times the factor;
 *   4. the unpadding — the answer is brought back to that frame, so the file that comes out
 *      is the file the caller asked for and not the frame the model happened to draw.
 *
 * The mistake this order avoids: mixing the coordinates of before the scale with the
 * coordinates of after it. The frame grows by the factor, so the frame of the answer is the
 * frame of the picture times the factor — never the frame of the picture alone.
 *
 * **Where the padding of the ladder went.** The classic ladder pads the input of the
 * network with reflection padding and cuts the scaled padding off the result. A picture
 * model is not that network: it is asked for a frame and it fills that frame. An empty
 * margin in the input is therefore an invitation to invent content in it, and a crop of the
 * answer by the share of the margin would cut the picture itself. So the padding is folded
 * into the picture: the picture is scaled onto the grid, the grid frame goes into the
 * model, and the answer is brought to the frame of the picture times the factor.
 *
 * **The invariant of the run.** The frame that goes into the model is already legal for the
 * model: it is on the grid and it clears the floor of the family. That is what keeps the
 * client of the pictures from padding the input on its own — a client that pads pads the
 * frame of the request away and cuts the answer by the share of the padding, and the
 * geometry of the run would be lost in the cut.
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodeRgba, encodeRgba, rasterAlignToFrame, rasterInfo, rasterScale } from './raster.js';
import { imageModelProfile } from '../model/profiles.js';
import { resolvePurposeModel } from '../model/purpose.js';

/** The factors the model is asked for: the house doubles and quadruples. */
export const ENHANCE_SCALES = Object.freeze([2, 3, 4]);

/** The factor of the run when the caller names none. */
export const DEFAULT_ENHANCE_SCALE = 2;

/**
 * The smallest side the model is given.
 *
 * A source below this floor is enlarged locally before the model sees it: the model is
 * trained on pictures that carry detail, and a picture of forty pixels in a row carries none.
 *
 * This is the floor of the **side**. The floor of the area of the model is a different thing
 * — it lives in the profile of the family and it is measured against the whole frame.
 */
export const DEFAULT_MIN_SIDE = 64;

/** The grid the frame of the picture is put on: the sides are a multiple of it. */
export const DEFAULT_PAD_MULTIPLE = 16;

/**
 * The prompt of the enlargement.
 *
 * The model is asked for the same picture, bigger — not for a new one. The words that keep
 * the identity of the picture are the ones that matter here: the content, the composition
 * and the palette stay, the resolution grows.
 */
export const DEFAULT_ENHANCE_PROMPT = 'Enlarge this picture with more detail. '
    + 'Keep the subject, the composition, the proportions and the colours exactly as they are. '
    + 'Add the fine detail, the texture and the sharp edges that the enlargement reveals. '
    + 'Do not add anything that was not in the picture, do not crop it, do not stretch it, '
    + 'and do not change the background.';

/**
 * The whole geometry of one enlargement: every step of the calculation, named.
 *
 * The order of the fields is the order of the pipeline: the source, the pre-resize, the
 * padding, the frame of the model, the frame of the answer and the frame of the result.
 * @typedef {object} EnhanceGeometry
 * @property {number} origWidth the width of the source.
 * @property {number} origHeight the height of the source.
 * @property {number} scale the factor the model is asked for.
 * @property {number} minPixels the floor of the side of the input.
 * @property {number} areaFloor the floor of the area of the input.
 * @property {number} padMultiple the grid of the frame.
 * @property {number} preScale the factor of the local pre-resize; 1 when the source clears the floor.
 * @property {{width: number, height: number}} baseRaw the frame of the source after the pre-resize.
 * @property {{width: number, height: number}} base the frame of the source on the grid.
 * @property {{width: number, height: number}} pad the padding that put the source on the grid.
 * @property {{width: number, height: number}} input the frame that goes into the model.
 * @property {{width: number, height: number}} rawOutput the frame the model is asked for.
 * @property {{width: number, height: number}} output the frame of the result.
 * @property {{width: number, height: number}} strict the frame of a strict `scale` of the source.
 * @property {boolean} prerendered whether the source was enlarged locally before the model.
 * @property {boolean} fits whether the frame of the answer fits the limits of the model.
 * @property {string} reason why the frame does not fit, when it does not.
 * @property {number|null} maxScale the biggest factor that fits the model, when one does.
 */

/**
 * Work out the whole geometry of one enlargement.
 *
 * The steps are the ones of the pipeline: the source is enlarged locally until it clears
 * the floor of the side, the frame of the picture is put on the grid, the model is asked
 * for that frame times the factor, and the answer is brought back to it.
 * @param {{ width: number, height: number }} size the frame of the source
 * @param {{ scale?: number, minPixels?: number, padMultiple?: number }} [options]
 * @returns {EnhanceGeometry}
 * @exports
 * @ai.hint pure
 */
export function upscaleGeometry({ width, height }, {
    scale = DEFAULT_ENHANCE_SCALE, minPixels = DEFAULT_MIN_SIDE, padMultiple = DEFAULT_PAD_MULTIPLE,
} = {}) {
    const origWidth = Math.max(1, Math.round(Number(width) || 1));
    const origHeight = Math.max(1, Math.round(Number(height) || 1));
    const factor = Math.max(1, Math.round(Number(scale) || DEFAULT_ENHANCE_SCALE));
    const floor = Math.max(1, Math.round(Number(minPixels) || DEFAULT_MIN_SIDE));
    const multiple = Math.max(1, Math.round(Number(padMultiple) || DEFAULT_PAD_MULTIPLE));

    // 1. The minimal pixels: the source is enlarged locally so that the smaller side
    // clears the floor. The factor is the one of the smaller side, and both sides grow by
    // it, so the proportions of the picture survive.
    const preScale = Math.max(1, floor / origWidth, floor / origHeight);
    const baseRawWidth = Math.ceil(origWidth * preScale);
    const baseRawHeight = Math.ceil(origHeight * preScale);

    // 2. The padding: the frame of the picture is put on the grid the model draws on. The
    // padding is the difference between the frame on the grid and the frame of the
    // pre-resize — the picture is scaled onto the grid, so no empty margin is left.
    const baseWidth = Math.ceil(baseRawWidth / multiple) * multiple;
    const baseHeight = Math.ceil(baseRawHeight / multiple) * multiple;
    const padWidth = baseWidth - baseRawWidth;
    const padHeight = baseHeight - baseRawHeight;

    // 3. The frame of the model: the frame of the picture times the factor.
    const rawWidth = baseWidth * factor;
    const rawHeight = baseHeight * factor;

    return {
        origWidth,
        origHeight,
        scale: factor,
        minPixels: floor,
        areaFloor: 0,
        padMultiple: multiple,
        preScale,
        baseRaw: { width: baseRawWidth, height: baseRawHeight },
        base: { width: baseWidth, height: baseHeight },
        pad: { width: padWidth, height: padHeight },
        input: { width: baseWidth, height: baseHeight },
        rawOutput: { width: rawWidth, height: rawHeight },
        output: { width: rawWidth, height: rawHeight },
        strict: { width: origWidth * factor, height: origHeight * factor },
        prerendered: preScale > 1 || padWidth > 0 || padHeight > 0,
        fits: true,
        reason: '',
        maxScale: null,
    };
}

/**
 * The geometry of one enlargement for one model.
 *
 * The floor of the model is the floor of the house: a family has a minimum area of a frame
 * it really serves, and a source below it is enlarged locally first — the model has to get
 * a picture that carries detail, and the answer of a model that got a tiny picture is a
 * tiny picture with noise in it. The area floor is also what keeps the request out of the
 * padding path of the client: a source that clears the floor is sent as it is, and the
 * answer comes back whole.
 *
 * The grid of the frame comes from the profile too: a family that pads its inputs to 16
 * pixels gets 16, and the others get the default of the house.
 *
 * The last check is the limits of the model: the answer has to fit its longest side, its
 * pixel ceiling and its shape. A factor that does not fit is reported, together with the
 * biggest factor that does — the operator decides, the run does not guess.
 * @param {{ width: number, height: number }} size the frame of the source
 * @param {{ model?: string|null, scale?: number, minPixels?: number|null, padMultiple?: number|null }} [options]
 * @returns {EnhanceGeometry}
 * @exports
 * @ai.hint pure
 */
export function upscaleGeometryFor(size, { model = null, scale = DEFAULT_ENHANCE_SCALE,
    minPixels = null, padMultiple = null } = {}) {
    const profile = imageModelProfile(model);
    const origWidth = Math.max(1, Math.round(Number(size?.width) || 1));
    const origHeight = Math.max(1, Math.round(Number(size?.height) || 1));
    const factor = Math.max(1, Math.round(Number(scale) || DEFAULT_ENHANCE_SCALE));
    const sideFloor = Math.max(1, Math.round(Number(minPixels) || DEFAULT_MIN_SIDE));
    const multiple = Math.max(1, Math.round(Number(padMultiple)
        || (profile?.div16Padding ? 16 : DEFAULT_PAD_MULTIPLE)));
    // The floor of the area of the model: the frame it really serves.
    const areaFloor = Number.isFinite(profile?.minPixels) && profile.minPixels > 0
        ? profile.minPixels
        : 0;

    // 1. The pre-resize: the source grows until both the side floor and the area floor of
    // the model are clear. The area floor is a floor of the whole frame, so it is measured
    // against the area of the source and not against its side.
    let preScale = Math.max(1, sideFloor / origWidth, sideFloor / origHeight);
    if (areaFloor > 0) {
        preScale = Math.max(preScale, Math.sqrt(areaFloor / (origWidth * origHeight)));
    }
    /**
     * The frame of the picture after the pre-resize and the grid.
     * @param {number} factor the factor of the pre-resize
     * @returns {{ baseRaw: {width: number, height: number}, base: {width: number, height: number},
     *   pad: {width: number, height: number} }}
     * @ai.hint pure
     */
    const framesOf = (factor) => {
        const rawWidth = Math.ceil(origWidth * factor);
        const rawHeight = Math.ceil(origHeight * factor);
        const baseWidth = Math.ceil(rawWidth / multiple) * multiple;
        const baseHeight = Math.ceil(rawHeight / multiple) * multiple;
        return {
            baseRaw: { width: rawWidth, height: rawHeight },
            base: { width: baseWidth, height: baseHeight },
            pad: { width: baseWidth - rawWidth, height: baseHeight - rawHeight },
        };
    };
    let frames = framesOf(preScale);
    // The rounding of the frame may leave the area a little short of the floor: the frame
    // grows until it clears it.
    for (let step = 0; step < 64 && areaFloor > 0
        && frames.base.width * frames.base.height < areaFloor; step += 1) {
        preScale *= 1.02;
        frames = framesOf(preScale);
    }

    // 2. The frame of the model: the frame of the picture times the factor.
    const rawWidth = frames.base.width * factor;
    const rawHeight = frames.base.height * factor;

    // 3. The limits of the model: the answer has to fit the longest side, the pixel
    // ceiling and the shape of the family.
    const limits = {
        maxEdge: profile?.maxEdge ?? Infinity,
        maxPixels: profile?.maxPixels ?? Infinity,
        maxRatio: profile?.maxRatio ?? Infinity,
    };
    /**
     * Does a frame fit the limits of the model?
     * @param {{width: number, height: number}} frame
     * @returns {boolean}
     * @ai.hint pure
     */
    const fits = (frame) => Math.max(frame.width, frame.height) <= limits.maxEdge
        && frame.width * frame.height <= limits.maxPixels
        && Math.max(frame.width, frame.height) / Math.min(frame.width, frame.height) <= limits.maxRatio;
    const raw = { width: rawWidth, height: rawHeight };
    let reason = '';
    if (!fits(raw)) {
        if (Math.max(rawWidth, rawHeight) > limits.maxEdge) {
            reason = `the answer would be ${rawWidth}x${rawHeight}: the longest side of the model is ${limits.maxEdge}.`;
        } else if (rawWidth * rawHeight > limits.maxPixels) {
            reason = `the answer would be ${rawWidth}x${rawHeight}: the model takes at most ${limits.maxPixels} pixels.`;
        } else {
            reason = `the answer would be ${rawWidth}x${rawHeight}: the model takes no shape wider than ${limits.maxRatio}.`;
        }
    }

    // The biggest factor that fits: the operator decides, the run does not guess.
    let maxScale = null;
    if (reason) {
        for (let candidate = factor - 1; candidate >= 1; candidate -= 1) {
            const frame = { width: frames.base.width * candidate, height: frames.base.height * candidate };
            if (fits(frame)) { maxScale = candidate; break; }
        }
    }

    return {
        origWidth,
        origHeight,
        scale: factor,
        minPixels: sideFloor,
        areaFloor,
        padMultiple: multiple,
        preScale,
        baseRaw: frames.baseRaw,
        base: frames.base,
        pad: frames.pad,
        input: frames.base,
        rawOutput: raw,
        output: raw,
        strict: { width: origWidth * factor, height: origHeight * factor },
        prerendered: preScale > 1 || frames.pad.width > 0 || frames.pad.height > 0,
        fits: !reason,
        reason,
        maxScale,
    };
}

/**
 * The picture the model is given: the source on its frame, on the grid.
 *
 * The content is copied, not scaled by the request: the picture of the source is scaled
 * onto the grid once, locally, and the model is asked for that frame times the factor.
 * @param {{ width: number, height: number, data: Buffer }} frame the frame of the source
 * @param {EnhanceGeometry} geometry the geometry of the run
 * @param {string} [engine] the raster engine of the caller
 * @returns {Promise<{ width: number, height: number, data: Buffer }>}
 * @exports
 * @ai.hint io
 */
export async function prepareEnhanceInput(frame, geometry, engine = 'auto') {
    const { width: inputWidth, height: inputHeight } = geometry.input;
    // The pre-resize: the source is enlarged locally first, so the model gets a picture
    // that carries detail at all.
    const base = geometry.prerendered
        ? await rasterScale(frame, geometry.base.width, geometry.base.height, engine)
        : frame;
    const sheet = { width: inputWidth, height: inputHeight, data: Buffer.alloc(inputWidth * inputHeight * 4) };
    for (let row = 0; row < base.height; row++) {
        const from = row * base.width * 4;
        base.data.copy(sheet.data, row * inputWidth * 4, from, from + base.width * 4);
    }
    return sheet;
}

/**
 * Bring the answer of the model to the frame of the result.
 *
 * A model answers with the frame it drew, and the frame it drew is not always the one it
 * was asked for. The answer is therefore brought to the frame of the picture times the
 * factor the way the house brings every answer to its frame: the empty margin is cut off
 * first, the proportions are compared, and the content fills the frame with its
 * proportions kept.
 * @param {{ width: number, height: number, data: Buffer }} raw the answer of the model
 * @param {EnhanceGeometry} geometry the geometry of the run
 * @param {string} [engine] the raster engine of the caller
 * @returns {Promise<{ width: number, height: number, data: Buffer }>}
 * @exports
 * @ai.hint io
 */
export async function bringAnswerToFrame(raw, geometry, engine = 'auto') {
    const { width: outWidth, height: outHeight } = geometry.output;
    if (raw.width === outWidth && raw.height === outHeight) return raw;
    const bytes = await encodeRgba(raw, { format: 'png' }, engine);
    const aligned = await rasterAlignToFrame({
        bytes,
        width: outWidth,
        height: outHeight,
        engine,
    });
    if (!aligned) {
        // The answer cannot be read: the frame of the model is the frame of the result.
        return await rasterScale(raw, outWidth, outHeight, engine);
    }
    return await decodeRgba(aligned, engine);
}

/**
 * Enlarge a picture with the model of the house.
 *
 * The source is prepared, the model is asked for the bigger picture, and the answer is
 * brought to the frame that was asked for. The result is the picture of the source,
 * bigger: the same content, the same proportions, more detail.
 *
 * The model is asked for the frame of the picture times the factor — not for the frame of
 * the picture itself: a model that is asked for the frame of its input redraws the picture
 * in that frame, and the enlargement would be a copy of the source.
 * @param {{ client: object, config?: object|null, input: string, output: string,
 *   scale?: number, model?: string|null, prompt?: string, format?: string|null,
 *   minPixels?: number|null, padMultiple?: number|null, strict?: boolean,
 *   cwd?: string, signal?: AbortSignal|null, engine?: string, maxBytes?: number|null }} options
 * @returns {Promise<{ rel: string, bytes: number, width: number, height: number,
 *   model: string|null, geometry: EnhanceGeometry }>}
 * @exports
 * @ai.hint io
 */
export async function enhancePicture({
    client, config = null, input, output, scale = DEFAULT_ENHANCE_SCALE, model = null,
    prompt = DEFAULT_ENHANCE_PROMPT, format = null, minPixels = null, padMultiple = null,
    strict = false, cwd = process.cwd(), signal = null, engine = 'auto', maxBytes = null,
}) {
    if (!client?.images?.edit) {
        throw new Error('No image model is configured: the enlargement needs a picture model.');
    }
    const abs = path.isAbsolute(input) ? input : path.join(cwd, input);
    const bytes = await readFile(abs);
    if (maxBytes && bytes.length > maxBytes) {
        throw new Error(`The picture is larger than the limit of ${maxBytes} bytes: ${input}`);
    }
    const info = await rasterInfo(abs, { cwd, engine });
    // The model of the run is the model of the purpose of the enlargement — the same rule
    // the client follows, so the geometry is worked out for the model that really answers.
    const usedModel = model ?? resolvePurposeModel(config, 'upscale') ?? config?.imageModel ?? config?.model ?? null;
    const geometry = upscaleGeometryFor(
        { width: info.width, height: info.height },
        { model: usedModel, scale, minPixels, padMultiple },
    );
    if (!geometry.fits) {
        const hint = geometry.maxScale
            ? ` The biggest factor that fits is x${geometry.maxScale}.`
            : '';
        throw new Error(`${geometry.reason}${hint}`);
    }
    signal?.throwIfAborted();

    // The picture the model is given: the source on its frame, on the grid.
    const frame = await decodeRgba(bytes, engine);
    const prepared = await prepareEnhanceInput(frame, geometry, engine);

    const answer = await client.images.edit({
        model: usedModel,
        purpose: 'upscale',
        prompt,
        files: [{
            filename: path.basename(abs),
            mime: 'image/png',
            bytes: await encodeRgba(prepared, { format: 'png' }, engine),
        }],
        size: `${geometry.rawOutput.width}x${geometry.rawOutput.height}`,
        format: format ?? 'png',
        signal,
    });

    const payload = answer?.payloads?.[0] ?? null;
    if (!payload) {
        throw new Error('The model answered without a picture.');
    }
    const raw = await decodeRgba(Buffer.from(payload, 'base64'), engine);
    signal?.throwIfAborted();

    // The answer is brought to the frame of the result: the picture of the source, bigger.
    let result = await bringAnswerToFrame(raw, geometry, engine);
    // The strict frame: exactly the factor of the source, and nothing more. The picture of
    // the answer is bigger than the source asks for when the floor of the model lifted it.
    if (strict && (result.width !== geometry.strict.width || result.height !== geometry.strict.height)) {
        result = await rasterScale(result, geometry.strict.width, geometry.strict.height, engine);
    }
    const png = await encodeRgba(result, { format: format ?? 'png' }, engine);
    const outAbs = path.isAbsolute(output) ? output : path.join(cwd, output);
    await mkdir(path.dirname(outAbs), { recursive: true });
    await writeFile(outAbs, png);
    return {
        rel: String(output).split(path.sep).join('/'),
        bytes: png.length,
        width: result.width,
        height: result.height,
        model: answer.model ?? usedModel ?? null,
        geometry,
    };
}
