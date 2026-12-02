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
 * @depends openai/errors
 * @usedBy openai/client
 * @exports APIMART_MODELS, APIMART_RATIOS, APIMART_TIERS, isApimartHost, apimartModel,
 *          apimartRatio, apimartSize, apimartBody, submitApimartTask, fetchApimartTask,
 *          awaitApimartTask
 * @ai.tags openai, apimart, images
 * @ai.hint io
 */

import { ApiError } from './errors.js';

/**
 * The models of APIMart, as the house knows them: the model of the house first, the name of
 * the provider after it.
 */
export const APIMART_MODELS = Object.freeze({
    'bytedance-seed/seedream-5-5': 'seedream-5-5',
    'bytedance-seed/seedream-5-0-flash': 'seedream-5-0-flash',
});

/** The shapes APIMart takes. */
export const APIMART_RATIOS = Object.freeze([
    '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9', '2:1', '1:2',
]);

/** The tiers APIMart takes. */
export const APIMART_TIERS = Object.freeze(['1K', '1.5K', '2K']);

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
export function apimartRatio(frame) {
    const width = Number(frame?.width ?? 0);
    const height = Number(frame?.height ?? 0);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '1:1';
    const ratio = width / height;
    let best = APIMART_RATIOS[0];
    let bestDistance = Infinity;
    for (const candidate of APIMART_RATIOS) {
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
 * The frame of a request at APIMart.
 *
 * An exact frame is taken as it is when it fits the limits of the provider; otherwise the
 * request asks for the shape of the frame plus the tier of the resolution, and the model
 * builds the pixels itself.
 *
 * The shape of the source is the shape of the request: a picture of 515×511 is not a square,
 * and asking for a square would make the provider draw a different picture — the model would
 * fill the square with what it thinks belongs there.
 * @param {{ size?: string|null, resolution?: string|null, frame?: {width:number,height:number}|null }} options
 * @returns {{ size: string, resolution: string|null }}
 * @exports
 * @ai.hint pure
 */
export function apimartSize({ size = null, resolution = null, frame = null } = {}) {
    const asked = String(size ?? '').trim().toLowerCase();
    const exact = /^(\d+)\s*x\s*(\d+)$/.exec(asked);
    if (exact) {
        const width = Number(exact[1]);
        const height = Number(exact[2]);
        const pixels = width * height;
        if (pixels >= APIMART_MIN_PIXELS && pixels <= APIMART_MAX_PIXELS) {
            // An exact frame carries no tier: the provider refuses the two together.
            return { size: `${width}x${height}`, resolution: null };
        }
    }
    const tier = APIMART_TIERS.includes(String(resolution ?? '').trim().toUpperCase())
        ? String(resolution).trim().toUpperCase()
        : '1K';
    // The picture of the request keeps its own proportions: the answer comes back in the
    // frame of the source, and nothing has to be stretched afterwards.
    const own = apimartExactFrame(frame);
    if (own) return { size: `${own.width}x${own.height}`, resolution: null };
    const ratio = /^(\d+)\s*[:x]\s*(\d+)$/.exec(asked);
    if (ratio) {
        const shape = `${Number(ratio[1])}:${Number(ratio[2])}`;
        const known = APIMART_RATIOS.find((item) => item === shape);
        if (known) return { size: known, resolution: tier };
    }
    return { size: apimartRatio(frame), resolution: tier };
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
    if (Array.isArray(images) && images.length) body.image_urls = images.slice(0, 10);
    const shape = apimartSize({ size, resolution, frame });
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
    const { readBody } = await import('./http.js');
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
    for (const image of data?.result?.images ?? []) {
        for (const link of image?.url ?? []) {
            if (typeof link === 'string' && link.trim()) urls.push(link.trim());
        }
    }
    return {
        status,
        urls,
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

/**
 * The generation of a picture through APIMart.
 *
 * The provider is asked with the same model and the same prompt; the route is used only
 * when the OpenAI-shaped hosts cannot serve the model.
 *
 * The route also answers when APIMart is the only host of the run — the operator named it
 * with `--base-url`, and there is no OpenAI-shaped host to ask at all. In that case the
 * OpenAI-shaped route would fall through to the Responses API, and the provider would
 * refuse a question of its own there.
 * @param {{ model: string, prompt: string, size?: string|null, resolution?: string|null,
 *   background?: string|null, format?: string|null, vector?: boolean, signal?: AbortSignal|null }} params
 * @returns {Promise<{ payloads: string[], route: string, raw: object }|null>}
 * @ai.hint io
 */
export async function generateViaApimart({ model, prompt, size, resolution, background, format,
    vector = false, signal: callSignal = null }) {
    if (vector) return null;
    const hosts = apimartHosts().filter((host) => host.apiKey && apimartModel(model));
    if (!hosts.length) return null;
    let lastError = null;
    for (const backend of hosts) {
        try {
            return await apimartOnce({
                model, prompt, images: [], size, resolution, frame: null, background,
                outputFormat: format === 'jpeg' ? 'jpeg' : 'png', backend, signal: callSignal,
            });
        } catch (error) {
            lastError = error;
            announce({ type: 'request.error', backend: backend.baseURL, error: error?.message ?? String(error) });
        }
    }
    if (lastError) throw lastError;
    return null;
}

/**
 * The edit of a picture through APIMart.
 *
 * The provider serves the source as a reference: the picture travels as a data URI, and
 * the model is asked to change it. The route is used only when the OpenAI-shaped hosts
 * cannot serve the model — and it answers null when there is nothing to ask.
 *
 * Two things are different here from the OpenAI-shaped route. The source travels as it is
 * — the canvas of the OpenAI route is padded up to the floor of the model, and that
 * padding is an artifact of that route, not of the picture. And the prompt is the prompt
 * of the caller: the words about the padding would confuse a provider that never saw
 * a padded canvas.
 *
 * The provider is asked more than once: the model is not repeatable, and one of the
 * answers is usually the edit while the others redraw the picture. The answers are
 * measured against the source, and the one that kept the most of it wins.
 * @param {{ model: string, prompt: string, files: object[], size?: string|null,
 *   resolution?: string|null, background?: string|null, format?: string|null,
 *   vector?: boolean, attempts?: number, signal?: AbortSignal|null }} params
 * @returns {Promise<{ payloads: string[], route: string, raw: object }|null>}
 * @ai.hint io
 */
export async function editViaApimart({ model, prompt, files, size, resolution, background, format,
    vector = false, attemptCount = 1, signal: callSignal = null }) {
    if (vector) return null;
    const hosts = apimartHosts().filter((host) => host.apiKey && apimartModel(model));
    if (!hosts.length) return null;
    const images = files.map((file) => `data:${file.mime || 'image/png'};base64,${Buffer.from(file.bytes).toString('base64')}`);
    const engine = config?.image?.rasterEngine ?? 'auto';
    const rounds = Number.isSafeInteger(attemptCount) && attemptCount > 0 ? Math.min(attemptCount, 4) : 1;
    const source = files[0]?.bytes ? Buffer.from(files[0].bytes) : null;
    let lastError = null;
    for (const backend of hosts) {
        const answers = [];
        try {
            for (let round = 0; round < rounds; round += 1) {
                const frame = files[0]?.bytes ? readImageSizeSafe(Buffer.from(files[0].bytes)) : null;
                const answer = await apimartOnce({
                    model, prompt, images, size: null, resolution, frame, background,
                    outputFormat: format === 'jpeg' ? 'jpeg' : 'png', backend, signal: callSignal,
                });
                answers.push(...answer.payloads);
            }
        } catch (error) {
            lastError = error;
            announce({ type: 'request.error', backend: backend.baseURL, error: error?.message ?? String(error) });
            continue;
        }
        // The provider answers in a frame of its own; the caller expects the frame of
        // the source. The picture decides how it gets there: the transparent margin
        // is cut off, and then the proportions decide between an exact scale and a
        // scale that fills the frame. The subject keeps its size either way.
        const frame = files[0]?.bytes ? readImageSizeSafe(Buffer.from(files[0].bytes)) : null;
        const aligned = [];
        for (const payload of answers) {
            const bytes = Buffer.from(payload, 'base64');
            if (!frame) {
                aligned.push(payload);
                continue;
            }
            const fitted = await rasterAlignToFrame({
                bytes,
                width: frame.width,
                height: frame.height,
                engine,
            }).catch(() => null);
            aligned.push((fitted ?? bytes).toString('base64'));
        }
        // The best of the answers: the one that kept the most of the source.
        const best = source
            ? await chooseBestAnswer({ source, answers: aligned, engine }).catch(() => null)
            : null;
        const payloads = best ? [best.payload] : aligned;
        if (best) {
            announce({
                type: 'attempts.chosen',
                considered: best.considered,
                kept: best.kept,
                filled: best.filled,
            });
        }
        return { payloads, route: 'apimart', raw: null };
    }
    if (lastError) throw lastError;
    return null;
}

/**
 * One request of a picture to APIMart: the task is submitted, polled and answered with the
 * bytes of the pictures it produced.
 * @param {{ model: string, prompt: string, images: string[], size?: string|null,
 *   resolution?: string|null, frame?: {width:number,height:number}|null,
 *   background?: string|null, outputFormat?: string|null, backend: object, signal?: AbortSignal|null }} params
 * @returns {Promise<{ payloads: string[], route: string, raw: object }>}
 * @ai.hint io
 */
export async function apimartOnce({ model, prompt, images, size, resolution, frame, background, outputFormat,
    backend, signal: callSignal }) {
    const name = apimartModel(model);
    if (!name) {
        throw new ApiError(`APIMart does not serve the model ${model}.`, { code: 'APIMART_NO_MODEL' });
    }
    const body = apimartBody({
        model: name,
        prompt,
        images,
        size,
        resolution,
        frame,
        background,
        outputFormat,
    });
    const request = async (params) => await transport.request(params);
    const submitted = await submitApimartTask({
        request,
        baseURL: backend.baseURL,
        apiKey: backend.apiKey ?? '',
        body,
        signal: callSignal,
    });
    announce({ type: 'request.task', backend: backend.baseURL, task: submitted.taskId, model });
    const finished = await awaitApimartTask({
        request,
        baseURL: backend.baseURL,
        apiKey: backend.apiKey ?? '',
        taskId: submitted.taskId,
        signal: callSignal,
        onPoll: (info) => announce({ type: 'task.progress', ...info }),
    });
    if (finished.status === 'failed') {
        const message = finished.error?.message ?? finished.error?.reason ?? 'the task failed';
        throw new ApiError(`APIMart: ${message}`, {
            code: 'APIMART_TASK_FAILED',
            status: 502,
            details: { taskId: submitted.taskId, reason: finished.error?.reason ?? null },
        });
    }
    if (!finished.urls.length) {
        throw new ApiError(`APIMart: the task ${submitted.taskId} carries no picture.`, {
            code: 'INVALID_RESPONSE',
            details: { taskId: submitted.taskId },
        });
    }
    // The pictures of APIMart live at their addresses for a day: they are taken down now.
    const payloads = [];
    for (const link of finished.urls) {
        const bytes = await fetchImageBytes(link, callSignal);
        payloads.push(bytes.toString('base64'));
    }
    return { payloads, route: 'apimart', raw: finished.raw };
}
