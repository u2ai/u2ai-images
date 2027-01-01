/**
 * @file src/openai/apimart.js
 * @module openai/apimart
 * @purpose The APIMart route of a picture request: an asynchronous task that is submitted,
 *          polled until it is done, and answered with the URLs of the pictures.
 *
 *   APIMart is not an OpenAI-shaped gateway. Its `POST /images/generations` does not answer
 *   with a picture: it answers with the id of a task, and the picture appears later — under
 *   `data.result.images[].url[]` of `GET /tasks/{task_id}`. The references travel as
 *   `image_urls` (a data URI is enough, no upload needed), the model is named without the
 *   vendor prefix, and the frame is asked as a shape plus a tier.
 *
 *   The route exists in the house for one reason: when a gateway caps a model for the day,
 *   the same model is still served by another provider. This module is that second door.
 *
 * @depends @u2ai/shared/openai-errors, model/profiles
 * @usedBy openai/client
 * @exports APIMART_MODELS, APIMART_RATIOS, APIMART_TIERS, APIMART_NANO_BANANA_RATIOS,
 *          APIMART_NANO_BANANA_TIERS, isApimartHost, apimartModel, apimartRatio,
 *          apimartRatiosOf, apimartTiersOf, apimartSize, apimartBody, apimartSvgBody,
 *          submitApimartTask, fetchApimartTask, awaitApimartTask
 * @ai.tags openai, apimart, images
 * @ai.hint io
 */

import { ApiError } from '@u2ai/shared/openai-errors';
import { NANO_BANANA } from '../model/profiles.js';

/**
 * The models of APIMart, as the house knows them: the model of the house first, the name of
 * the provider after it.
 */
export const APIMART_MODELS = Object.freeze({
    'bytedance-seed/seedream-5-5': 'seedream-5-5',
    'bytedance-seed/seedream-5-0-flash': 'seedream-5-0-flash',
    'google/gemini-nano-banana-3': 'gemini-nano-banana-3',
    'google/gemini-nano-banana-3-ext': 'gemini-nano-banana-3-ext',
});

/** The shapes APIMart takes. */
export const APIMART_RATIOS = Object.freeze([
    '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9', '2:1', '1:2',
]);

/** The tiers APIMart takes. */
export const APIMART_TIERS = Object.freeze(['1K', '1.5K', '2K']);

/**
 * The shapes the Nano Banana family takes at APIMart.
 *
 * The list is wider than the standard catalogue: the four extreme shapes (`1:4`, `4:1`,
 * `1:8`, `8:1`) are the banners and the tapes, and they are on the menu of the vendor.
 */
export const APIMART_NANO_BANANA_RATIOS = Object.freeze([
    '1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4',
    '8:1', '9:16', '16:9', '21:9',
]);

/** The tiers the Nano Banana family takes at APIMart: from a thousand pixels to eight thousand. */
export const APIMART_NANO_BANANA_TIERS = Object.freeze(['1K', '2K', '4K', '8K']);

/**
 * The pixel budget of one tier at APIMart.
 *
 * The vendor builds the pixels itself, so the tier is what says the size of the answer: it is
 * a budget of pixels, not a cap on the long side. The `1K` tier buys about a million pixels,
 * the `8K` tier about sixty-seven million.
 */
const APIMART_TIER_PIXELS = Object.freeze({
    '1K': 1024 * 1024,
    '1.5K': 1536 * 1536,
    '2K': 2048 * 2048,
    '4K': 4096 * 4096,
    '8K': 8192 * 8192,
});

/**
 * The tier that holds a frame: the smallest one of the menu whose budget of pixels covers it.
 * @param {number} pixels the pixel count of the frame
 * @param {readonly string[]} tiers the tiers of the model
 * @returns {string} the tier as the API spells it
 * @ai.hint pure
 */
function apimartTierFor(pixels, tiers) {
    for (const tier of tiers) {
        const budget = APIMART_TIER_PIXELS[tier];
        if (budget && budget >= pixels) return tier;
    }
    return tiers[tiers.length - 1] ?? '1K';
}

/** The smallest frame APIMart accepts, in pixels. */
export const APIMART_MIN_PIXELS = 921_600;

/** The largest frame APIMart accepts, in pixels. */
export const APIMART_MAX_PIXELS = 4_624_220;

/**
 * The exact frame of the provider for a picture of a given shape.
 *
 * The provider takes exact pixels, and the grid of the pixels is of sixteen. The frame keeps
 * the shape of the picture as exactly as the grid allows: the answer then has the very same
 * proportions as the source, and nothing has to be stretched afterwards.
 *
 * null means that no frame of that shape fits the limits of the provider.
 * @param {{ width: number, height: number }|null|undefined} frame
 * @returns {{ width: number, height: number }|null}
 * @exports
 * @ai.hint pure
 */
export function apimartExactFrame(frame) {
    const width = Number(frame?.width ?? 0);
    const height = Number(frame?.height ?? 0);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    // The step of the grid of the provider.
    const step = 16;
    // The smallest frame of the shape: the sides grow by the same factor.
    const factor = Math.sqrt(APIMART_MIN_PIXELS / (width * height));
    let best = null;
    for (const stepIndex of [0, 1, 2, 3, 4]) {
        const scale = factor * (1 + stepIndex * 0.02);
        const candidateWidth = Math.ceil((width * scale) / step) * step;
        const candidateHeight = Math.ceil((height * scale) / step) * step;
        const area = candidateWidth * candidateHeight;
        if (area > APIMART_MAX_PIXELS) break;
        best = { width: candidateWidth, height: candidateHeight };
        break;
    }
    if (!best) return null;
    const ratio = Math.max(best.width, best.height) / Math.min(best.width, best.height);
    if (ratio > 16) return null;
    return best;
}

/**
 * Is this host APIMart? The house recognizes it by its address: the protocol of the provider
 * is not the protocol of OpenAI, so the route is a different one.
 * @param {string|null|undefined} baseURL
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isApimartHost(baseURL) {
    const name = String(baseURL ?? '').trim().toLowerCase();
    if (!name) return false;
    try {
        return new URL(name).hostname.endsWith('apimart.ai');
    } catch {
        return /apimart\.ai/.test(name);
    }
}

/**
 * Does this entry of the configuration speak the protocol of APIMart?
 *
 * The address tells it by itself when the provider is APIMart. A gateway of its own that
 * speaks the same protocol says so with the field `protocol: "apimart"` — the house has no
 * way to guess it from the address.
 * @param {{ baseURL?: string|null, protocol?: string|null }|null|undefined} entry
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isApimartEntry(entry) {
    const protocol = String(entry?.protocol ?? '').trim().toLowerCase();
    if (protocol === 'apimart') return true;
    if (protocol && protocol !== 'openai') return false;
    return isApimartHost(entry?.baseURL);
}

/**
 * The name of a model at APIMart, or null when the provider does not serve it.
 *
 * The provider knows the models without the vendor prefix: `seedream-5-5`, not
 * `bytedance-seed/seedream-5-5`. A model the house does not know is not sent there — a wrong
 * name costs a request and returns a refusal that means nothing.
 * @param {string|null|undefined} model
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function apimartModel(model) {
    const name = String(model ?? '').trim();
    if (!name) return null;
    if (APIMART_MODELS[name]) return APIMART_MODELS[name];
    // A bare name is already the name of the provider.
    if (!name.includes('/')) return name;
    return null;
}

/**
 * The shape of a frame, as the closest shape APIMart takes.
 * @param {{ width: number, height: number }|null|undefined} frame
 * @returns {string} one of `APIMART_RATIOS`
 * @exports
 * @ai.hint pure
 */
export function apimartRatio(frame, model = null) {
    const width = Number(frame?.width ?? 0);
    const height = Number(frame?.height ?? 0);
    const list = apimartRatiosOf(model);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return list[0];
    const ratio = width / height;
    let best = list[0];
    let bestDistance = Infinity;
    for (const candidate of list) {
        const [a, b] = candidate.split(':').map(Number);
        const distance = Math.abs(Math.log(ratio / (a / b)));
        if (distance < bestDistance) {
            bestDistance = distance;
            best = candidate;
        }
    }
    return best;
}

/**
 * The shapes one model takes at APIMart.
 *
 * The Nano Banana family has a wider menu than the rest: the four extreme shapes are the
 * banners and the tapes.
 * @param {string|null|undefined} model
 * @returns {readonly string[]}
 * @exports
 * @ai.hint pure
 */
export function apimartRatiosOf(model) {
    return NANO_BANANA.test(String(model ?? '')) ? APIMART_NANO_BANANA_RATIOS : APIMART_RATIOS;
}

/**
 * The tiers one model takes at APIMart.
 * @param {string|null|undefined} model
 * @returns {readonly string[]}
 * @exports
 * @ai.hint pure
 */
export function apimartTiersOf(model) {
    return NANO_BANANA.test(String(model ?? '')) ? APIMART_NANO_BANANA_TIERS : APIMART_TIERS;
}

/**
 * The frame of a request at APIMart.
 *
 * An exact frame is taken as it is when it fits the limits of the provider; otherwise the
 * request asks for the shape of the frame plus the tier of the resolution, and the model
 * builds the pixels itself.
 *
 * The shape of the source is the shape of the request: a picture of 515×511 is not a square,
 * and asking for a square would make the provider draw a different picture — the model would
 * fill the square with what it thinks belongs there.
 * @param {{ size?: string|null, resolution?: string|null, frame?: {width:number,height:number}|null, model?: string|null }} options
 * @returns {{ size: string, resolution: string|null }}
 * @exports
 * @ai.hint pure
 */
export function apimartSize({ size = null, resolution = null, frame = null, model = null } = {}) {
    const asked = String(size ?? '').trim().toLowerCase();
    const nano = NANO_BANANA.test(String(model ?? ''));
    const tiers = apimartTiersOf(model);
    const tier = tiers.includes(String(resolution ?? '').trim().toUpperCase())
        ? String(resolution).trim().toUpperCase()
        : tiers[0];
    const exact = /^(\d+)\s*x\s*(\d+)$/.exec(asked);
    if (exact) {
        const width = Number(exact[1]);
        const height = Number(exact[2]);
        const pixels = width * height;
        // The Nano Banana family is tuned by a **shape** and a tier: it does not take a
        // pixel frame at all, so the frame of the source goes as the shape it stands for.
        if (nano) {
            const ratio = width / height;
            let best = apimartRatiosOf(model)[0];
            let bestDistance = Infinity;
            for (const candidate of apimartRatiosOf(model)) {
                const [a, b] = candidate.split(':').map(Number);
                const distance = Math.abs(Math.log(ratio / (a / b)));
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = candidate;
                }
            }
            // The tier of the frame: the smallest one that holds it, so the vendor draws at
            // the size of the source and not at its own default — which is a thousand pixels
            // wide, and the answer of the pass is then smaller than the picture it cuts.
            const own = apimartTierFor(pixels, tiers);
            return { size: best, resolution: own };
        }
        if (pixels >= APIMART_MIN_PIXELS && pixels <= APIMART_MAX_PIXELS) {
            // An exact frame carries no tier: the provider refuses the two together.
            return { size: `${width}x${height}`, resolution: null };
        }
    }
    // The picture of the request keeps its own proportions: the answer comes back in the
    // frame of the source, and nothing has to be stretched afterwards.
    const own = apimartExactFrame(frame);
    if (own) return { size: `${own.width}x${own.height}`, resolution: null };
    const ratio = /^(\d+)\s*[:x]\s*(\d+)$/.exec(asked);
    if (ratio) {
        const shape = `${Number(ratio[1])}:${Number(ratio[2])}`;
        const known = apimartRatiosOf(model).find((item) => item === shape);
        if (known) return { size: known, resolution: tier };
    }
    return { size: apimartRatio(frame, model), resolution: tier };
}

/**
 * The body of a request of a picture at APIMart.
 *
 * The fields are the ones the provider takes: the model without its vendor prefix, the prompt,
 * the references as data URIs, the frame as a shape plus a tier, the background and the
 * format. A field the provider does not know stays out of the request.
 * @param {{ model: string, prompt: string, images?: string[], size?: string|null,
 *   resolution?: string|null, frame?: {width:number,height:number}|null, background?: string|null,
 *   outputFormat?: string|null }} params
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function apimartBody({
    model,
    prompt,
    images = [],
    size = null,
    resolution = null,
    frame = null,
    background = null,
    outputFormat = null,
} = {}) {
    const body = { model };
    const text = String(prompt ?? '').trim();
    if (text) body.prompt = text;
    const nano = NANO_BANANA.test(String(model ?? ''));
    if (Array.isArray(images) && images.length) {
        // The Nano Banana family takes fourteen references; the rest of APIMart takes ten.
        body.image_urls = images.slice(0, nano ? 14 : 10);
    }
    const shape = apimartSize({ size, resolution, frame, model });
    body.size = shape.size;
    if (shape.resolution) body.resolution = shape.resolution;
    // The transparency of the provider needs a PNG: a JPEG carries no alpha channel.
    const wantsTransparency = background === 'transparent';
    const format = String(outputFormat ?? '').toLowerCase() === 'jpeg' && !wantsTransparency ? 'jpeg' : 'png';
    body.output_format = format;
    if (background === 'transparent' || background === 'opaque') body.background = background;
    body.n = 1;
    return body;
}

/**
 * The body of the native SVG mode at APIMart.
 *
 * The official Nano Banana 3 names the mode `task: "svg"` and the shape `size`; the Ext model
 * names it `generation_type: "svg_layering"` and the shape `aspect_ratio` (`task: "svg"` is a
 * 400 for Ext). Both take `1K` or `2K` only, drop `background`, `mask_url`, `media_resolution`
 * and the search fields, and answer with the editable multi-layer SVG first and a PNG preview
 * after it.
 * @param {{ model: string, prompt?: string|null, images?: string[], size?: string|null,
 *   resolution?: string|null, frame?: {width:number,height:number}|null }} params
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function apimartSvgBody({
    model,
    prompt = '',
    images = [],
    size = null,
    resolution = null,
    frame = null,
} = {}) {
    const name = apimartModel(model) ?? String(model ?? '').trim();
    const ext = /-ext$/i.test(name);
    const body = { model: name };
    const text = String(prompt ?? '').trim();
    if (text) body.prompt = text;
    if (Array.isArray(images) && images.length) body.image_urls = images.slice(0, 14);

    const askedSize = String(size ?? '').trim();
    const hasShape = (askedSize && askedSize.toLowerCase() !== 'auto') || Boolean(frame);
    if (hasShape) {
        const shape = apimartSize({ size: askedSize || null, resolution, frame, model: name });
        if (shape.size) {
            if (ext) body.aspect_ratio = shape.size;
            else body.size = shape.size;
        }
    }
    const tier = String(resolution ?? '').trim().toUpperCase();
    const svgTier = tier === '1K' ? '1K' : (tier && tier !== 'AUTO' ? '2K' : null);
    if (svgTier) body.resolution = svgTier;

    if (ext) body.generation_type = 'svg_layering';
    else body.task = 'svg';
    body.n = 1;
    return body;
}

/**
 * The headers of a request of APIMart.
 * @param {string|null|undefined} apiKey
 * @returns {object}
 * @ai.hint pure
 */
function headersFor(apiKey) {
    return {
        Authorization: `Bearer ${apiKey ?? ''}`,
        'Content-Type': 'application/json',
    };
}

/**
 * Read the body of an answer of APIMart: the text of a refusal or the parsed body.
 * @param {{ status: number, body: AsyncIterable<Buffer> }} res
 * @param {number} maxBytes
 * @returns {Promise<{ status: number, text: string, json: object|null }>}
 * @ai.hint io
 */
async function readAnswer(res, maxBytes) {
    const { readBody } = await import('@u2ai/shared/openai-http');
    const raw = await readBody(res.body, maxBytes).catch(() => Buffer.alloc(0));
    const text = raw.toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
}

/**
 * The refusal of APIMart: the message of the body, or the status of the line.
 * @param {{ status: number, text: string, json: object|null }} answer
 * @returns {ApiError|null}
 * @ai.hint pure
 */
function refusalOf(answer) {
    const payload = answer.json;
    const message = payload?.error?.message
        ?? (typeof payload?.error === 'string' ? payload.error : null)
        ?? payload?.message
        ?? (answer.status >= 400 ? answer.text.slice(0, 2000) : null);
    if (!message) return null;
    const code = payload?.error?.code ?? payload?.code ?? null;
    return new ApiError(`APIMart: ${String(message).slice(0, 2000)}`, {
        code: 'APIMART_ERROR',
        status: answer.status >= 400 ? answer.status : null,
        apiCode: code === null || code === undefined ? null : String(code),
        apiType: payload?.error?.type ?? null,
    });
}

/**
 * Submit a task of a picture to APIMart.
 * @param {{ request: Function, baseURL: string, apiKey: string, body: object, signal?: AbortSignal|null }} params
 * @returns {Promise<{ taskId: string, raw: object }>}
 * @ai.hint io
 */
export async function submitApimartTask({ request, baseURL, apiKey, body, signal = null }) {
    const url = new URL('images/generations', baseURL.endsWith('/') ? baseURL : `${baseURL}/`);
    const res = await request({
        url,
        method: 'POST',
        headers: headersFor(apiKey),
        body: JSON.stringify(body),
        signal,
    });
    const answer = await readAnswer(res, 4 * 1024 * 1024);
    const refusal = refusalOf(answer);
    if (refusal) throw refusal;
    const taskId = answer.json?.data?.[0]?.task_id ?? answer.json?.data?.task_id ?? null;
    if (!taskId) {
        throw new ApiError('APIMart: the answer carries no task id.', {
            code: 'INVALID_RESPONSE',
            details: { responseKeys: answer.json ? Object.keys(answer.json) : [] },
        });
    }
    return { taskId: String(taskId), raw: answer.json };
}

/**
 * Ask APIMart about a task.
 * @param {{ request: Function, baseURL: string, apiKey: string, taskId: string, signal?: AbortSignal|null }} params
 * @returns {Promise<{ status: string, urls: string[], error: object|null, raw: object|null }>}
 * @ai.hint io
 */
export async function fetchApimartTask({ request, baseURL, apiKey, taskId, signal = null }) {
    const url = new URL(`tasks/${encodeURIComponent(taskId)}`, baseURL.endsWith('/') ? baseURL : `${baseURL}/`);
    const res = await request({
        url,
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey ?? ''}` },
        signal,
    });
    const answer = await readAnswer(res, 4 * 1024 * 1024);
    const refusal = refusalOf(answer);
    if (refusal) throw refusal;
    const data = answer.json?.data ?? null;
    const status = String(data?.status ?? 'unknown');
    const urls = [];
    const svgUrls = [];
    const previewUrls = [];
    for (const image of data?.result?.images ?? []) {
        if (typeof image?.svg_url === 'string' && image.svg_url.trim()) svgUrls.push(image.svg_url.trim());
        if (typeof image?.preview_url === 'string' && image.preview_url.trim()) previewUrls.push(image.preview_url.trim());
        for (const link of image?.url ?? []) {
            if (typeof link === 'string' && link.trim()) urls.push(link.trim());
        }
    }
    return {
        status,
        urls,
        svgUrls,
        previewUrls,
        error: data?.error ?? null,
        raw: answer.json,
    };
}

/**
 * Wait for a task of APIMart to be done.
 *
 * The provider works in the background: the task is asked about every few seconds until it is
 * completed or failed. A task that never ends is a failure of the provider, and the run says
 * so instead of waiting forever.
 * @param {{ request: Function, baseURL: string, apiKey: string, taskId: string,
 *   signal?: AbortSignal|null, pollMs?: number, timeoutMs?: number, onPoll?: Function|null }} params
 * @returns {Promise<{ status: string, urls: string[], error: object|null, raw: object|null }>}
 * @ai.hint io
 */
export async function awaitApimartTask({
    request,
    baseURL,
    apiKey,
    taskId,
    signal = null,
    pollMs = 3000,
    timeoutMs = 780_000,
    onPoll = null,
}) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    for (;;) {
        last = await fetchApimartTask({ request, baseURL, apiKey, taskId, signal });
        onPoll?.({ taskId, status: last.status, urls: last.urls.length });
        if (last.status === 'completed' || last.status === 'failed') return last;
        if (Date.now() >= deadline) {
            throw new ApiError(`APIMart: the task ${taskId} is still ${last.status} after ${Math.round(timeoutMs / 1000)} s.`, {
                code: 'APIMART_TIMEOUT',
                details: { taskId, status: last.status },
            });
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
}
