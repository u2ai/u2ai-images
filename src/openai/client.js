/**
 * @file src/openai/client.js
 * @module openai/client
 * @purpose The API client of the picture CLI: the rotation over the backends, the images API
 *          (generation, editing, vectorizing), the Responses API as the fallback route, the
 *          alignment of an arbitrary frame and the fallbacks of the model.
 * @depends node:crypto, node:timers/promises, openai/errors, openai/http, openai/responses,
 *          openai/images, openai/fallback, image/sizing, model/profiles, model/purpose,
 *          model/redirect, model/vector
 * @exports createClient, ApiError, retryDelayMs, resolveBackends
 * @ai.tags openai, client, api
 * @ai.hint io
 * @ai.hint legacy-0.2
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError, bodyStatus } from '@u2ai/shared/openai-errors';
import { createHttp, readBody } from '@u2ai/shared/openai-http';
import { setImageDiagnostics } from './diagnostics.js';
import { diagnosticsDir } from '../config/paths.js';
import {
    buildResponsesBody,
} from '@u2ai/shared/openai-responses';
import {
    imageGenerationTool,
    responsesError,
    responsesImagePayloads,
    responsesOutputText,
} from './responses.js';
import {
    backgroundValue,
    encodeMultipart,
    extractSvgDocument,
    generationBody,
    imageBodyForBackend,
    imageFormatField,
    imageQualityValue,
    imageSources,
    isEpicaiBackend,
    isSvgRequest,
    modelForBackend,
    normalizeVectorRatio,
    readImageSize,
    resolveImageFormat,
    sniffImage,
    svgConversionModel,
    svgPayloads,
    svgTaskBody,
    withSizeHint,
} from './images.js';
import {
    alignmentPlan,
    imageSizeAttempts,
    imageSizeFields,
    isImageSizeError,
    parseImageSize,
    paddedSizeToMinPixels,
    sameAspectImageSize,
} from '../image/sizing.js';
import { imageModelProfile, NANO_BANANA } from '../model/profiles.js';
import { textModelProfile, snapEffort } from '../legacy/text.js';
import { resolvePurposeModel } from '../model/purpose.js';
import { redirectChain } from '../model/redirect.js';
import { vectorModelForRequest } from '../model/vector.js';
import { fallbackChain, isModelLimited, isModelUnknown, isOperationFailure, isRouteUnsupported } from './fallback.js';
import { aggregateFailure, createBackendPool } from './rotation.js';
import { editPrompt, formatPicturePrompt, pictureForEditor } from '../roles/prompt-editor.js';
import { chooseBestAnswer } from './attempts.js';

/**
 * Does the family need the editor of a prompt?
 *
 * The editor is asked for the seedream: the family edits a picture faithfully only when it is
 * told what to change and what to keep, and it is told that badly by a person — the words of
 * the operator are addressed to a person, not to a model. The other families do well with the
 * words as they are, and the editor would only cost a request and a second of time.
 *
 * The cut-out is not asked either: the cut-out has its own prompt, and the editor would only
 * make it longer.
 * @param {{ model: string, purpose?: string|null, format?: string|null }} options
 * @returns {boolean}
 */
function promptEditorApplies({ model, purpose, format }) {
    if (purpose === 'remove_background') return false;
    if (String(format ?? '').toLowerCase() === 'svg') return false;
    return /(?:^|\/)seedream[-_.]5[-_.]5(?:$|[-_.])/i.test(String(model ?? ''));
}
import {
    apimartBody,
    apimartModel,
    apimartSvgBody,
    awaitApimartTask,
    isApimartEntry,
    isApimartHost,
    submitApimartTask,
} from './apimart.js';
import {
    BATCH_WINDOW, batchEndpointFor, createBatcher,
    fetchBatch, submitBatch,
} from './batch.js';

/** Statuses worth another try on the same backend. */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/**
 * The instruction of the SVG document asked through the text route of the model.
 *
 * The Nano Banana family writes a document as text when it is asked to; the images route of
 * that family has no `output_format: svg` field like the gpt-image family. The answer is
 * read from the text and put into an `image/svg+xml` payload.
 */
const SVG_TEXT_INSTRUCTIONS = 'You write SVG documents. Answer with the complete SVG document only: '
    + 'one <svg> root with a viewBox, width and height, no prose and no markdown around it, '
    + 'no <image>, no base64 and no external references. The result must open in a browser as it is written.';

/**
 * Whether a refusal is about the SVG task field of the images route (the host does not
 * know `task` / `task_type`), not about the model or the prompt.
 * @param {unknown} error
 * @returns {boolean}
 * @ai.hint pure
 */
function isSvgTaskFieldRefusal(error) {
    const status = Number(error?.status ?? 0);
    if (status !== 400 && status !== 422) return false;
    const message = String(error?.message ?? '');
    return /\btask_type\b|\btask\b|output_format|unknown\s+(?:parameter|field)|unsupported\s+(?:parameter|field)|invalid\s+parameter|additional\s+propert|unexpected\s+field|extra\s+field/i.test(message);
}

/**
 * Is this link an SVG document rather than the PNG preview next to it?
 * @param {string} link
 * @returns {boolean}
 * @ai.hint pure
 */
function isSvgLink(link) {
    const value = String(link ?? '').trim();
    if (!value) return false;
    if (/^data:image\/svg\+xml/i.test(value)) return true;
    try {
        return /\.svg$/i.test(new URL(value).pathname);
    } catch {
        return /\.svg(?:$|[?#])/i.test(value);
    }
}

const defaults = Object.freeze({
    retries: 3,
    maxErrorBytes: 64 * 1024,
    maxResponseBytes: 256 * 1024 * 1024,
});

/** Headers the client sets itself; a backend header must not replace them. */
const RESERVED_HEADERS = new Set(['authorization', 'content-type', 'accept', 'x-client-request-id']);

/** RFC 7230 token characters for header names. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const textOf = (value) => (typeof value === 'string' ? value : '');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The edit contract of Seedream 5.5: the task, the boundary of the change, and the promise
 * of what stays.
 *
 * The contract is the last thing the model reads, and it is what decides whether the edit is
 * good: an edit is judged by what it did NOT change. So the rule names the untouched parts
 * explicitly, and the rule of the seam — the new part has to continue the old one — is
 * spelled out, because a model that redraws the whole picture instead of continuing it is
 * the usual failure of this family.
 *
 * The first rule is the task itself, and it is above the others on purpose. A contract that
 * starts with the preservation tells the model that the empty space of the picture is
 * something to preserve — and a request to *complete* the picture then loses: the model
 * keeps the empty corner instead of drawing it. The preservation is about the parts that
 * carry something; the empty space belongs to the task.
 */
const seedream55EditGuard = (padded) => [
    'Editing contract:',
    '1. Task first — do exactly what the task asks, and nothing else. Where the task asks for '
    + 'more of the subject, draw it there — including into the empty space of the frame that the '
    + 'task names. The empty space of the frame is not something to keep: it is something the '
    + 'task may fill.',
    '2. Seam — the new work continues the old one: the same material, the same grain, the same '
    + 'color and lighting, the same perspective and the same angle. The boundary between the '
    + 'old part and the new one must not be visible.',
    padded
        ? '3. Subject — keep the existing artwork at its original scale and position. Do not '
            + 'resize, zoom, or recenter it to fill the padded canvas.'
        : '3. Subject — the subject keeps its proportions and fills the frame of the answer the way it '
            + 'fills the frame of the source. Do not shrink the subject, do not zoom it out, do not '
            + 'crop it and do not leave a margin of empty space around it.',
    '4. Untouched — everything the task does not name stays exactly as it is: the objects, the '
    + 'fragments, the details, the edges, the colors, the textures, the markings, the position, '
    + 'the perspective and the transparency of the background around the subject. Do not erase, '
    + 'fade, remove, repaint or clean up anything of that. Do not add objects, shadows, '
    + 'reflections, text or decorations that were not asked for. If the task names something to '
    + 'remove, remove only that exact item and leave its neighbours intact.',
].join('\n');

/**
 * Add a narrow edit contract for Seedream 5.5 without changing generation or other model prompts.
 * @param {{ model: string, purpose?: string|null, format?: string|null, prompt: string,
 *   preserve?: string[], padded?: boolean }} options
 * @returns {string}
 */
function editPromptForModel({ model, purpose, format, prompt, preserve = [], padded = false }) {
    const isSeedream55 = /(?:^|\/)seedream[-_.]5[-_.]5(?:$|[-_.])/i.test(String(model ?? ''));
    if (!isSeedream55 || purpose === 'remove_background' || String(format ?? '').toLowerCase() === 'svg') {
        return String(prompt ?? '');
    }
    const keep = (Array.isArray(preserve) ? preserve : [])
        .map((item) => String(item ?? '').trim())
        .filter(Boolean);
    const list = keep.length ? `Keep exactly as they are: ${keep.join('; ')}.` : '';
    return `${String(prompt ?? '')}\n\n${list ? `${list}\n\n` : ''}${seedream55EditGuard(padded)}`;
}

/**
 * The quality tier of a picture request.
 *
 * The caller's value wins; then the configured one; then the deprecated `image.complexity`,
 * which the older builds used instead of `image.quality`. `auto` means the tier of the model
 * itself — the tier is cut down to the ladder of the model later, in `snapQuality`.
 * @param {string|null|undefined} requested
 * @param {object|null|undefined} config
 * @returns {string}
 * @ai.hint pure
 */
function qualityOf(requested, config) {
    const asked = String(requested ?? '').trim();
    if (asked) return asked;
    const configured = String(config?.image?.quality ?? '').trim();
    if (configured && configured !== 'auto') return configured;
    const legacy = String(config?.image?.complexity ?? '').trim();
    if (legacy && legacy !== 'auto') return legacy;
    return configured || 'auto';
}

/**
 * Normalize a base URL and require a path that ends with `/`.
 * @param {string} value
 * @returns {URL}
 * @ai.hint pure
 */
function normalizeBaseURL(value) {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) {
        throw new TypeError('The base URL must not contain credentials, a query or a fragment.');
    }
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
}

/**
 * Stringify and check per-backend headers. Reserved names are ignored: auth and content
 * headers belong to the client.
 * @param {object|null|undefined} headers
 * @returns {Record<string, string>}
 * @ai.hint pure
 */
function normalizeHeaders(headers) {
    if (!isRecord(headers)) return {};
    const out = {};
    for (const [name, value] of Object.entries(headers)) {
        if (!HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase()) || value == null) continue;
        const text = String(value);
        if (/[\r\n]/.test(text)) throw new TypeError(`Header ${name} contains a line break.`);
        out[name] = text;
    }
    return out;
}

/**
 * Delay before a retry. A positive Retry-After wins, capped at 60 seconds; otherwise backoff
 * with jitter. HTTP 429 waits at least 3 seconds so a repeat does not look like a burst.
 * @param {number} attempt
 * @param {string|number|null} retryAfter
 * @param {number|null} [status]
 * @returns {number}
 * @exports
 * @ai.hint pure
 */
export function retryDelayMs(attempt, retryAfter, status = null) {
    const header = Number(retryAfter);
    const fromHeader = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, 60_000) : 0;
    const backoff = Math.min(500 * 2 ** attempt + Math.random() * 250, 20_000);
    const delay = Math.max(fromHeader, backoff);
    if (status === 429) return Math.max(delay, 3000);
    return fromHeader > 0 ? fromHeader : backoff;
}

/**
 * The key of a backend entry: the inline key, then the named environment variable.
 * @param {object} entry
 * @param {Record<string, string|undefined>} env
 * @returns {string|null}
 * @ai.hint pure
 */
function keyOf(entry, env) {
    if (typeof entry?.apiKey === 'string' && entry.apiKey.trim()) return entry.apiKey.trim();
    if (typeof entry?.env === 'string' && entry.env) {
        const value = env?.[entry.env];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
}

/**
 * The ordered backends of one route kind.
 *
 * `images` uses `imagesBackends` (and falls back to `backends`), `text` uses `backends`.
 * @param {object} config
 * @param {{ kind?: 'text'|'images', model?: string|null, env?: object }} [options]
 * @returns {Array<{ baseURL: string, apiKey: string|null, headers: object, body: object, supports: object }>}
 * @exports
 */
export function resolveBackends(config, { kind = 'text', model = null, env = process.env } = {}) {
    const general = kind === 'images'
        ? (Array.isArray(config?.imagesBackends) && config.imagesBackends.length ? config.imagesBackends : config?.backends)
        : config?.backends;
    const entries = Array.isArray(general) ? general : [];

    // The protocol of an address is remembered by the house: the same host in the picture
    // pool speaks the protocol of the provider, and the text pool inherits that knowledge.
    // The picture pool is read first: it is the one that names the protocol.
    const protocols = new Map();
    for (const pool of [config?.imagesBackends, config?.backends]) {
        for (const item of Array.isArray(pool) ? pool : []) {
            if (!isRecord(item)) continue;
            const address = textOf(item.baseURL ?? item.baseUrl).trim().replace(/\/+$/, '');
            if (!address) continue;
            const protocol = textOf(item.protocol).trim().toLowerCase();
            if (protocol) {
                protocols.set(address, protocol);
            } else if (!protocols.has(address) && isApimartHost(address)) {
                protocols.set(address, 'apimart');
            }
        }
    }

    const chain = [];
    for (const entry of entries) {
        if (!isRecord(entry)) continue;
        const baseURL = textOf(entry.baseURL ?? entry.baseUrl).trim();
        if (!baseURL) continue;
        chain.push({
            baseURL,
            apiKey: keyOf(entry, env),
            headers: normalizeHeaders(entry.headers),
            body: isRecord(entry.body) ? { ...entry.body } : {},
            supports: isRecord(entry.supports) ? { ...entry.supports } : {},
            // The protocol of the host: `openai` (the default) or `apimart` — a provider with
            // its own way of answering. The house cannot guess it from the address alone.
            protocol: textOf(entry.protocol).trim().toLowerCase()
                || protocols.get(baseURL.replace(/\/+$/, ''))
                || null,
        });
    }
    if (chain.some((item) => item.apiKey)) return chain.filter((item) => item.apiKey);

    // No keyed backend: for the text route the primary URL and key of the config are the only
    // option left. The picture pool keeps its own order — the primary of the text route is not
    // necessarily a host that serves pictures.
    if (kind === 'images') return chain;
    const baseURL = textOf(config?.baseURL).trim();
    if (!baseURL) return chain;
    return [{
        baseURL,
        apiKey: textOf(config?.apiKey).trim() || null,
        headers: {},
        body: {},
        supports: {},
        // The protocol of the primary host is known as well: the address may speak the
        // protocol of a provider that answers a question of its own.
        protocol: protocols.get(baseURL.replace(/\/+$/, '')) ?? null,
    }, ...chain.filter((item) => item.baseURL !== baseURL)];
}

/**
 * The refusal that a gateway put into the body of a 200 answer.
 *
 * Some gateways answer 200 with an `error` object instead of the answer they were asked for: the
 * refusal has to be read before the answer is treated as a picture or as a text. Such an answer
 * is a refusal of the host, not of the route — the rotation goes on to the next host.
 * @param {unknown} answer
 * @param {string} kind the kind of the route: 'text' or 'images'
 * @returns {ApiError|null}
 * @ai.hint pure
 */
export function embeddedRefusal(answer, kind = 'text') {
    if (!isRecord(answer)) return null;
    if (kind === 'images') return imageErrorFromResult(answer);
    if (answer.error == null && answer.status !== 'failed') return null;
    return responsesError(answer, 'responses');
}

/**
 * The error of an Images API answer that carries a refusal in the body.
 *
 * Some gateways answer 200 with an `error` object instead of a picture; the refusal has to be
 * read before the answer is treated as a picture.
 *
 * The status of the refusal comes from the body as well: a gateway that hides a `402` in the
 * `code` of the error object means it the same way as a `402` on the status line — and the run
 * has to see it, or a host without money looks like a host that answered.
 * @param {object} result
 * @returns {ApiError|null}
 * @ai.hint pure
 */
export function imageErrorFromResult(result) {
    if (!isRecord(result) || result.error == null) return null;
    const payload = isRecord(result.error) ? result.error : {};
    const message = typeof result.error === 'string'
        ? result.error
        : (typeof payload.message === 'string' ? payload.message : 'The gateway returned an error answer.');
    const sizeError = /\b(?:invalid\s+size|minimum\s+(?:pixel|image)\s+budget|below the current minimum pixel budget)\b/i.test(message);
    const status = bodyStatus(result);
    return new ApiError(`Images API: ${message}`, {
        code: sizeError ? 'IMAGE_SIZE_ERROR' : 'HTTP_ERROR',
        status: Number.isInteger(status) ? status : (Number.isInteger(payload.status) ? payload.status : null),
        apiCode: payload.code ?? null,
        apiType: payload.type ?? null,
        param: payload.param ?? null,
    });
}

/**
 * The frame of a source put on the 16-pixel grid the model draws on.
 *
 * The frame grows, the content does not: the source keeps its own scale in the corner of the
 * canvas, and the empty space is cut off the answer.
 * @param {{ width: number, height: number }} frame
 * @param {string|null} model
 * @returns {{ width: number, height: number }|null} null when the grid frame does not fit the model
 * @ai.hint pure
 */
export function alignToGrid(frame, model) {
    const profile = imageModelProfile(model);
    const width = Math.ceil(frame.width / 16) * 16;
    const height = Math.ceil(frame.height / 16) * 16;
    if (width === frame.width && height === frame.height) return null;
    const area = width * height;
    if (area > profile.maxPixels) return null;
    if (Math.max(width, height) > profile.maxEdge) return null;
    if (Math.max(width, height) / Math.min(width, height) > profile.maxRatio) return null;
    return { width, height };
}

/**
 * The plan of one edit: the canvas the source is padded into and the frame the model is asked
 * for.
 *
 * The rules of the configuration decide how far the canvas grows:
 *
 *   `div16`    — the frame is put on the 16-pixel grid (`auto` follows the model profile);
 *   `padToMin` — a source below the floor of the model is padded up to that floor
 *                (`auto` follows the model profile).
 *
 * The content never changes its scale: the canvas grows around it, and the padding is cut off
 * the answer.
 * @param {{ model: string|null, size?: string|null, resolution?: string|null,
 *   sourceFrame?: {width: number, height: number}|null, div16?: string, padToMin?: string }} params
 * @returns {{ mode: 'direct'|'align'|'downscale', frame: string|null, requested: {width:number,height:number}|null,
 *   pad: { width: number, height: number }|null }}
 * @ai.hint pure
 */
export function planEdit({ model = null, size = null, resolution = null, sourceFrame = null,
    div16 = 'auto', padToMin = 'auto' } = {}) {
    const profile = imageModelProfile(model);
    const wantsGrid = div16 === 'always' || (div16 !== 'never' && profile.div16Padding);
    const wantsFloor = padToMin === 'always' || (padToMin !== 'never' && profile.padToMinPixels);
    const token = size ? String(size).trim() : (sourceFrame ? `${sourceFrame.width}x${sourceFrame.height}` : null);
    const base = alignmentPlan({ model, size: token, resolution });
    // Nano Banana accepts an image reference independently of its output shape. Never
    // pre-pad that reference, including when global grid/floor overrides are enabled, and
    // pass the frame through as it is: the caller's size, or the frame of the source when
    // the caller named none. A missing size would let the vendor fall back to its default 1K.
    if (NANO_BANANA.test(String(model ?? ''))) {
        const sourceToken = sourceFrame ? `${sourceFrame.width}x${sourceFrame.height}` : null;
        return {
            ...base,
            mode: 'direct',
            pad: null,
            frame: size ? String(size).trim() : sourceToken,
        };
    }

    if (base.requested) {
        // The canvas has to hold the frame of the request, the grid of the model and the floor
        // of the source at the same time: the content keeps its own scale in the corner of it.
        let canvas = base.pad;
        if (wantsGrid && (base.requested.width % 16 || base.requested.height % 16)) {
            const grid = alignToGrid(base.requested, model);
            if (grid) canvas = mergeFrames(canvas, grid);
        }
        if (wantsFloor && sourceFrame) {
            const floor = paddedSizeToMinPixels(`${sourceFrame.width}x${sourceFrame.height}`, model);
            if (floor) canvas = mergeFrames(canvas, { width: floor.width, height: floor.height });
        }
        // A canvas that already exists has to hold the frame of the request as well.
        if (canvas) {
            canvas = mergeFrames(canvas, { width: base.requested.width, height: base.requested.height });
            if (sameAspectImageSize(`${canvas.width}x${canvas.height}`, model) === null) {
                return {
                    mode: 'align',
                    frame: `${canvas.width}x${canvas.height}`,
                    requested: base.requested,
                    pad: canvas,
                };
            }
        }
        return base;
    }

    // No frame in the request: the frame of the source decides.
    if (sourceFrame) {
        const floor = wantsFloor ? paddedSizeToMinPixels(`${sourceFrame.width}x${sourceFrame.height}`, model) : null;
        const canvas = floor ?? (wantsGrid ? alignToGrid(sourceFrame, model) : null);
        if (canvas && (canvas.width > sourceFrame.width || canvas.height > sourceFrame.height)) {
            return {
                mode: 'align',
                frame: `${canvas.width}x${canvas.height}`,
                requested: null,
                pad: { width: canvas.width, height: canvas.height },
            };
        }
        return { mode: 'direct', frame: `${sourceFrame.width}x${sourceFrame.height}`, requested: null, pad: null };
    }

    return { mode: 'direct', frame: null, requested: null, pad: null };
}

/**
 * The bigger of two frames, side by side.
 * @param {{width: number, height: number}|null} a
 * @param {{width: number, height: number}|null} b
 * @returns {{width: number, height: number}|null}
 * @ai.hint pure
 */
export function mergeFrames(a, b) {
    if (!a) return b ? { ...b } : null;
    if (!b) return { ...a };
    return { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) };
}

/**
 * Create an API client for the configured backends.
 *
 * The client owns the transport: it knows the routes, the retries, the rotation between hosts
 * and the fallbacks. What a picture means is decided by the caller.
 * @param {{ config: object, env?: object, signal?: AbortSignal|null, onEvent?: Function|null,
 *   raster?: object|null, batch?: { mode?: 'off'|'submit'|'fetch', journal?: object|null,
 *     collectMs?: number, pollMs?: number, waitMs?: number, maxRequests?: number,
 *     minRequests?: number, window?: string, endpoint?: string|null }|null }} opts
 * @returns {Promise<object>}
 */
export async function createClient({ config, env = process.env, signal = null, onEvent = null, raster = null, batch = null } = {}) {
    const transport = createHttp({
        // **The error of the API belongs to the package**, and so does the name of the
        // program in the header: the transport of the house is one, the words are ours.
        ApiError,
        userAgent: 'ai-image (node)',
        idleTimeoutMs: Number.isSafeInteger(config?.timeoutMs) ? config.timeoutMs : 120_000,
        connectTimeoutMs: 30_000,
    });
    // The raw answers are archived in the diagnostics directory of the home, so an answer that
    // cannot be parsed can still be read afterwards.
    if (config?.image?.parser?.archive !== false && config?.home) {
        const configured = config.image.parser.archiveDir;
        const dir = configured ? path.resolve(config.home, configured) : diagnosticsDir(config.home);
        setImageDiagnostics({ dir });
    }
    const retries = Number.isSafeInteger(config?.limits?.retries)
        ? config.limits.retries
        : (Number.isSafeInteger(config?.retries) ? config.retries : defaults.retries);
    const announce = (event) => { try { onEvent?.(event); } catch { /* an observer never breaks a request */ } };
    const sizeHintMode = config?.image?.sizeHint ?? 'auto';
    const div16Mode = config?.image?.div16 ?? 'auto';
    const padToMinMode = config?.image?.padToMin ?? 'auto';

    /**
     * The pools of the hosts: one for the text route, one for the picture route.
     *
     * The pool remembers what every host said — no money, no key, no route, no model — so the
     * next request does not pay for the same refusal again. The host that answered is moved to
     * the front of its pool: the one that works is asked first.
     * @type {Map<string, object>}
     */
    const pools = new Map();

    /**
     * The pool of one route kind.
     * @param {'text'|'images'} kind
     * @returns {object}
     */
    function poolFor(kind) {
        if (!pools.has(kind)) {
            pools.set(kind, createBackendPool({
                backends: resolveBackends(config, { kind, env }),
            }));
        }
        return pools.get(kind);
    }

    // The batch route is two-phase: the requests go out in one run and the answers come in
    // another. The journal is what the two phases share.
    const batchMode = batch?.mode === 'submit' ? 'submit' : (batch?.mode === 'fetch' ? 'fetch' : 'off');
    const journal = batch?.journal ?? null;
    const batchOptions = {
        collectMs: Number.isSafeInteger(batch?.collectMs) ? batch.collectMs : 1500,
        pollMs: Number.isSafeInteger(batch?.pollMs) ? batch.pollMs : 5000,
        waitMs: Number.isSafeInteger(batch?.waitMs) ? batch.waitMs : 0,
        maxRequests: Number.isSafeInteger(batch?.maxRequests) ? batch.maxRequests : 64,
        minRequests: Number.isSafeInteger(batch?.minRequests) ? batch.minRequests : 1,
        window: typeof batch?.window === 'string' && batch.window.trim() ? batch.window.trim() : BATCH_WINDOW,
        endpoint: typeof batch?.endpoint === 'string' && batch.endpoint.trim() ? batch.endpoint.trim() : null,
    };
    /** The queue of the requests of a round; it is created when the first one arrives. */
    let batcher = null;

    /**
     * The local raster adapter: padding, cropping and scaling of the pictures.
     *
     * The client works without it (the local corrections are then skipped and reported), so a
     * build without the native engines still talks to the API.
     * @returns {Promise<object|null>}
     */
    async function rasterAdapter() {
        if (raster) return raster;
        try {
            const mod = await import('../image/raster.js');
            return await mod.getRaster({
                engine: config?.image?.rasterEngine ?? 'auto',
                magickPath: config?.image?.magickPath ?? null,
            });
        } catch {
            return null;
        }
    }

    /**
     * Build an ApiError out of a failed response.
     * @param {{ status: number, headers: object, body: AsyncGenerator<Buffer> }} res
     * @param {string|null} clientRequestId
     * @returns {Promise<ApiError>}
     * @ai.hint io
     */
    async function apiErrorFrom(res, clientRequestId) {
        const raw = await readBody(res.body, defaults.maxErrorBytes, { truncate: true }).catch(() => Buffer.alloc(0));
        const text = raw.toString('utf8').trim();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { parsed = null; }
        const err = isRecord(parsed) ? (parsed.error ?? parsed) : null;
        const details = isRecord(err) ? err : {};
        const fromBody = typeof err === 'string' ? err : textOf(details.message);
        const message = (fromBody || text).slice(0, 2000) || `HTTP ${res.status}`;
        return new ApiError(message, {
            code: 'API_ERROR',
            status: res.status,
            requestId: res.headers['x-request-id'] ?? null,
            clientRequestId,
            retryAfter: res.headers['retry-after'] ?? null,
            apiCode: details.code ?? null,
            apiType: details.type ?? null,
            param: details.param ?? null,
            retryable: RETRYABLE_STATUS.has(res.status),
        });
    }

    /**
     * Send one request to one backend, with the configured number of retries.
     * @param {object} backend
     * @param {string} path route relative to the base URL
     * @param {{ method?: string, body?: object, rawBody?: Buffer|string, contentType?: string,
     *   signal?: AbortSignal|null }} options
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function send(backend, path, {
        method = 'POST', body = null, rawBody = null, contentType = 'application/json',
        signal: callSignal = null,
    } = {}) {
        const root = normalizeBaseURL(backend.baseURL);
        const url = new URL(path, root);
        let attempt = 0;
        for (;;) {
            const clientRequestId = randomUUID();
            const headers = {
                Authorization: `Bearer ${backend.apiKey ?? ''}`,
                'X-Client-Request-Id': clientRequestId,
                ...backend.headers,
            };
            if (rawBody !== null) headers['Content-Type'] = contentType;
            else if (body !== null) headers['Content-Type'] = 'application/json';

            let res;
            try {
                res = await transport.request({
                    url,
                    method,
                    headers,
                    body: rawBody !== null ? rawBody : (body !== null ? JSON.stringify(body) : undefined),
                    signal: callSignal ?? signal,
                });
            } catch (error) {
                const wrapped = error instanceof ApiError
                    ? error
                    : new ApiError(`Network error: ${error.message}`, { code: 'NETWORK_ERROR', retryable: true, cause: error });
                if (wrapped.code === 'ABORTED' || error?.name === 'AbortError') throw wrapped;
                if (attempt < retries && wrapped.retryable !== false) {
                    const delay = retryDelayMs(attempt, null, null);
                    announce({ type: 'request.retry', attempt: attempt + 1, delayMs: delay, error: wrapped.message });
                    await sleep(delay);
                    attempt++;
                    continue;
                }
                throw wrapped;
            }

            if (res.status >= 400) {
                const error = await apiErrorFrom(res, clientRequestId);
                if (attempt < retries && RETRYABLE_STATUS.has(res.status)) {
                    const delay = retryDelayMs(attempt, error.retryAfter, res.status);
                    announce({ type: 'request.retry', attempt: attempt + 1, delayMs: delay, error: error.message });
                    await sleep(delay);
                    attempt++;
                    continue;
                }
                throw error;
            }

            return { res, backend, root };
        }
    }

    /**
     * Read a JSON answer.
     * @param {AsyncGenerator<Buffer>} body
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function readJson(body) {
        const raw = await readBody(body, defaults.maxResponseBytes);
        const text = raw.toString('utf8');
        if (!text.trim()) return {};
        try { return JSON.parse(text); } catch { return { raw: text }; }
    }

    /**
     * Call one route on one backend, without the rotation.
     * @param {object} backend
     * @param {string} path route relative to the base URL
     * @param {object} options
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function callBackend(backend, path, { method = 'POST', body = null, rawBody = null,
        contentType = 'application/json', signal: callSignal = null, model = null, raw = false } = {}) {
        announce({ type: 'request.start', backend: backend.baseURL, path, model });
        const { res } = await send(backend, path, { method, body, rawBody, contentType, signal: callSignal });
        // The file of the answers of a batch is not JSON: it is read as text.
        if (raw) {
            const bytes = await readBody(res.body, defaults.maxResponseBytes);
            return bytes.toString('utf8');
        }
        return readJson(res.body);
    }

    /**
     * Whether an answer is an EpicAI task rather than a finished picture.
     *
     * `/images/generations` waits for the picture for about a hundred seconds and answers
     * `202` with a task when it is still in progress; the picture is then taken from
     * `GET /tasks/{id}`.
     * @param {unknown} answer
     * @returns {boolean}
     * @ai.hint pure
     */
    function isEpicaiTaskAnswer(answer) {
        return Boolean(answer && typeof answer === 'object'
            && (answer.object === 'task'
                || (typeof answer.id === 'string' && answer.id.startsWith('task_'))));
    }

    /**
     * Wait for an EpicAI task and turn its output into the shape of an Images API answer.
     * @param {object} backend
     * @param {object} task
     * @param {{ signal?: AbortSignal|null }} [options]
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function resolveEpicaiTask(backend, task, { signal: callSignal = null } = {}) {
        let current = task;
        const deadline = Date.now() + Math.max(180_000, Number(config?.timeoutMs) || 0);
        const pending = new Set(['queued', 'in_progress', 'pending', 'starting']);
        while (pending.has(String(current?.status ?? '').toLowerCase())) {
            if (Date.now() > deadline) {
                throw new ApiError(`EpicAI task ${current.id ?? '?'} did not finish in time.`, {
                    code: 'TASK_TIMEOUT', status: 504, details: { taskId: current.id ?? null },
                });
            }
            await sleep(1500, undefined, callSignal ? { signal: callSignal } : undefined);
            current = await callBackend(backend, `tasks/${encodeURIComponent(current.id)}`, {
                method: 'GET', signal: callSignal,
            });
        }
        if (String(current?.status ?? '').toLowerCase() === 'failed') {
            const reason = current.error?.message ?? current.error?.reason ?? current.error?.code ?? 'the task failed';
            throw new ApiError(`EpicAI task ${current.id ?? '?'} failed: ${reason}`, {
                code: 'TASK_FAILED',
                status: 502,
                apiCode: current.error?.code ?? null,
                details: { taskId: current.id ?? null, error: current.error ?? null },
            });
        }
        const output = Array.isArray(current?.output) ? current.output : [];
        const rows = output
            .map((item) => (typeof item === 'string' ? { url: item } : item))
            .filter((item) => item && (typeof item.url === 'string' || typeof item.b64_json === 'string'))
            .map((item) => ({
                ...(typeof item.url === 'string' ? { url: item.url } : {}),
                ...(typeof item.b64_json === 'string' ? { b64_json: item.b64_json } : {}),
            }));
        if (!rows.length) {
            throw new ApiError(`EpicAI task ${current?.id ?? '?'} finished without a picture.`, {
                code: 'INVALID_RESPONSE', details: { taskId: current?.id ?? null, status: current?.status ?? null },
            });
        }
        return {
            created: current.created_at ?? Math.floor(Date.now() / 1000),
            data: rows,
            epicai: {
                task: current.id ?? null,
                price: current.price ?? null,
                expires_at: current.expires_at ?? null,
            },
        };
    }

    /**
     * Call a route, rotating over the backends of the kind.
     *
     * Every host is asked until one of them answers. The refusals are classified and remembered:
     * a host without money is not asked again, a host that does not know the model is not asked
     * that model again, and the reason of the whole rotation is the one a person can act on.
     * @param {string} path
     * @param {object} options
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function call(path, {
        method = 'POST', body = null, bodyFor = null, requestFor = null, rawBody = null, contentType = 'application/json',
        kind = 'text', model = null, signal: callSignal = null, supports = null, route = null,
    } = {}) {
        const pool = poolFor(kind);
        const routeName = route ?? supports ?? null;
        let chain = pool.candidates({ model, route: routeName });
        // A host of another protocol is not asked the OpenAI-shaped question: it answers a
        // question of its own, and the refusal would say nothing about the model.
        if (kind === 'images') {
            const foreign = chain.filter((backend) => isApimartEntry(backend));
            for (const backend of foreign) {
                announce({ type: 'request.skip', backend: backend.baseURL, reason: 'another protocol' });
            }
            chain = chain.filter((backend) => !isApimartEntry(backend));
        }
        if (supports) {
            const skipped = chain.filter((backend) => backend.supports?.[supports] === false);
            for (const backend of skipped) {
                announce({ type: 'request.skip', backend: backend.baseURL, reason: `no ${supports} route` });
            }
            chain = chain.filter((backend) => backend.supports?.[supports] !== false);
        }
        if (!chain.length) {
            // Every host of this pool is out of the game for this request.
            const remembered = pool.report().filter((item) => item.broke || item.unauthorized
                || (model && item.models.includes(model)) || (routeName && item.routes.includes(routeName)));
            throw new ApiError(
                `No host of the ${kind} route can serve this request${model ? ` (model ${model})` : ''}.`,
                { code: 'NO_BACKEND', details: { remembered } },
            );
        }
        const attempts = [];
        let lastError = null;
        for (const backend of chain) {
            try {
                const prepared = typeof requestFor === 'function' ? requestFor(backend) : null;
                const requestPath = prepared?.path ?? path;
                const requestMethod = prepared?.method ?? method;
                const chosen = prepared && 'body' in prepared
                    ? prepared.body
                    : (typeof bodyFor === 'function' ? bodyFor(backend) : body);
                const requestRawBody = prepared && 'rawBody' in prepared ? prepared.rawBody : rawBody;
                const requestContentType = prepared?.contentType ?? contentType;
                const requestBody = chosen && typeof chosen === 'object' && !Array.isArray(chosen)
                    && typeof chosen.model === 'string'
                    ? { ...chosen, model: modelForBackend(backend, chosen.model) }
                    : chosen;
                const requestModel = requestBody && typeof requestBody === 'object'
                    && typeof requestBody.model === 'string' ? requestBody.model : model;
                let answer = await callBackend(backend, requestPath, {
                    method: requestMethod, body: requestBody, rawBody: requestRawBody,
                    contentType: requestContentType, signal: callSignal, model: requestModel,
                });
                if (kind === 'images' && isEpicaiBackend(backend) && isEpicaiTaskAnswer(answer)) {
                    answer = await resolveEpicaiTask(backend, answer, { signal: callSignal });
                }
                // A gateway may answer 200 with a refusal in the body: that is a refusal of this
                // host, and the rotation goes on to the next one.
                const refusal = embeddedRefusal(answer, kind);
                if (refusal) throw refusal;
                // The host that answered is asked first from now on.
                pool.promote(backend);
                return answer;
            } catch (error) {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
                lastError = error;
                const failure = pool.note({ backend, model, route: routeName, error });
                attempts.push({
                    backend: backend.baseURL,
                    kind: failure.kind,
                    status: failure.status,
                    code: error?.code ?? null,
                    message: failure.message,
                });
                announce({
                    type: 'request.error',
                    backend: backend.baseURL,
                    status: failure.status,
                    error: failure.message,
                    kind: failure.kind,
                });
                if (failure.kind === 'no_credit') {
                    announce({
                        type: 'host.broke',
                        backend: backend.baseURL,
                        error: failure.message,
                    });
                }
            }
        }
        throw aggregateFailure(attempts, lastError);
    }

    /**
     * The hosts that serve the batch route.
     *
     * A host takes part in a batch only when the config says so: the flag `supports.batch` is
     * the promise of the host that it serves the route of the batch.
     * @returns {Array<object>}
     */
    function batchHosts() {
        return resolveBackends(config, { kind: 'text', env })
            .filter((backend) => backend.supports?.batch === true && backend.apiKey);
    }

    /**
     * The queue of the requests of a round.
     * @returns {object}
     */
    function ensureBatcher() {
        if (batcher) return batcher;
        batcher = createBatcher({
            collectMs: batchOptions.collectMs,
            maxRequests: batchOptions.maxRequests,
            minRequests: batchOptions.minRequests,
            announce,
            // A batch that did not work out is not the end of the run: the requests go the usual way.
            send: async (params) => await responsesCreate(params, { noBatch: true }),
            run: async (group) => await submitGroup(group),
        });
        return batcher;
    }

    /**
     * Submit one group of requests as a batch and remember it in the journal.
     *
     * The answers are not here yet — the host works on the batch in the background — so the run
     * is over: every request of the group is refused with the error that stops the run.
     * @param {Array<{ customId: string, model: string|null, body: object, hash: string|null }>} group
     * @returns {Promise<{ pending: true, batchId: string }>}
     * @ai.hint io
     */
    async function submitGroup(group) {
        const hosts = batchHosts();
        if (!hosts.length) {
            throw new ApiError('No host serves the batch route.', { code: 'NO_BACKEND' });
        }
        let lastError = null;
        for (const backend of hosts) {
            const endpoint = batchOptions.endpoint || batchEndpointFor(backend.baseURL);
            const channel = { call: (path, options = {}) => callBackend(backend, path, options) };
            const requests = group.map((item) => ({
                customId: item.customId,
                url: endpoint,
                body: item.body,
            }));
            try {
                const submitted = await submitBatch({
                    channel,
                    requests,
                    endpoint,
                    window: batchOptions.window,
                    signal,
                });
                for (const item of group) {
                    await journal?.rememberRequest(item.hash, { customId: item.customId, model: item.model });
                }
                await journal?.saveBatch({
                    id: submitted.id,
                    host: backend.baseURL,
                    endpoint,
                    status: submitted.status,
                    requests: group.map((item) => ({
                        customId: item.customId,
                        hash: item.hash,
                        model: item.model,
                    })),
                });
                announce({
                    type: 'batch.submit',
                    id: submitted.id,
                    host: backend.baseURL,
                    endpoint,
                    requests: group.length,
                    status: submitted.status,
                });
                return { pending: true, batchId: submitted.id };
            } catch (error) {
                lastError = error;
                announce({
                    type: 'request.error',
                    backend: backend.baseURL,
                    status: error?.status ?? null,
                    error: error?.message ?? String(error),
                });
            }
        }
        throw lastError ?? new ApiError('No host took the batch.', { code: 'NO_BACKEND' });
    }

    /**
     * The second phase of the batch: take the answers of the submitted batches into the journal.
     *
     * A batch that is not done yet is not an error: the run says so and stops, and the user runs
     * the fetch again when the host has finished the work.
     * @param {{ waitMs?: number|null }} [options]
     * @returns {Promise<{ ready: boolean, batches: Array<object> }>}
     * @ai.hint io
     */
    async function fetchBatches({ waitMs = null } = {}) {
        if (!journal) return { ready: true, batches: [] };
        const rows = await journal.listBatches();
        const pending = rows.filter((row) => !row.done);
        const report = [];
        for (const row of pending) {
            const backend = resolveBackends(config, { kind: 'text', env })
                .find((item) => item.baseURL === row.host);
            if (!backend || !backend.apiKey) {
                announce({ type: 'batch.missing', id: row.id, host: row.host });
                report.push({ id: row.id, ready: false, status: 'the host is not known' });
                continue;
            }
            const channel = { call: (path, options = {}) => callBackend(backend, path, options) };
            const result = await fetchBatch({
                channel,
                id: row.id,
                pollMs: batchOptions.pollMs,
                waitMs: waitMs ?? batchOptions.waitMs,
                signal,
                onPoll: (info) => announce({ type: 'batch.poll', ...info }),
            });
            if (!result.ready) {
                announce({ type: 'batch.pending', id: row.id, status: result.status });
                report.push({ id: row.id, ready: false, status: result.status });
                continue;
            }
            let answers = 0;
            for (const request of row.requests ?? []) {
                const answer = result.results.get(request.customId);
                if (!answer) {
                    await journal.writeError(request.hash, 'the batch has no answer for this request');
                    continue;
                }
                if (!answer.ok) {
                    await journal.writeError(request.hash, answer.error ?? 'the request failed in the batch');
                    continue;
                }
                await journal.writeJson(request.hash, answer.body);
                answers += 1;
            }
            await journal.updateBatch(row.id, {
                done: true,
                status: 'completed',
                fetchedAt: new Date().toISOString(),
            });
            announce({
                type: 'batch.fetched',
                id: row.id,
                host: row.host,
                requests: (row.requests ?? []).length,
                answers,
            });
            report.push({ id: row.id, ready: true, answers });
        }
        return { ready: report.every((item) => item.ready), batches: report };
    }

    /**
     * Download a picture the API answered with a URL.
     * @param {string} url
     * @param {AbortSignal|null} callSignal
     * @returns {Promise<Buffer>}
     * @ai.hint io
     */
    async function fetchImageBytes(url, callSignal) {
        const target = new URL(url);
        const res = await transport.request({
            url: target,
            method: 'GET',
            headers: { Accept: 'image/*' },
            signal: callSignal ?? signal,
        });
        if (res.status >= 400) throw await apiErrorFrom(res, null);
        const bytes = await readBody(res.body, defaults.maxResponseBytes);
        if (!bytes.length) throw new ApiError('The downloaded picture is empty.', { code: 'INVALID_RESPONSE' });
        return bytes;
    }

    /**
     * The base64 payloads of an answer, whatever route it came from.
     *
     * When the built-in readers find nothing, the answer is offered to the AI parser: the model
     * writes a script that walks the shape it sees and returns the payloads.
     * @param {object} result
     * @param {{ route: string, model?: string|null, signal?: AbortSignal|null }} meta
     * @returns {Promise<string[]>}
     * @ai.hint io
     */
    async function payloadList(result, { route, model = null, signal: callSignal = null }) {
        const failure = route === 'responses' ? responsesError(result, route) : imageErrorFromResult(result);
        if (failure) throw failure;
        let sources = route === 'responses'
            ? responsesImagePayloads(result).map((value) => ({ kind: 'b64', value }))
            : imageSources(result);
        if (!sources.length) {
            const salvaged = await salvage(result, { route, model, signal: callSignal });
            if (salvaged?.length) sources = salvaged;
        }
        if (!sources.length) {
            const keys = isRecord(result) ? Object.keys(result) : [];
            const rows = Array.isArray(result?.data) ? result.data : null;
            const rowKeys = rows?.[0] && isRecord(rows[0]) ? Object.keys(rows[0]) : [];
            throw new ApiError(
                `The answer of ${route} carries neither b64_json nor url (fields: ${keys.join(', ') || 'none'}; `
                + `data: ${rows ? `an array of ${rows.length}` : typeof result?.data}; `
                + `fields of the first result: ${rowKeys.join(', ') || 'none'}).`,
                {
                    code: 'INVALID_RESPONSE',
                    details: { responseKeys: keys, dataType: Array.isArray(result?.data) ? 'array' : typeof result?.data, dataCount: rows?.length ?? null, firstResultKeys: rowKeys },
                });
        }
        const out = [];
        for (const source of sources) {
            if (source.kind === 'b64') { out.push(source.value); continue; }
            out.push((await fetchImageBytes(source.value, callSignal)).toString('base64'));
        }
        return out;
    }

    /**
     * The second chance: the model writes a script that reads the picture out of an answer of an
     * unusual shape, and the script runs in a sandbox.
     *
     * The parser is opt-out (`image.parser.enabled`), and it needs a model: `image.parser.model`,
     * then `parserModel`, then the text model.
     * @param {object} result
     * @param {{ route: string, model?: string|null, signal?: AbortSignal|null }} meta
     * @returns {Promise<Array<{kind:'b64'|'url', value:string}>|null>}
     * @ai.hint io
     */
    async function salvage(result, { route, model = null, signal: callSignal = null }) {
        const parser = config?.image?.parser ?? {};
        if (parser.enabled === false) return null;
        const parserModel = parser.model || config?.parserModel || config?.model || null;
        if (!parserModel) return null;
        try {
            const { makeParserInvoke, parseImageResponseWithAI } = await import('./parser.js');
            return await parseImageResponseWithAI({
                result,
                route,
                model,
                invoke: makeParserInvoke(api),
                parserModel,
                root: parser.root ?? process.cwd(),
                signal: callSignal ?? signal,
                archive: parser.archive !== false,
                // The libraries the salvage script may reach, and how long it may run.
                libraries: parser.libraries ?? null,
                timeoutMs: Number.isSafeInteger(parser.timeoutMs) && parser.timeoutMs > 0
                    ? parser.timeoutMs
                    : null,
                onWarn: (message) => announce({ type: 'warning', message }),
                onArchive: (file) => announce({ type: 'diagnostics.archived', file }),
            });
        } catch (error) {
            if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
            announce({ type: 'warning', message: `Fallback parse failed (${error?.message ?? error}).` });
            return null;
        }
    }

    /**
     * Scale every payload to the frame the caller asked for.
     *
     * The alternative to the alignment path: a model that answers with a bigger frame than the
     * request named is scaled down to it, with the aspect ratio kept. A payload that is already
     * at or under the target is left alone.
     *
     * `fit` says how the picture takes the frame:
     *
     *   - `cover`   — the frame is filled and the overflow is cut away;
     *   - `contain` — the whole picture is inside the frame and the rest stays empty;
     *   - `fill`    — the picture is scaled to the frame exactly, both sides.
     *
     * `fill` is the one a provider of another protocol needs: the answer has to take the
     * frame of the source exactly, with no empty margins and nothing cut away. The
     * proportions may move a little — the frame of the source is the law.
     * @param {string[]} payloads
     * @param {string|null|undefined} target
     * @param {object|null} adapter
     * @param {'cover'|'contain'|'fill'} [fit]
     * @returns {Promise<string[]>}
     * @ai.hint io
     */
    async function fitPayloads(payloads, target, adapter, fit = 'cover') {
        const frame = parseImageSize(String(target ?? '').trim());
        if (!frame || !adapter?.fitToFrame) return payloads;
        const out = [];
        for (const payload of payloads) {
            const bytes = Buffer.from(payload, 'base64');
            const got = readImageSizeSafe(bytes);
            const exact = got && got.width === frame.width && got.height === frame.height;
            if (exact) { out.push(payload); continue; }
            // `fill` is exact in both directions: the picture takes the frame whatever it is.
            if (fit !== 'fill' && got && got.width <= frame.width && got.height <= frame.height) {
                out.push(payload);
                continue;
            }
            const resized = await adapter.fitToFrame({ bytes, width: frame.width, height: frame.height, fit }).catch(() => null);
            out.push(resized ? resized.toString('base64') : payload);
        }
        return out;
    }

    /**
     * Put every payload back on the frame of the source it was made from.
     *
     * A model that draws the picture itself (the Nano Banana of Google) answers in a frame of
     * its own: the shape and the tier it was asked for, not the frame of the source. The
     * answer is therefore put back on the frame of the source — **by its width**, so the
     * subject keeps the place it had — and the rest of the frame stays empty.
     *
     * The alpha of the model survives the way: the answer is a PNG, and the transparency of
     * the cut-out is what the caller asked for.
     * @param {string[]} payloads
     * @param {{ width: number, height: number }|null} target the frame of the source
     * @param {object|null} adapter
     * @returns {Promise<string[]>}
     * @ai.hint io
     */
    async function placePayloads(payloads, target, adapter) {
        if (!target?.width || !target?.height || !adapter?.placeOnFrame) return payloads;
        const out = [];
        for (const payload of payloads) {
            const bytes = Buffer.from(payload, 'base64');
            const got = readImageSizeSafe(bytes);
            if (got && got.width === target.width && got.height === target.height) {
                out.push(payload);
                continue;
            }
            const placed = await adapter.placeOnFrame({
                bytes, width: target.width, height: target.height,
            }).catch(() => null);
            out.push(placed ? placed.toString('base64') : payload);
        }
        return out;
    }

    /**
     * Fit every payload inside an exact frame, keeping the whole picture.
     *
     * EpicAI only takes a shape from its menu and a tier, so a pixel frame of the caller is
     * snapped before the request and the answer comes back in the snapped shape. The answer is
     * put inside the frame of the source with transparent margins: nothing is cut away and the
     * picture keeps the exact dimensions of the source.
     * @param {string[]} payloads
     * @param {{ width: number, height: number }|null} target
     * @param {object|null} adapter
     * @returns {Promise<string[]>}
     * @ai.hint io
     */
    async function containPayloads(payloads, target, adapter) {
        if (!target?.width || !target?.height || !adapter?.fitToFrame) return payloads;
        const out = [];
        for (const payload of payloads) {
            const bytes = Buffer.from(payload, 'base64');
            const got = readImageSizeSafe(bytes);
            if (got && got.width === target.width && got.height === target.height) {
                out.push(payload);
                continue;
            }
            const resized = await adapter.fitToFrame({
                bytes, width: target.width, height: target.height, fit: 'contain',
            }).catch(() => null);
            out.push(resized ? resized.toString('base64') : payload);
        }
        return out;
    }

    /**
     * Cut the padding off every payload.
     *
     * The zone is cut by its share of the answer: a model that answers with a frame of its own
     * still put the content where the padding put it, so the share of the canvas is the way back
     * to the content.
     * @param {string[]} payloads
     * @param {{ width: number, height: number, originalWidth: number, originalHeight: number }} padding
     * @param {object|null} adapter
     * @returns {Promise<string[]>}
     * @ai.hint io
     */
    async function cropPayloads(payloads, padding, adapter) {
        if (!adapter?.removeImagePadding) return payloads;
        const out = [];
        for (const payload of payloads) {
            const bytes = Buffer.from(payload, 'base64');
            const cut = await adapter.removeImagePadding({ bytes, ...padding, normalized: true }).catch(() => null);
            out.push(cut ? cut.toString('base64') : payload);
        }
        return out;
    }

    /**
     * The frame of a source, read from the bytes themselves.
     * @param {Buffer} bytes
     * @returns {{width: number, height: number}|null}
     * @ai.hint pure
     */
    function readImageSizeSafe(bytes) {
        try {
            return readImageSize(bytes);
        } catch {
            return null;
        }
    }

    /**
     * The model of a request: the explicit one, then the model of the purpose, then the model
     * of the configuration.
     * @param {{ model?: string|null, purpose?: string|null }} params
     * @returns {string|null}
     * @ai.hint pure
     */
    function resolveModel({ model = null, purpose = null }) {
        if (model) return model;
        const routed = resolvePurposeModel(config, purpose);
        if (routed) return routed;
        return config?.imageModel ?? config?.model ?? null;
    }

    /**
     * The chain of the models of a request: the model of the request first, then its fallbacks,
     * then the model of its redirect.
     *
     * The fallback answers a refusal of the model itself (a host that does not know it, a cap of
     * the day); the redirect is where the work goes when the model cannot do it or the operation
     * failed (the Nano Banana of Google → the Sunburst of OpenAI). Both live in the same chain:
     * a failure of the first model asks the next one of the chain.
     * @param {string|null} model
     * @returns {string[]}
     * @ai.hint pure
     */
    function modelChain(model) {
        const chain = fallbackChain(config, model);
        for (const target of redirectChain(config, model)) {
            if (!chain.includes(target)) chain.push(target);
        }
        return chain.length ? chain : (model ? [model] : []);
    }

    /**
     * Tell the run that the request is answered by another model.
     * @param {{ from: string|null, to: string|null, error: unknown, kind: string }} change
     * @returns {void}
     * @ai.hint pure
     */
    function announceRedirect({ from, to, error, kind }) {
        announce({
            type: 'model.fallback',
            from,
            to,
            reason: kind,
            error: error?.message ?? String(error ?? ''),
        });
    }

    /**
     * The Responses API with the built-in picture tool — the fallback route of a host that does
     * not know `/images/generations`.
     *
     * The source pictures of an edit travel with the request as data URIs: a host that has no
     * edit route still gets the picture it has to change, not only the words about it.
     * @param {{ model: string, prompt: string, size?: string|null, format?: string|null,
     *   background?: string|null, references?: string[], signal?: AbortSignal|null }} params
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function responsesImage({ model, prompt, size = null, format = null, background = null,
        references = [], signal: callSignal = null }) {
        const input = references.length
            ? [
                { type: 'input_text', text: String(prompt ?? '') },
                ...references.map((url) => ({ type: 'input_image', image_url: url })),
            ]
            : prompt;
        const body = buildResponsesBody({
            model,
            input,
            tools: [imageGenerationTool({ format, size, background })],
            toolChoice: { type: 'image_generation' },
        });
        // A host of another protocol does not serve the Responses route: it answers a
        // question of its own, and the refusal would say nothing about the model.
        const foreign = poolFor('text').all().filter((backend) => isApimartEntry(backend));
        if (foreign.length) {
            announce({ type: 'transport.fallback', reason: 'the host of another protocol cannot serve this route' });
            throw new ApiError('No host of the Responses route can serve this picture.', {
                code: 'NO_BACKEND',
                details: { skipped: foreign.map((backend) => backend.baseURL) },
            });
        }
        announce({ type: 'transport.fallback', reason: 'the host has no images route; the request goes to the Responses API' });
        return await call('responses', {
            method: 'POST', body, kind: 'text', model, signal: callSignal,
            supports: 'responses', route: 'image-generation',
        });
    }

    /**
     * Ask APIMart for the native SVG document of Nano Banana 3.
     *
     * The official model takes `task: "svg"` and the Ext model takes
     * `generation_type: "svg_layering"`; both answer an asynchronous task whose result carries
     * the editable multi-layer SVG and a PNG preview. The preview is dropped: the caller keeps
     * the SVG document.
     * @param {{ model: string, prompt?: string, frame?: string|null, references?: string[],
     *   signal?: AbortSignal|null }} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }|null>}
     * @ai.hint io
     */
    async function apimartSvgOnce({ model, prompt = '', frame = null, references = [], signal: callSignal = null }) {
        const hosts = apimartHosts().filter((host) => host.apiKey && apimartModel(model));
        if (!hosts.length) return null;
        const name = apimartModel(model);
        let lastError = null;
        for (const backend of hosts) {
            try {
                const body = apimartSvgBody({
                    model: name,
                    prompt,
                    images: Array.isArray(references) ? references : [],
                    size: frame,
                });
                const request = async (params) => await transport.request(params);
                const submitted = await submitApimartTask({
                    request,
                    baseURL: backend.baseURL,
                    apiKey: backend.apiKey ?? '',
                    body,
                    signal: callSignal,
                });
                announce({ type: 'request.task', backend: backend.baseURL, task: submitted.taskId, model: name });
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
                let links = Array.isArray(finished.svgUrls) && finished.svgUrls.length
                    ? finished.svgUrls
                    : finished.urls;
                const svgOnly = links.filter(isSvgLink);
                if (svgOnly.length) {
                    links = svgOnly;
                } else if (Array.isArray(finished.previewUrls) && finished.previewUrls.length) {
                    const previews = new Set(finished.previewUrls);
                    const withoutPreview = links.filter((link) => !previews.has(link));
                    if (withoutPreview.length) links = withoutPreview;
                }
                if (!links.length) {
                    throw new ApiError(`APIMart: the task ${submitted.taskId} carries no SVG document.`, {
                        code: 'INVALID_RESPONSE',
                        details: { taskId: submitted.taskId },
                    });
                }
                const payloads = [];
                for (const link of links) {
                    const bytes = await fetchImageBytes(link, callSignal);
                    payloads.push(bytes.toString('base64'));
                }
                const documents = svgPayloads(payloads);
                if (!documents.length) {
                    throw new ApiError('The SVG task of APIMart answered without an SVG document.', {
                        code: 'INVALID_RESPONSE',
                    });
                }
                return { payloads: documents, route: 'apimart', raw: finished.raw };
            } catch (error) {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
                lastError = error;
                announce({ type: 'request.error', backend: backend.baseURL, error: error?.message ?? String(error) });
            }
        }
        if (lastError) throw lastError;
        return null;
    }

    /**
     * Ask Nano Banana 3 for an SVG document through the SVG task of the images route.
     *
     * The image route has the dedicated SVG mode of the model: RouterAI names it `task: "svg"`
     * and passes the source pictures in `input_references`, while EpicAI names them
     * `task_type: "svg"` and `images`. APIMart has its own native SVG task (`task: "svg"` for the
     * official model, `generation_type: "svg_layering"` for Ext) answered as an asynchronous
     * task. The answer is the editable multi-layer document (the PNG preview next to it is not
     * kept). A host without the SVG task — or a host that refuses the field by name — is asked
     * through the text route.
     * @param {{ model: string, prompt: string, frame?: string|null, references?: string[],
     *   signal?: AbortSignal|null }} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }>}
     * @ai.hint io
     */
    async function svgImageOnce({ model, prompt = '', frame = null, references = [], signal: callSignal = null }) {
        let openAiError = null;
        if (openAiImageHosts({ model }).length) {
            try {
                const answer = await call('images/generations', {
                    method: 'POST',
                    body: null,
                    bodyFor: (backend) => svgTaskBody({ model, prompt, size: frame, references, backend }),
                    kind: 'images', model, signal: callSignal, supports: 'images', route: 'image-svg',
                });
                const failure = imageErrorFromResult(answer);
                if (failure) throw failure;
                const payloads = await payloadList(answer, {
                    route: 'images/generations', model, signal: callSignal,
                });
                const documents = svgPayloads(payloads);
                if (!documents.length) {
                    throw new ApiError('The SVG task of the images route answered without an SVG document.', {
                        code: 'INVALID_RESPONSE',
                    });
                }
                return { payloads: documents, route: 'images/generations', raw: answer };
            } catch (error) {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
                openAiError = error;
                const fallbackable = isRouteUnsupported(error)
                    || isSvgTaskFieldRefusal(error)
                    || isModelLimited(error)
                    || isModelUnknown(error)
                    || error?.code === 'NO_BACKEND';
                if (!fallbackable) throw error;
            }
        }
        // The provider of another protocol serves the native SVG task of Nano Banana 3:
        // official `task: "svg"`, Ext `generation_type: "svg_layering"`.
        if (/(?:^|\/)(?:gemini-)?nano-banana-3/i.test(String(model ?? ''))) {
            const rescued = await apimartSvgOnce({
                model, prompt, frame, references, signal: callSignal,
            }).catch((error) => {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
                announce({ type: 'request.error', error: error?.message ?? String(error), route: 'apimart-svg' });
                return null;
            });
            if (rescued) return rescued;
        }
        if (openAiError) {
            if (!isRouteUnsupported(openAiError) && !isSvgTaskFieldRefusal(openAiError)) throw openAiError;
            announce({
                type: 'transport.fallback',
                reason: 'the images route has no SVG task; the document is asked through the text route',
            });
        }
        return await svgTextOnce({ model, prompt, frame, references, signal: callSignal });
    }

    /**
     * Ask Nano Banana 3 for an SVG document through the text route (Responses API).
     *
     * The Nano Banana family does not take the gpt-image `output_format: svg` pair: it
     * writes an editable SVG document as text when the prompt asks for one. The source
     * pictures of an edit travel as `input_image` parts, and the answer is the text that
     * carries the `<svg>` markup. A host without the Responses route is asked through
     * Chat Completions with `modalities: ['text']`.
     * @param {{ model: string, prompt: string, frame?: string|null, references?: string[],
     *   signal?: AbortSignal|null }} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }>}
     * @ai.hint io
     */
    async function svgTextOnce({ model, prompt = '', frame = null, references = [], signal: callSignal = null }) {
        const askedFrame = /^\d+\s*x\s*\d+$/i.test(String(frame ?? '').trim())
            ? String(frame).trim().replace(/\s+/g, '')
            : null;
        const parts = [String(prompt ?? '').trim()];
        if (askedFrame) {
            const [width, height] = askedFrame.split('x');
            parts.push(`The SVG document must have width="${width}" height="${height}" and a viewBox="0 0 ${width} ${height}".`);
        }
        const textPrompt = parts.filter(Boolean).join('\n\n');
        const input = references.length
            ? [{
                role: 'user',
                content: [
                    { type: 'input_text', text: textPrompt },
                    ...references.map((url) => ({ type: 'input_image', image_url: url })),
                ],
            }]
            : textPrompt;
        const body = buildResponsesBody({
            model,
            instructions: SVG_TEXT_INSTRUCTIONS,
            input,
            store: false,
        });
        try {
            const answer = await call('responses', {
                method: 'POST', body, kind: 'text', model, signal: callSignal,
                supports: 'responses', route: 'image-svg',
            });
            const failure = responsesError(answer, 'responses');
            if (failure) throw failure;
            const text = responsesOutputText(answer)
                || (typeof answer?.output_text === 'string' ? answer.output_text : '');
            const svg = extractSvgDocument(text);
            if (!svg) {
                throw new ApiError('The text answer of the model carries no SVG document.', { code: 'INVALID_RESPONSE' });
            }
            return { payloads: [Buffer.from(svg, 'utf8').toString('base64')], route: 'responses', raw: answer };
        } catch (error) {
            if (!isRouteUnsupported(error)) throw error;
            const content = references.length
                ? [
                    { type: 'text', text: textPrompt },
                    ...references.map((url) => ({ type: 'image_url', image_url: { url } })),
                ]
                : textPrompt;
            const chatBody = {
                model,
                messages: [{ role: 'user', content }],
                modalities: ['text'],
            };
            const answer = await call('chat/completions', {
                method: 'POST', body: chatBody, kind: 'text', model, signal: callSignal,
                route: 'image-svg-chat',
            });
            const failure = responsesError(answer, 'chat/completions');
            if (failure) throw failure;
            const message = answer?.choices?.[0]?.message ?? {};
            const text = typeof message.content === 'string'
                ? message.content
                : (Array.isArray(message.content)
                    ? message.content.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('')
                    : '');
            let svg = extractSvgDocument(text);
            if (!svg && Array.isArray(message.images)) {
                for (const image of message.images) {
                    const url = image?.image_url?.url ?? image?.url ?? (typeof image === 'string' ? image : null);
                    if (typeof url === 'string' && /^data:image\/svg\+xml/i.test(url)) {
                        svg = extractSvgDocument(url);
                        if (svg) break;
                    }
                }
            }
            if (!svg) {
                throw new ApiError('The chat answer of the model carries no SVG document.', { code: 'INVALID_RESPONSE' });
            }
            return { payloads: [Buffer.from(svg, 'utf8').toString('base64')], route: 'chat/completions', raw: answer };
        }
    }

    /**
     * Generate a picture: one attempt of one model.
     * @param {object} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }>}
     * @ai.hint io
     */
    async function generateOnce({ model, prompt, size, quality, n, format, background, references, resolution,
        seed, compression, frameCount, frameDurationMs, mask, signal: callSignal }) {
        // The Nano Banana family draws an SVG document through the native SVG task (or the
        // text route where the task is missing), not with the pictures route of the gpt-image
        // family (`output_format: svg` + `svg.model`).
        if (isSvgRequest({ model, format }) && NANO_BANANA.test(String(model ?? ''))) {
            const asked = String(size ?? '').trim();
            const frame = /^\d+\s*x\s*\d+$/i.test(asked) || /^\d+\s*:\s*\d+$/.test(asked)
                ? asked.replace(/\s+/g, '')
                : null;
            return await svgImageOnce({ model, prompt, frame, references, signal: callSignal });
        }
        const body = generationBody({
            model, prompt, size, quality, n, format, background, references, resolution, sizeHint: sizeHintMode,
            seed, compression, frameCount, frameDurationMs, mask,
        });
        // A host that was asked before and did not serve the route is not asked again: the
        // request goes to the Responses API right away. The hosts of another protocol are
        // not asked at all — they answer a question of their own.
        const imageHosts = openAiImageHosts({ model });
        if (imageHosts.length) {
            try {
                const result = await call('images/generations', {
                    method: 'POST', body, kind: 'images', model, signal: callSignal, supports: 'images',
                    bodyFor: (backend) => imageBodyForBackend(backend, body, { references, mask }).body,
                });
                const failure = imageErrorFromResult(result);
                if (failure) throw failure;
                return { payloads: await payloadList(result, { route: 'images/generations', model, signal: callSignal }), route: 'images/generations', raw: result };
            } catch (error) {
                if (!isRouteUnsupported(error)) throw error;
            }
        }
        const answer = await responsesImage({ model, prompt, size, format, background, references, signal: callSignal });
        return { payloads: await payloadList(answer, { route: 'responses', model, signal: callSignal }), route: 'responses', raw: answer };
    }

    /**
     * Edit a picture: one attempt of one model.
     *
     * The mask travels as its own file of the multipart request: the field `mask` names the area
     * of the source that is repainted, the transparent pixels of the PNG mark it.
     * @param {object} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }>}
     * @ai.hint io
     */
    async function editOnce({ model, prompt, fields, files, mask = null, signal: callSignal }) {
        const references = files.map((file) => `data:${file.mime || 'image/png'};base64,${Buffer.from(file.bytes).toString('base64')}`);
        let frameAdapted = false;
        let usedRoute = 'images/edits';
        const imageHosts = openAiImageHosts({ model });
        if (imageHosts.length) {
            try {
                const result = await call('images/edits', {
                    method: 'POST', kind: 'images', model, signal: callSignal, supports: 'images',
                    requestFor: (backend) => {
                        if (isEpicaiBackend(backend)) {
                            // EpicAI has no /images/edits route: the edit travels as a
                            // generation whose source pictures are the `images` references.
                            const adapted = imageBodyForBackend(backend, fields, { references });
                            frameAdapted = adapted.frameAdapted;
                            usedRoute = 'images/generations';
                            return {
                                path: 'images/generations',
                                method: 'POST',
                                body: adapted.body,
                                rawBody: null,
                                contentType: 'application/json',
                            };
                        }
                        frameAdapted = false;
                        usedRoute = 'images/edits';
                        const form = encodeMultipart({
                            fields: { ...fields, model: modelForBackend(backend, fields.model) },
                            files: [
                                ...files.map((file) => ({ ...file, field: 'image' })),
                                ...(mask ? [{ ...mask, field: 'mask' }] : []),
                            ],
                        });
                        return {
                            path: 'images/edits',
                            method: 'POST',
                            body: null,
                            rawBody: form.body,
                            contentType: form.contentType,
                        };
                    },
                });
                const failure = imageErrorFromResult(result);
                if (failure) throw failure;
                return {
                    payloads: await payloadList(result, { route: usedRoute, model, signal: callSignal }),
                    route: usedRoute,
                    raw: result,
                    frameAdapted,
                };
            } catch (error) {
                if (!isRouteUnsupported(error)) throw error;
            }
        }
        // A host without the edit route gets the edit as a generation with the source as a
        // reference: the picture travels as a data URI inside the request.
        const answer = await responsesImage({
            model, prompt, size: fields.size ?? null, format: fields[imageFormatField(model)] ?? null,
            background: fields.background ?? null, references, signal: callSignal,
        });
        return { payloads: await payloadList(answer, { route: 'responses', model, signal: callSignal }), route: 'responses', raw: answer };
    }

    /**
     * The hosts of APIMart: the ones of the picture pool that speak its protocol.
     *
     * APIMart is a different provider, not another route of the same one: it has its own
     * protocol (a task instead of an answer), so it lives in its own pool and is asked only
     * when the OpenAI-shaped hosts cannot serve the model.
     *
     * The pool of the host is not asked about the model here: the model is the very one that
     * the OpenAI-shaped hosts have refused, and the memory of the pool is about them.
     * @returns {Array<object>}
     */
    function apimartHosts() {
        const hosts = [];
        const seen = new Set();
        for (const entry of poolFor('images').all()) {
            if (!isApimartEntry(entry)) continue;
            const key = String(entry.baseURL).replace(/\/+$/, '');
            if (seen.has(key)) continue;
            seen.add(key);
            hosts.push(entry);
        }
        return hosts;
    }

    /**
     * The hosts of the picture pool that speak the OpenAI-shaped protocol.
     *
     * The hosts of another kind are left out: a provider with its own protocol answers
     * another way, and a request sent to it the OpenAI way would be refused for a reason
     * that has nothing to do with the model.
     * @param {{ model?: string|null }} [options]
     * @returns {Array<object>}
     */
    function openAiImageHosts({ model = null } = {}) {
        return poolFor('images')
            .candidates({ model, route: 'images' })
            .filter((host) => !isApimartEntry(host));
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
    async function generateViaApimart({ model, prompt, size, resolution, background, format,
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
     * Both routes receive the same prepared source and prompt. Output cropping belongs
     * to images.edit(), not to the provider transport.
     *
     * The provider is asked more than once: the model is not repeatable, and one of the
     * answers is usually the edit while the others redraw the picture. The answers are
     * measured against the source, and the one that kept the most of it wins.
     * @param {{ model: string, prompt: string, files: object[],
     *   resolution?: string|null, background?: string|null, format?: string|null,
     *   vector?: boolean, attemptCount?: number, signal?: AbortSignal|null }} params
     * @returns {Promise<{ payloads: string[], route: string, raw: object }|null>}
     * @ai.hint io
     */
    async function editViaApimart({ model, prompt, files, resolution, background, format,
        vector = false, attemptCount = 1, signal: callSignal = null }) {
        if (vector) return null;
        const hosts = apimartHosts().filter((host) => host.apiKey && apimartModel(model));
        if (!hosts.length) return null;
        const images = files.map((file) => `data:${file.mime || 'image/png'};base64,${Buffer.from(file.bytes).toString('base64')}`);
        const engine = config?.image?.rasterEngine ?? 'auto';
        const rounds = Number.isSafeInteger(attemptCount) && attemptCount > 0 ? Math.min(attemptCount, 4) : 1;
        const source = files[0]?.bytes ? Buffer.from(files[0].bytes) : null;
        const frame = source ? readImageSizeSafe(source) : null;
        let lastError = null;
        for (const backend of hosts) {
            const answers = [];
            try {
                for (let round = 0; round < rounds; round += 1) {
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
            const best = source && answers.length > 1
                ? await chooseBestAnswer({ source, answers, engine }).catch(() => null)
                : null;
            const payloads = best && answers.includes(best.payload) ? [best.payload] : answers;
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
    async function apimartOnce({ model, prompt, images, size, resolution, frame, background, outputFormat,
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

    /**
     * One request of the Responses API: the journal, the queue of the batch, the hosts.
     *
     * The journal comes first: an answer that was paid for already is never paid for twice.
     * Then the queue: in the submit phase the request waits for the other requests of the round
     * and goes out as one batch. And only then the hosts, one after another, with the chain of
     * the models behind them.
     * @param {object} params
     * @param {{ noBatch?: boolean }} [options]
     * @returns {Promise<object>}
     * @ai.hint io
     */
    async function responsesCreate({
        model = null, instructions = null, input = null, tools = null, toolChoice = null,
        store = false, text = null, signal: callSignal = null, batchable = false,
        effort = null, summary = null,
    } = {}, { noBatch = false } = {}) {
        const wanted = model ?? config?.model ?? null;
        const chain = modelChain(wanted);
        const candidates = chain.length ? chain : (wanted ? [wanted] : []);
        let lastError = null;
        for (const [index, candidate] of candidates.entries()) {
            // The effort of the request is pulled down to what the model really takes: a model
            // with a lower ceiling refuses the level above it.
            const level = snapEffort(
                effort ?? config?.reasoning?.effort ?? null,
                textModelProfile(candidate),
            );
            const body = buildResponsesBody({
                model: candidate, instructions, input, tools,
                toolChoice: tools?.length ? (toolChoice ?? 'auto') : toolChoice,
                store, text,
                effort: level,
                summary: summary ?? config?.reasoning?.summary ?? null,
                // The gateway switches (RouterAI): the reasoning text of the answer and the
                // strict JSON schema. A host that refuses one drops it by name in `call`.
                includeReasoning: config?.includeReasoning ?? true,
                structuredOutputs: config?.structuredOutputs ?? true,
                parallelToolCalls: tools?.length ? (config?.parallelToolCalls ?? true) : null,
            });
            // The name of the request is the hash of its body: the same question always has the
            // same name, in this run and in the next one.
            const hash = journal ? journal.hash(body) : null;
            if (hash) {
                const cached = await journal.read(hash);
                if (cached) {
                    if (cached.kind === 'error') {
                        throw new ApiError(cached.value, {
                            code: 'BATCH_REQUEST_FAILED',
                            details: { hash },
                        });
                    }
                    announce({ type: 'journal.hit', hash });
                    return cached.value;
                }
            }
            // The queue of the batch is only used in the first phase: the second phase takes the
            // answers of the submitted batches out of the journal, and a request that is not
            // there goes the usual way — a second batch would only cost more.
            if (batchMode === 'submit' && batchable && !noBatch && index === 0) {
                return await ensureBatcher().add({
                    customId: hash ?? null,
                    model: candidate,
                    body,
                    hash,
                    params: {
                        model: candidate, instructions, input, tools, toolChoice, store, text,
                        effort, summary,
                        signal: callSignal,
                    },
                });
            }
            try {
                const answer = await call('responses', {
                    method: 'POST', body, kind: 'text', model: candidate,
                    signal: callSignal, supports: 'responses',
                });
                const failure = responsesError(answer, 'responses');
                if (failure) throw failure;
                if (hash) await journal.writeJson(hash, answer);
                return answer;
            } catch (error) {
                if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
                lastError = error;
                // Only a host that does not know the model asks for the next one.
                if (!isModelUnknown(error)) throw error;
                const next = candidates[index + 1] ?? null;
                announce({
                    type: 'model.fallback',
                    from: candidate,
                    to: next,
                    error: error?.message ?? String(error),
                });
            }
        }
        throw lastError ?? new ApiError('No model answered the request.', { code: 'NO_MODEL' });
    }

    const api = {
        /**
         * The Responses API: the text route of the CLI and the picture fallback route.
         */
        responses: {
            /**
             * The chain of the models of a text request: the asked model first, then its
             * fallbacks. A host that does not know the model asks for the next one — the same
             * way the picture route does.
             *
             * The request goes to the batch queue when the batch route is on and the request is
             * marked as batchable: the parser, which has to have its answer right now, is not.
             * @param {{ model?: string|null, instructions?: string|null, input?: unknown, tools?: object[]|null,
             *   toolChoice?: unknown, store?: boolean, text?: object|null, signal?: AbortSignal|null,
             *   batchable?: boolean, effort?: string|null, summary?: string|null }} params
             * @returns {Promise<object>}
             */
            async create({ model = null, instructions = null, input = null, tools = null, toolChoice = null,
                store = false, text = null, signal: callSignal = null, batchable = false,
                effort = null, summary = null } = {}) {
                return await responsesCreate({
                    model, instructions, input, tools, toolChoice, store, text,
                    signal: callSignal, batchable, effort, summary,
                });
            },
            /**
             * The text of an answer of the Responses API.
             * @param {object} answer
             * @returns {string}
             */
            text: responsesOutputText,
        },

        /**
         * The pictures API.
         */
        images: {
            /**
             * Generate a picture.
             *
             * A model that takes one picture per request (seedream, riverflow) is asked as many
             * times as the caller wants pictures: the count of the request is cut into the pieces
             * the model accepts, and the answers are put together.
             * @param {{ model?: string|null, purpose?: string|null, prompt: string, size?: string|null,
             *   quality?: string|null, n?: number|null, format?: string|null, background?: string|null,
              *   references?: string[]|null, referenceFiles?: object[]|null,
              *   resolution?: string|null, seed?: number|null,
             *   compression?: number|null, frameCount?: number|null, frameDurationMs?: number|null,
             *   mask?: string|null, signal?: AbortSignal|null }} params
             * @returns {Promise<{ images: Array<{bytes: Buffer, mime: string}>, payloads: string[], model: string, route: string }>}
             */
            async generate({
                model = null, purpose = null, prompt, size = null, quality = null, n = null, format = null,
                background = null, references = null, referenceFiles = null, resolution = null, seed = null, compression = null,
                frameCount = null, frameDurationMs = null, mask = null, signal: callSignal = null,
            } = {}) {
                const wantedModel = resolveModel({ model, purpose });
                if (!wantedModel) throw new ApiError('No image model is configured.', { code: 'NO_MODEL' });
                // A vector request is redirected to the model that draws documents when the model
                // asked for cannot (the Nano Banana of Google, the seedream, the riverflow).
                const requestedSvg = isSvgRequest({ model: wantedModel, format });
                const usedModel = requestedSvg ? vectorModelForRequest(config, wantedModel) : wantedModel;
                if (usedModel !== wantedModel) {
                    announceRedirect({ from: wantedModel, to: usedModel, error: null, kind: 'vector' });
                }
                // The quality of the request: the caller's value, then the configured one, then the
                // quality of the model itself. A model that knows no such field gets nothing.
                const level = qualityOf(quality, config);
                const profile = imageModelProfile(usedModel);
                const vector = isSvgRequest({ model: usedModel, format });
                // How many pictures the caller wants, and how many of them one request may carry.
                // The text route of Nano Banana draws one SVG document per call.
                const wanted = Number.isSafeInteger(n) && n > 0 ? n : 1;
                const perCall = Math.max(1, vector && NANO_BANANA.test(String(usedModel ?? ''))
                    ? 1
                    : (profile.maxImages ?? 1));
                const calls = Math.ceil(wanted / perCall);
                const generationReferences = [
                    ...(Array.isArray(references) ? references : []),
                    ...(Array.isArray(referenceFiles) ? referenceFiles.map((file) => (
                        `data:${file.mime || 'image/png'};base64,${Buffer.from(file.bytes).toString('base64')}`
                    )) : []),
                ];
                const attempts = vector ? [] : imageSizeAttempts(size, usedModel, resolution);
                const chain = modelChain(usedModel);
                // The name of the request: the same question about the same picture always has
                // the same name, so the answer of the first phase serves the second one.
                const hash = journal ? journal.hash({
                    kind: 'images.generate',
                    model: usedModel, prompt, size, quality: level, n: wanted, format, background,
                    references: generationReferences,
                    resolution, seed, compression, frameCount, frameDurationMs, mask,
                }) : null;
                if (hash) {
                    const cached = await journal.read(hash);
                    if (cached?.kind === 'json' && Array.isArray(cached.value)) {
                        announce({ type: 'journal.hit', hash });
                        const payloads = cached.value;
                        return {
                            images: payloads.map((payload) => {
                                const bytes = Buffer.from(payload, 'base64');
                                return { bytes, mime: sniffImage(bytes).mime };
                            }),
                            payloads,
                            model: usedModel,
                            route: 'journal',
                            raw: null,
                        };
                    }
                }
                let lastError = null;
                const collected = [];
                let answeredBy = usedModel;
                let route = 'images/generations';
                let raw = null;
                // The host of another protocol may be the only host of the run: the operator
                // named it with `--base-url`. Then the OpenAI-shaped route has nobody to ask,
                // and the provider is asked in its own way from the start.
                const onlyForeign = openAiImageHosts({ model: usedModel }).length === 0
                    && apimartHosts().length > 0;
                for (let chunk = 0; chunk < calls; chunk++) {
                    const chunkCount = Math.min(perCall, wanted - collected.length);
                    let answered = false;
                    for (let candidateIndex = 0; candidateIndex < chain.length; candidateIndex++) {
                        const candidate = chain[candidateIndex];
                        for (let index = 0; ; index++) {
                            const requestedSize = index < attempts.length ? attempts[index] : size;
                            try {
                                if (onlyForeign) {
                                    const rescued = await generateViaApimart({
                                        model: candidate, prompt, size, resolution, background, format, vector,
                                        signal: callSignal,
                                    });
                                    if (rescued) {
                                        collected.push(...rescued.payloads);
                                        answeredBy = candidate;
                                        route = rescued.route;
                                        raw = rescued.raw;
                                        answered = true;
                                        break;
                                    }
                                }
                                const answer = await generateOnce({
                                    model: candidate, prompt, size: requestedSize, quality: level, n: chunkCount, format,
                                    background, references: generationReferences, resolution, seed, compression, frameCount, frameDurationMs,
                                    mask, signal: callSignal,
                                });
                                const adapter = await rasterAdapter();
                                // A vector answer is a document: it is never resampled to the asked frame.
                                const payloads = vector
                                    ? answer.payloads
                                    : await fitPayloads(answer.payloads, size, adapter);
                                collected.push(...payloads);
                                answeredBy = candidate;
                                route = answer.route;
                                raw = answer.raw;
                                answered = true;
                                break;
                            } catch (error) {
                                lastError = error;
                                // Another frame is asked only when the host refused the frame.
                                if (isImageSizeError(error) && index < attempts.length - 1) continue;
                                // Another model is asked when the host does not know this one.
                                if (isModelUnknown(error)) {
                                    const next = chain[candidateIndex + 1] ?? null;
                                    announceRedirect({ from: candidate, to: next, error, kind: 'fallback' });
                                    break;
                                }
                                // A host that has capped this model for the day is asked no more
                                // for it. The second door opens right here: a provider of another
                                // kind may serve the very same model.
                                if (isModelLimited(error)) {
                                    const rescued = await generateViaApimart({
                                        model: candidate, prompt, size, resolution, background, format, vector,
                                        signal: callSignal,
                                    });
                                    if (rescued) {
                                        collected.push(...rescued.payloads);
                                        answeredBy = candidate;
                                        route = rescued.route;
                                        raw = rescued.raw;
                                        answered = true;
                                        break;
                                    }
                                    break;
                                }
                                // The operation failed (the network broke, the host answered 500,
                                // the answer was not the answer): the next model of the chain —
                                // the redirect of the failed one — takes the work over.
                                const next = chain[candidateIndex + 1] ?? null;
                                if (isOperationFailure(error) && next) {
                                    announceRedirect({ from: candidate, to: next, error, kind: 'redirect' });
                                    break;
                                }
                                throw error;
                            }
                        }
                        if (answered) break;
                    }
                    if (!answered) {
                        // Every OpenAI-shaped host has refused. A provider of another kind may
                        // still serve the model — APIMart is asked with the same model.
                        const rescued = await generateViaApimart({
                            model: usedModel, prompt, size, resolution, background, format, vector,
                            signal: callSignal,
                        });
                        if (rescued) {
                            collected.push(...rescued.payloads);
                            answeredBy = usedModel;
                            route = rescued.route;
                            raw = rescued.raw;
                            answered = true;
                        }
                    }
                    if (!answered) {
                        throw lastError ?? new ApiError('No model answered the request.', { code: 'NO_MODEL' });
                    }
                    if (collected.length >= wanted) break;
                }
                if (hash) await journal.writeJson(hash, collected);
                return {
                    images: collected.map((payload) => {
                        const bytes = Buffer.from(payload, 'base64');
                        return { bytes, mime: sniffImage(bytes).mime };
                    }),
                    payloads: collected,
                    model: answeredBy,
                    route,
                    raw,
                };
            },

            /**
             * Edit a picture.
             *
             * A source can be padded before submission. By default the result is cropped
             * to the original source region without a local fit. Use paddingOutput: 'keep'
             * to return the whole result, including any new artwork in the padding.
             * @param {{ model?: string|null, purpose?: string|null, prompt: string, files: object[], size?: string|null,
             *   quality?: string|null, n?: number|null, format?: string|null, background?: string|null,
             *   resolution?: string|null, seed?: number|null, compression?: number|null,
             *   frameCount?: number|null, frameDurationMs?: number|null, mask?: object|null,
             *   attemptCount?: number, paddingOutput?: 'crop'|'keep', signal?: AbortSignal|null }} params
             * @returns {Promise<{ images: Array<{bytes: Buffer, mime: string}>, payloads: string[], model: string, route: string }>}
             */
            async edit({
                model = null, purpose = null, prompt, files = [], size = null, quality = null, n = null,
                format = null, background = null, resolution = null, seed = null, compression = null,
                frameCount = null, frameDurationMs = null, mask = null, attemptCount = 1,
                paddingOutput = 'keep', signal: callSignal = null,
            } = {}) {
                const wantedModel = resolveModel({ model, purpose });
                if (!wantedModel) throw new ApiError('No image model is configured.', { code: 'NO_MODEL' });
                if (!files.length) throw new ApiError('The edit needs at least one source picture.', { code: 'INVALID_REQUEST' });
                if (paddingOutput !== 'crop' && paddingOutput !== 'keep') {
                    throw new ApiError("paddingOutput must be 'crop' or 'keep'.", { code: 'INVALID_REQUEST' });
                }
                // A vector request is redirected to the model that draws documents when the model
                // asked for cannot (the Nano Banana of Google, the seedream, the riverflow).
                const requestedSvg = isSvgRequest({ model: wantedModel, format });
                const usedModel = requestedSvg ? vectorModelForRequest(config, wantedModel) : wantedModel;
                if (usedModel !== wantedModel) {
                    announceRedirect({ from: wantedModel, to: usedModel, error: null, kind: 'vector' });
                }
                // The quality of the request: the caller's value, then the configured one, then the
                // quality of the model itself. A model that knows no such field gets nothing.
                const level = qualityOf(quality, config);
                const vector = isSvgRequest({ model: usedModel, format });
                const adapter = await rasterAdapter();
                const profile = imageModelProfile(usedModel);
                // The mask of the area to repaint: only the models that take it get one.
                const maskFile = profile.mask && mask?.bytes?.length ? mask : null;

                // The frame of the request, or the frame of the source when the request names none.
                const sourceFrame = files[0]?.bytes ? readImageSizeSafe(Buffer.from(files[0].bytes)) : null;
                // The frame the answer has to end up in: the one the caller asked for, or the
                // frame of the source when they named none.
                const asked = size ? parseImageSize(String(size).trim()) : null;
                // Transparent edits are frequently cutouts even when the caller uses the
                // generic edit purpose. Do not route them through destructive reframing.
                const preserveTransparentFrame = purpose === 'remove_background'
                    || (background === 'transparent' && !size);
                const askedFrame = preserveTransparentFrame ? sourceFrame : (asked ?? sourceFrame);
                const plan = planEdit({
                    model: usedModel,
                    size,
                    resolution,
                    sourceFrame,
                    div16: div16Mode,
                    padToMin: padToMinMode,
                });
                let requestFiles = files;
                let padding = null;
                let frame = plan.frame;

                // A cutout must see the complete source, not a tiny top-left fragment on a
                // model-sized padded canvas. Cropping that generated canvas back cannot
                // reliably recover the subject if the model resizes or recenters it.
                if (!vector && !preserveTransparentFrame && plan.pad && adapter?.padImageBytes) {
                    const padded = await adapter.padImageBytes({
                        bytes: Buffer.from(files[0].bytes),
                        targetWidth: plan.pad.width,
                        targetHeight: plan.pad.height,
                    }).catch(() => null);
                    if (padded?.padded) {
                        requestFiles = files.map((file, index) => (index === 0
                            ? { ...file, filename: file.filename ?? 'image.png', mime: 'image/png', bytes: padded.bytes }
                            : file));
                        padding = {
                            width: padded.width,
                            height: padded.height,
                            originalWidth: padded.originalWidth,
                            originalHeight: padded.originalHeight,
                        };
                        frame = `${padding.width}x${padding.height}`;
                    }
                }

                let text = editPromptForModel({ model: usedModel, purpose, format, prompt, padded: Boolean(padding) });

                // The editor of a prompt: a text model that sees the picture and writes the
                // brief for the picture model. It is asked only when the family needs it —
                // the seedream forgets the scope of a change and the untouched parts of the
                // picture, and a brief written by a model that looked at the picture names
                // both. The editor is a help, not a gate: when it cannot be asked, the words
                // of the operator go to the picture model as they are.
                if (promptEditorApplies({ model: usedModel, purpose, format })) {
                    const brief = await editPrompt({
                        client: api,
                        config,
                        prompt,
                        image: files[0] ? pictureForEditor(files[0]) : null,
                        signal: callSignal,
                    });
                    if (brief.edited) {
                        announce({
                            type: 'prompt.edited',
                            model: brief.model,
                            scope: brief.scope,
                            preserve: brief.preserve.length,
                        });
                        text = editPromptForModel({
                            model: usedModel,
                            purpose,
                            format,
                            padded: Boolean(padding),
                            prompt: formatPicturePrompt({
                                task: brief.prompt,
                                preserve: brief.preserve,
                            }),
                        });
                        // The brief is shown when the run is verbose: it is the one part of the
                        // request the operator cannot guess from the words of the command.
                        announce({
                            type: 'prompt.brief',
                            model: brief.model,
                            scope: brief.scope,
                            text: brief.prompt,
                            notes: brief.notes,
                        });
                    } else {
                        // The editor could not be asked, or it did not answer: the words of the
                        // operator go to the picture model as they are. The reason is shown, so
                        // a broken editor is not a mystery.
                        announce({
                            type: 'prompt.skipped',
                            model: brief.model,
                            notes: brief.notes,
                        });
                    }
                }                
                
                if (padding) {
                    const zone = `${padding.originalWidth}x${padding.originalHeight}`;
                    const canvas = `${padding.width}x${padding.height}`;

                    text += `\n\nThe source image occupies a ${zone}-pixel region starting at `
                        + `(0, 0) in the top-left corner of the ${canvas}-pixel canvas. `
                        + 'Keep the existing artwork in its original position and at its original scale. '
                        + 'Do not resize, stretch, shift, or recenter it to fill the larger canvas. ';
                    text += paddingOutput === 'keep'
                        ? 'The source region is a placement reference, not a clipping boundary. '
                            + 'New details may extend beyond its right and bottom edges into the padding '
                            + 'at the same scale as the existing artwork. Draw new material there; '
                            + 'do not enlarge or move the original artwork. Leave unused padding empty.'
                        : 'Keep the edit inside the original source region. Leave the padding empty.';

                    /*if (background === 'transparent' || background === 'auto') {
                        text += '\n\nIsolate the subject from the background, including the background '
                            + 'inside the original source region. Keep the background transparent '
                            + 'throughout the canvas and preserve all foreground details.';
                    }*/
                }

                const attempts = vector ? [] : imageSizeAttempts(frame, usedModel, resolution);
                const chain = modelChain(usedModel);
                // The name of the request: the same edit of the same source always has the same
                // name, so the answer of the first phase serves the second one.
                const hash = journal ? journal.hash({
                    kind: 'images.edit',
                    // The marker of the postprocess: the answer of a model that draws the
                    // picture itself is put back on the frame that was asked for, so an
                    // answer from before that is not served again.
                    ...(!vector ? { rasterPostprocess: 'place-on-frame-v1', paddingOutput } : {}),
                    model: usedModel,
                    prompt: text,
                    size,
                    quality: level,
                    n,
                    format,
                    background,
                    resolution,
                    seed,
                    compression,
                    frameCount,
                    frameDurationMs,
                    mask: maskFile ? journal.hashBytes(maskFile.bytes) : null,
                    files: files.map((file) => journal.hashBytes(file?.bytes ?? Buffer.alloc(0))),
                }) : null;
                const editResult = ({ payloads, route, raw = null, warnings = [] }, answeredModel) => ({
                    images: payloads.map((payload) => {
                        const bytes = Buffer.from(payload, 'base64');
                        return { bytes, mime: sniffImage(bytes).mime };
                    }),
                    payloads,
                    model: answeredModel,
                    route,
                    raw,
                    padding,
                    warnings,
                });
                const finishEdit = async (answer, answeredModel) => {
                    // A vector answer is a document: it is never cropped, resampled or placed
                    // on a raster frame.
                    if (vector) {
                        if (hash) await journal.writeJson(hash, answer.payloads);
                        return editResult(answer, answeredModel);
                    }
                    const cropped = padding /*&& paddingOutput === 'crop'*/
                        ? await cropPayloads(answer.payloads, padding, adapter)
                        : answer.payloads;
                    if (preserveTransparentFrame && sourceFrame?.width && sourceFrame?.height) {
                        // A snapped frame (EpicAI) is put back into the exact frame of the source:
                        // the whole answer is kept, nothing is cropped, the margins stay transparent.
                        if (answer.frameAdapted) {
                            const fitted = await containPayloads(cropped, askedFrame ?? sourceFrame, adapter);
                            if (hash) await journal.writeJson(hash, fitted);
                            return editResult({ ...answer, payloads: fitted }, answeredModel);
                        }
                        for (const payload of cropped) {
                            const actual = readImageSizeSafe(Buffer.from(payload, 'base64'));
                            if (!actual?.width || !actual?.height || Math.abs((actual.width / actual.height) / (sourceFrame.width / sourceFrame.height) - 1) > 0.02) {
                                const warning = `The model returned ${actual?.width ?? '?'}x${actual?.height ?? '?'} instead of the source aspect ratio ${sourceFrame.width}x${sourceFrame.height}. The original model output was saved without resizing or cropping; inspect the subject and alignment before use.`;
                                return editResult({ ...answer, payloads: cropped, warnings: [warning] }, answeredModel);
                            }
                        }
                    }
                    // The frame of the answer is the vendor's own: a model that draws the
                    // picture itself answers in the shape and the tier it was asked for. The
                    // answer goes back on the frame that was asked for, so the picture of
                    // the caller keeps its size and the subject keeps its place.
                    const payloads = await placePayloads(cropped, askedFrame, adapter);
                    if (hash) await journal.writeJson(hash, payloads);
                    return editResult({ ...answer, payloads }, answeredModel);
                };
                const editWithApimart = (candidate) => editViaApimart({
                    model: candidate,
                    prompt: text,
                    files: requestFiles,
                    resolution,
                    background,
                    format,
                    vector,
                    attemptCount,
                    signal: callSignal,
                });
                if (hash) {
                    const cached = await journal.read(hash);
                    if (cached?.kind === 'json' && Array.isArray(cached.value)) {
                        announce({ type: 'journal.hit', hash });
                        return editResult({ payloads: cached.value, route: 'journal' }, usedModel);
                    }
                }
                let lastError = null;
                for (let candidateIndex = 0; candidateIndex < chain.length; candidateIndex++) {
                    const candidate = chain[candidateIndex];
                    // The host of another protocol may be the only host of the run: the
                    // operator named it with `--base-url`. Then the OpenAI-shaped route has
                    // nobody to ask, and the provider is asked in its own way from the start.
                    const onlyForeign = openAiImageHosts({ model: candidate }).length === 0
                        && apimartHosts().length > 0;
                    for (let index = 0; ; index++) {
                        const attemptSize = index < attempts.length ? attempts[index] : frame;
                        try {
                            if (onlyForeign) {
                                const rescued = await editWithApimart(candidate);
                                if (rescued) return await finishEdit(rescued, candidate);
                            }
                            // Nano Banana 3 writes the SVG document itself through the text
                            // route: the source pictures travel as input images.
                            if (vector && NANO_BANANA.test(String(candidate ?? ''))) {
                                const references = requestFiles.map((file) => (
                                    `data:${file.mime || 'image/png'};base64,${Buffer.from(file.bytes).toString('base64')}`
                                ));
                                const frame = askedFrame
                                    ? `${askedFrame.width}x${askedFrame.height}`
                                    : attemptSize;
                                const answer = await svgImageOnce({
                                    model: candidate,
                                    prompt: text,
                                    frame,
                                    references,
                                    signal: callSignal,
                                });
                                return await finishEdit(answer, candidate);
                            }
                            const fields = buildEditFields({
                                model: candidate, prompt: text, size: attemptSize, format, background,
                                quality: level, n, resolution, vector, sizeHint: sizeHintMode,
                                seed, compression, frameCount, frameDurationMs,
                            });
                            const answer = await editOnce({
                                model: candidate, prompt: text, fields,
                                files: requestFiles,
                                mask: maskFile,
                                signal: callSignal,
                            });
                            return await finishEdit(answer, candidate);
                        } catch (error) {
                            lastError = error;
                            if (isImageSizeError(error) && index < attempts.length - 1) continue;
                            if (isModelUnknown(error)) {
                                const next = chain[candidateIndex + 1] ?? null;
                                announceRedirect({ from: candidate, to: next, error, kind: 'fallback' });
                                break;
                            }
                            // A host that has capped this model for the day is asked no more
                            // for it. The second door opens right here: a provider of another
                            // kind may serve the very same model, so the run goes on at once
                            // instead of trying every other host of the chain first.
                            if (isModelLimited(error)) {
                                const rescued = await editWithApimart(candidate);
                                if (rescued) return await finishEdit(rescued, candidate);
                                break;
                            }
                            // The operation failed (the network broke, the host answered 500,
                            // the answer was not the answer): the next model of the chain —
                            // the redirect of the failed one — takes the work over.
                            const next = chain[candidateIndex + 1] ?? null;
                            if (isOperationFailure(error) && next) {
                                announceRedirect({ from: candidate, to: next, error, kind: 'redirect' });
                                break;
                            }
                            throw error;
                        }
                    }
                }
                const rescued = await editWithApimart(usedModel);
                if (rescued) return await finishEdit(rescued, usedModel);
                throw lastError ?? new ApiError('No model answered the request.', { code: 'NO_MODEL' });
            },

            /**
             * Vectorize one raster into SVG.
             *
             * The source goes through the edit route as a multipart `image` field: the generation
             * route ignores an image reference for these models, while the edit route conditions
             * on the pixels and keeps the frame of the source.
             * @param {{ model?: string|null, prompt?: string, image: { filename?: string, mime?: string, bytes: Buffer },
             *   size?: string|null, signal?: AbortSignal|null }} params
             * @returns {Promise<{ images: Array<{bytes: Buffer, mime: string}>, payloads: string[], model: string, route: string }>}
             */
            async vectorize({ model = null, prompt = '', image, size = null, signal: callSignal = null } = {}) {
                if (!image?.bytes?.length) {
                    throw new ApiError('The vectorizing needs a source raster.', { code: 'INVALID_REQUEST' });
                }
                return await this.edit({
                    model,
                    prompt: prompt || 'Trace this picture as a vector SVG document with the same shapes and colors.',
                    files: [{ filename: image.filename || 'source.png', mime: image.mime, bytes: image.bytes }],
                    size,
                    format: 'svg',
                    signal: callSignal,
                });
            },
        },

        /**
         * The batch route: two phases, two runs.
         *
         * The first phase submits the requests as one batch; the second phase takes the answers
         * of the submitted batches into the journal and lets the run go on.
         */
        batches: {
            /** The mode of this client: `off`, `submit` or `fetch`. */
            mode: batch?.mode ?? 'off',
            /** Is the batch route in use at all? */
            enabled: batchMode !== 'off',
            /** The hosts that serve the batch route. */
            hosts: () => batchHosts().map((backend) => backend.baseURL),
            /** The second phase: take the answers of the submitted batches into the journal. */
            fetch: async (options = {}) => await fetchBatches(options),
            /** The queue of the requests of the round; it is empty when the run is over. */
            pending: () => batcher?.size() ?? 0,
        },

        /**
         * The backends of one route kind as sticky channels.
         *
         * A channel talks to one host and never rotates: a task id belongs to the host that
         * created it, so the task is polled there.
         * @param {'text'|'images'} kind
         * @param {string|null} model
         * @returns {Array<{ label: string, baseURL: string, call: Function }>}
         */
        channels(kind = 'text', model = null) {
            return resolveBackends(config, { kind, model, env }).map((backend) => ({
                label: backend.baseURL,
                baseURL: backend.baseURL,
                call: (path, options = {}) => callBackend(backend, path, options),
            }));
        },

        /**
         * The backends in use, for the diagnostics and the dry run.
         * @param {{ kind?: 'text'|'images', model?: string|null }} [options]
         * @returns {Array<{ baseURL: string, apiKey: string|null, supports: object }>}
         */
        backends({ kind = 'text', model = null } = {}) {
            return resolveBackends(config, { kind, model, env });
        },

        /**
         * Close the transport.
         * @returns {void}
         * @ai.hint io
         */
        close() {
            transport.close();
        },
    };

    return api;
}

/**
 * The fields of an edit request.
 *
 * A vector call carries its frame verbatim (there is no raster to pad and the document is cut
 * by its own geometry); a raster call carries the fields of the ladder of the model.
 * @param {{ model: string, prompt: string, size?: string|null, format?: string|null, background?: string|null,
 *   quality?: string|null, n?: number|null, resolution?: string|null, vector?: boolean,
 *   seed?: number|null, compression?: number|null, frameCount?: number|null, frameDurationMs?: number|null }} params
 * @returns {object}
 * @ai.hint pure
 */
export function buildEditFields({ model, prompt, size = null, format = null, background = null,
    quality = null, n = null, resolution = null, vector = false, sizeHint = 'auto',
    seed = null, compression = null, frameCount = null, frameDurationMs = null } = {}) {
    const fields = { model, prompt };
    const profile = imageModelProfile(model);
    if (vector) {
        const asked = String(size ?? '').trim();
        if (profile.customSizes && /^\d+\s*x\s*\d+$/.test(asked)) {
            fields.size = sameAspectImageSize(asked.replace(/\s+/g, ''), model) || asked.replace(/\s+/g, '');
        } else {
            const aspect = normalizeVectorRatio(asked);
            if (aspect) fields.aspect_ratio = aspect;
        }
        fields[imageFormatField(model)] = 'svg';
        const svgModel = svgConversionModel(model);
        if (svgModel) fields.svg = svgModel;
        return fields;
    }
    const sizeFields = imageSizeFields(size, model, resolution);
    if (sizeFields.size) fields.size = sizeFields.size;
    if (sizeFields.resolution) fields.resolution = sizeFields.resolution;
    if (sizeFields.aspect_ratio) fields.aspect_ratio = sizeFields.aspect_ratio;
    const fmt = resolveImageFormat({ model, format });
    if (fmt) fields[imageFormatField(model)] = fmt;
    const backgroundField = backgroundValue({ model, format: fmt, background });
    if (backgroundField) fields.background = backgroundField;
    const level = imageQualityValue({ model, quality });
    if (level) fields.quality = level;
    if (Number.isInteger(n) && n > 1) {
        fields.n = Math.min(n, Math.max(1, profile.maxImages ?? 1));
    }
    // The seed makes the answer repeatable — only the models that keep it.
    if (profile.seed && Number.isSafeInteger(seed) && seed >= 0) fields.seed = seed;
    // The degree of compression of a jpeg or a webp.
    if (profile.outputCompression && Number.isSafeInteger(compression) && compression >= 0 && compression <= 100
        && (fmt === 'jpeg' || fmt === 'webp')) fields.output_compression = compression;
    // The frames of an animated GIF.
    if (profile.gif && fmt === 'gif') {
        if (Number.isSafeInteger(frameCount) && frameCount >= 2 && frameCount <= 16) fields.frame_count = frameCount;
        if (Number.isSafeInteger(frameDurationMs) && frameDurationMs >= 20 && frameDurationMs <= 2000) {
            fields.frame_duration_ms = frameDurationMs;
        }
    }
    fields.prompt = withSizeHint(prompt, fields, model, sizeHint);
    return fields;
}

export { ApiError };
