/**
 * @file src/openai/images.js
 * @module openai/images
 * @purpose The model-independent part of the picture API: the formats, the payload of a request,
 *          the reading of an answer and the multipart body of an edit.
 * @exports IMAGE_SIZES, VECTOR_RATIOS, normalizeImageFormat, imageFormatField, resolveImageFormat,
 *          supportsTransparentBackground, backgroundValue, acceptsResponseFormat, isVectorModel,
 *          isSvgRequest, normalizeVectorRatio, svgConversionModel, extractSvgDocument, encodeMultipart,
 *          isEpicaiBackend, modelForBackend, epicaiImageBody, imageBodyForBackend,
 *          svgTaskBody, svgPayloads, imagePayloads, imageSources, pngHasAlphaChannel, readImageSize, sniffImage, withSizeHint,
 *          generationBody, imageTransport, imageModelFor, imageQualityValue
 * @ai.tags openai, images
 * @ai.hint legacy-0.2
 */

import { randomBytes } from 'node:crypto';
import { readRasterSize } from '@u2ai/shared/media-image-size';
import { isJxlBytes } from '@u2ai/shared/media-jxl';
import {
    DEFAULT_IMAGE_MODEL,
    GPT_IMAGE_25,
    GPT_IMAGE_26,
    GPT_IMAGE_3,
    RIVERFLOW,
    NANO_BANANA,
    SEEDREAM,
    SVG_CONVERSION_MODEL,
    imageModelProfile,
    snapQuality,
} from '../model/profiles.js';
import {
    VECTOR_RATIOS,
    imageRequestSize,
    imageSizeFields,
    inferResolution,
    nearestModelRatio,
    parseImageSize,
    resolutionTierForFrame,
    sameAspectImageSize,
    snapResolution,
} from '../image/sizing.js';
import { nearestAspect, parseAspectToken } from '../image/aspect.js';

export { VECTOR_RATIOS };

/** True when the model id names a vector (SVG) variant of its family. */
export function isVectorModel(model) {
    return /(?:^|[-/])vector\b/i.test(String(model ?? '').trim());
}

/** Normalize an image format; auto and empty values omit the field. */
export function normalizeImageFormat(format) {
    const value = String(format ?? '').trim().toLowerCase();
    if (!value || value === 'auto') return null;
    if (value === 'jpg') return 'jpeg';
    return value;
}

/**
 * Whether one request is a vector (SVG) call rather than a raster one: the caller asked for `svg`,
 * or the model is a vector variant that answers nothing else.
 *
 * This is the switch that keeps the raster-only corrections away from a vector reply. A document has
 * no pixels to pad or resample, so the 16-pixel grid, the frame-floor padding and the downscale of a
 * grown reply — all of them raster corrections — do not apply; the frame only travels to the model so
 * the artwork keeps the shape it was given.
 * @param {{ model?: string|null, format?: string|null }} request
 * @returns {boolean}
 */
export function isSvgRequest({ model = null, format = null } = {}) {
    return normalizeImageFormat(format) === 'svg' || isVectorModel(model);
}

/**
 * Form fields of a request, with nested objects flattened into the bracket notation the gateway
 * reads back as an object: `svg: { model: 'gpt-6.1-terra' }` travels as `svg[model]`. A form value
 * is a string, so a field that /images/generations sends as JSON has no other way through a
 * multipart body — interpolated as it is, it reaches the host as `[object Object]` and is refused.
 * @param {Record<string, unknown>} fields
 * @returns {Array<[string, string]>}
 */
function formFields(fields) {
    const pairs = [];
    const keep = (value) => value !== undefined && value !== null && value !== '';
    for (const [name, value] of Object.entries(fields)) {
        if (!keep(value)) continue;
        if (typeof value === 'object' && !Array.isArray(value)) {
            for (const [key, nested] of Object.entries(value)) {
                if (!keep(nested)) continue;
                pairs.push([`${name}[${key}]`, String(nested)]);
            }
            continue;
        }
        pairs.push([name, String(value)]);
    }
    return pairs;
}

/**
 * Encode the fields and files for POST /images/edits as multipart form data.
 * @param {{ fields: Record<string, unknown>, files: Array<{ field?: string, filename: string, mime: string, bytes: Buffer }> }} request
 * @returns {{ body: Buffer, contentType: string }}
 */
export function encodeMultipart({ fields, files }) {
    const boundary = `ai${randomBytes(12).toString('hex')}`;
    const chunks = [];
    for (const [name, value] of formFields(fields)) {
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
    }
    for (const file of files) {
        const filename = String(file.filename).replace(/["\r\n]/g, '');
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? 'image'}"; filename="${filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
        chunks.push(file.bytes);
        chunks.push(Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Return base64 image payloads from an images API response. */
export function imagePayloads(body) {
    const rows = Array.isArray(body?.data) ? body.data : [];
    return rows.map((row) => row?.b64_json).filter((value) => typeof value === 'string' && value);
}

/** Return image payloads as inline base64 or URL, in response order. */
export function imageSources(body) {
    const rows = Array.isArray(body?.data) ? body.data : [];
    const out = [];
    for (const row of rows) {
        if (typeof row?.b64_json === 'string' && row.b64_json.trim()) out.push({ kind: 'b64', value: row.b64_json.trim() });
        else if (typeof row?.url === 'string' && row.url.trim()) out.push({ kind: 'url', value: row.url.trim() });
    }
    return out;
}

/** True when a PNG carries an alpha channel or a transparency chunk. */
export function pngHasAlphaChannel(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 33) return false;
    if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47) return false;
    const colorType = buffer[25];
    if (colorType === 4 || colorType === 6) return true;
    if (colorType !== 3) return false;
    for (let offset = 8; offset + 8 <= buffer.length;) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString('latin1', offset + 4, offset + 8);
        if (type === 'tRNS') return true;
        offset += 12 + length;
    }
    return false;
}

/** Read a raster frame from PNG, JPEG, WebP, or GIF bytes without a raster engine. */
export function readImageSize(buffer) {
    if (!buffer || buffer.length < 2) return null;
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (isJxlBytes(b)) return readRasterSize(b, 'image/jxl');
    if (b.length < 10) return null;
    const tag = (at) => b.length >= at + 4 && String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
    const u16be = (at) => (b[at] << 8) | b[at + 1];
    const u32be = (at) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];
    const u32le = (at) => b[at] + (b[at + 1] << 8) + (b[at + 2] << 16) + (b[at + 3] << 24);
    const frame = (width, height) => (width > 0 && height > 0 ? { width, height } : null);

    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
        if (b.length < 24 || tag(12) !== 'IHDR') return null;
        return frame(u32be(16), u32be(20));
    }
    if (tag(0) === 'GIF8') return frame(b[6] | (b[7] << 8), b[8] | (b[9] << 8));
    if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
        for (let offset = 12; offset + 8 <= b.length;) {
            const chunk = tag(offset);
            const size = u32le(offset + 4);
            const data = offset + 8;
            if (chunk === 'VP8X' && size >= 10 && data + 10 <= b.length) {
                return frame(1 + b[data + 4] + (b[data + 5] << 8) + (b[data + 6] << 16),
                    1 + b[data + 7] + (b[data + 8] << 8) + (b[data + 9] << 16));
            }
            if (chunk === 'VP8L' && size >= 5 && data + 5 <= b.length && b[data] === 0x2f) {
                const bits = u32le(data + 1);
                return frame(1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff));
            }
            if (chunk === 'VP8 ' && size >= 10 && data + 10 <= b.length
                && b[data + 3] === 0x9d && b[data + 4] === 0x01 && b[data + 5] === 0x2a) {
                return frame(((b[data + 7] & 0x3f) << 8) | b[data + 6], ((b[data + 9] & 0x3f) << 8) | b[data + 8]);
            }
            offset = data + size + (size & 1);
        }
        return null;
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
        for (let i = 2; i + 9 < b.length;) {
            if (b[i] !== 0xff) { i += 1; continue; }
            let marker = b[i + 1];
            while (marker === 0xff && i + 2 < b.length) { i += 1; marker = b[i + 1]; }
            if (marker === 0xda || marker === 0xd9) return null;
            if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return frame(u16be(i + 7), u16be(i + 5));
            }
            const length = u16be(i + 2);
            if (length < 2) return null;
            i += 2 + length;
        }
    }
    return null;
}

/** Detect common raster formats and SVG text from magic bytes. */
export function sniffImage(buffer) {
    if (!Buffer.isBuffer(buffer)) return { ext: 'png', mime: 'image/png' };
    if (isJxlBytes(buffer)) return { ext: 'jxl', mime: 'image/jxl' };
    if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return { ext: 'png', mime: 'image/png' };
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
    if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    if (buffer.length >= 6 && (buffer.toString('latin1', 0, 6) === 'GIF87a' || buffer.toString('latin1', 0, 6) === 'GIF89a')) return { ext: 'gif', mime: 'image/gif' };
    const head = buffer.subarray(0, 64).toString('utf8', 0, 64).replace(/^\s+/, '');
    if (head.startsWith('<svg') || head.startsWith('<?xml')) return { ext: 'svg', mime: 'image/svg+xml' };
    return { ext: 'png', mime: 'image/png' };
}

/**
 * Resolve the quality tier of a picture: the caller's value when it names one, otherwise the
 * model's own tier from the profile.
 *
 * The field of the quality is `quality` — the tier of the planning the models of OpenAI take
 * (`low`, `medium`, `high`, `xhigh`, `max`). A model that knows no such field gets nothing: the
 * tier of the request follows the model, so `high` goes to the models that take it (gpt-image) and
 * stays away from the models that would refuse the whole request (seedream, riverflow).
 *
 * `auto` and empty strings mean "the tier of the model" — `high` for the families that take it.
 * A level the model does not know is pulled down to the closest one below it.
 * @param {{ model: string, quality?: string|null }} request
 * @returns {string|null}
 */
export function imageQualityValue({ model, quality = null }) {
    return snapQuality(quality, imageModelProfile(model));
}

/** Select whether image requests use the Images API or Responses image_generation tool. */
export function imageTransport(config) {
    const chosen = config?.image?.transport;
    if (chosen === 'images' || chosen === 'responses') return chosen;
    if (Array.isArray(config?.imagesBackends) && config.imagesBackends.length) return 'images';
    const declared = Array.isArray(config?.backends) ? config.backends : [];
    const primary = String(config?.baseURL ?? '').replace(/\/+$/, '');
    const entry = declared.find((item) => String(item?.baseURL ?? '').replace(/\/+$/, '') === primary);
    const wants = (supports) => supports?.images === true || supports?.imageAPI === true;
    if (wants(entry?.supports)) return 'images';
    try {
        const host = new URL(config?.baseURL ?? '').hostname;
        if (host === 'proxyapi.ru' || host.endsWith('.proxyapi.ru')) return 'images';
    } catch { /* an unusable base URL stays on the Responses tool */ }
    if (primary.startsWith('https://api.openai.com')) return 'responses';
    return 'images';
}

/** Resolve an explicit or default model id for an Images API request. */
export function imageModelFor(config, { hasImage = false } = {}) {
    if (config?.imageModel) return config.imageModel;
    if (imageTransport(config) !== 'images') return null;
    return hasImage ? DEFAULT_IMAGE_MODEL : DEFAULT_IMAGE_MODEL;
}

/** Field name used by a model for its requested image format. */
export function imageFormatField(model) {
    const name = String(model ?? '').trim();
    if (/^(?:openai\/)?gpt-image-/i.test(name) || RIVERFLOW.test(name) || NANO_BANANA.test(name)) return 'output_format';
    return 'image_format';
}

/** Resolve the requested format, defaulting OpenAI image models to PNG. */
export function resolveImageFormat({ model, format = null }) {
    const normalized = normalizeImageFormat(format);
    if (normalized) return normalized;
    return imageFormatField(model) === 'output_format' ? 'png' : null;
}

/**
 * OpenAI gpt-image models accept `background: transparent`; gpt-image-2 is the exception and
 * rejects the field, so it is treated as an opaque-only model. The seedream of ByteDance carries
 * transparency natively as well, and so does the riverflow of Sourceful. Recraft and most other
 * vendors render an opaque background. The caller uses this to decide whether native alpha is
 * possible or a local background removal is needed.
 * @param {string|null|undefined} model
 * @returns {boolean}
 */
export function supportsTransparentBackground(model) {
    const name = String(model ?? '').trim();
    const version = /^(?:openai\/)?gpt-image-(\d+(?:\.\d+)?)/i.exec(name)?.[1];
    if (Boolean(version) && version !== '2') return true;
    if (/riverflow-v2\.6-pro$/i.test(name)) return true;
    if (NANO_BANANA.test(name)) return true;
    return /seedream/i.test(name);
}

/**
 * Value for the `background` field, or null to omit it. Transparent output needs a model that
 * accepts the field and a format that can store alpha: the API rejects transparent JPEG, so that
 * combination falls back to a local background removal (reported by the caller).
 * @param {{ model: string, format?: string|null, background?: string|null }} request
 * @returns {'transparent'|'opaque'|null}
 */
export function backgroundValue({ model, format = null, background = null }) {
    if (background !== 'transparent' && background !== 'opaque') return null;
    if (!supportsTransparentBackground(model)) return null;
    if (background === 'transparent' && normalizeImageFormat(format) === 'jpeg') return null;
    return background;
}

/**
 * Whether a model accepts the optional response_format parameter. `gpt-image-1` rejects it and always
 * answers in base64, and vendor models that take `image_format` do not document it at all, so a
 * strict gateway answers 400 for the whole request. Only the newer OpenAI image models are asked
 * for it.
 * @param {string|null|undefined} model
 * @returns {boolean}
 */
export function acceptsResponseFormat(model) {
    const name = String(model ?? '').trim();
    if (!/^(?:openai\/)?gpt-image-/i.test(name)) return false;
    const version = /^(?:openai\/)?gpt-image-(\d+(?:\.\d+)?)/i.exec(name)?.[1];
    return Boolean(version) && version !== '1';
}

function isSizeFinicky(caps) {
    return caps.sizeHints || caps.routeEditsThroughGeneration || caps.omitSizeOnReject;
}

/**
 * Add a size instruction only for image families whose gateway is known to discard size fields.
 * @param {string} prompt
 * @param {object} [fields]
 * @param {string|null} [model]
 * @param {'auto'|'always'|'never'} [mode]
 * @returns {string}
 */
export function withSizeHint(prompt, fields = {}, model = null, mode = 'auto') {
    const text = String(prompt ?? '');
    const parts = [];
    if (fields.size) parts.push(`size ${fields.size}`);
    if (fields.resolution) parts.push(`resolution ${fields.resolution}`);
    if (fields.aspect_ratio && fields.aspect_ratio !== 'auto') parts.push(`aspect ratio ${fields.aspect_ratio}`);
    if (!parts.length || mode === 'never' || /Requested output:/i.test(text)) return text;
    if (mode === 'auto' && !isSizeFinicky(imageModelProfile(model))) return text;
    return `${text}\n\nRequested output: ${parts.join(', ')}. Keep this exact frame and aspect ratio.`;
}

/**
 * The `svg` field the host demands next to `output_format: svg` for the gpt-image family:
 * the raster model paints the picture and this model writes the document. Without it the host
 * refuses the whole call (`output_format "svg" requires svg.model`). A family that answers
 * `image_format: svg` — recraft — draws the document itself and knows no such field, so it stays out.
 * @param {string|null|undefined} model
 * @returns {{model: string}|null}
 */
export function svgConversionModel(model) {
    const name = String(model ?? '').trim();
    // The Nano Banana family writes the document itself through the text route: the
    // `output_format: svg` + `svg.model` pair belongs to the gpt-image family only.
    if (NANO_BANANA.test(name)) return null;
    return imageFormatField(name) === 'output_format' ? { model: SVG_CONVERSION_MODEL } : null;
}

/**
 * Map a canonical model id to the id a host uses for it.
 *
 * EpicAI publishes its image models with bare names (`nano-banana-3`, `gpt-image-2.6`)
 * and the GPT family under bare names too (`gpt-6.1-terra`), while the house names the
 * vendor-prefixed RouterAI ids (`google/gemini-nano-banana-3`,
 * `openai/gpt-image-2.6-sunburst`, `openai/gpt-6.1-terra`). The known image aliases are
 * mapped first, and any other `openai/...` id loses its vendor on EpicAI. Other vendors
 * keep their ids: only the `openai/` prefix is rewritten there.
 * @param {object|string|null} backend the backend entry or its base URL
 * @param {string|null|undefined} model
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function modelForBackend(backend, model) {
    const name = String(model ?? '').trim();
    if (!isEpicaiBackend(backend)) return name;
    if (EPICAI_MODEL_ALIASES[name]) return EPICAI_MODEL_ALIASES[name];
    // EpicAI publishes the openai models under bare names (`gpt-6.1-terra`,
    // `gpt-image-2.6`): a prefixed `openai/...` id of the house loses the vendor there.
    if (name.startsWith('openai/')) return name.slice('openai/'.length);
    return name;
}

/** The image ids of EpicAI that differ from the vendor-prefixed ids of the house. */
const EPICAI_MODEL_ALIASES = Object.freeze({
    'google/gemini-nano-banana-3': 'nano-banana-3',
    'google/gemini-nano-banana-2.1': 'nano-banana-2-1',
    'google/gemini-nano-banana-2': 'nano-banana-2',
    'google/gemini-nano-banana-pro': 'nano-banana-pro',
    'google/gemini-nano-banana-2-lite': 'nano-banana-2-lite',
    'bytedance-seed/seedream-5-5': 'seedream-5-5',
    'openai/gpt-image-2.6-sunburst': 'gpt-image-2.6',
    'openai/gpt-image-2.6-flare': 'gpt-image-2.6',
    'openai/gpt-image-2.5-sunburst': 'gpt-image-2-5',
    'openai/gpt-image-2.5-flare': 'gpt-image-2-5',
    'openai/gpt-image-2': 'gpt-image-2',
});

/**
 * Whether the backend is the EpicAI gateway.
 * @param {object|string|null} backend
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isEpicaiBackend(backend) {
    const address = typeof backend === 'string' ? backend : backend?.baseURL;
    try {
        const host = new URL(String(address ?? '')).hostname.toLowerCase();
        return host === 'epicai.ru' || host.endsWith('.epicai.ru');
    } catch {
        return false;
    }
}

/** The parameters each EpicAI image model declares in `GET /models/{id}`. */
const EPICAI_NANO3_PARAMS = Object.freeze([
    'task_type', 'aspect_ratio', 'resolution', 'placement', 'objects', 'num_layers',
    'layer_prompts', 'output_format', 'background', 'video_url', 'mask_url', 'marked_image_url',
]);
const EPICAI_NANO_PARAMS = Object.freeze(['aspect_ratio', 'resolution', 'output_format']);
const EPICAI_SEEDREAM_PARAMS = Object.freeze([
    'task_type', 'aspect_ratio', 'resolution', 'output_format', 'background', 'nsfw_checker',
]);
const EPICAI_GPT26_PARAMS = Object.freeze([
    'version', 'size', 'output_format', 'background', 'frame_count', 'frame_duration_ms',
]);
const EPICAI_GPT3_PARAMS = Object.freeze([
    'version', 'size', 'output_format', 'background', 'frame_count', 'frame_duration_ms',
]);
const EPICAI_GPT25_PARAMS = Object.freeze(['version', 'aspect_ratio', 'resolution']);
const EPICAI_UNIVERSAL_PARAMS = Object.freeze([
    'aspect_ratio', 'size', 'resolution', 'output_format', 'background', 'quality', 'task_type',
]);

/**
 * The parameter allow-list of one image model on EpicAI.
 *
 * EpicAI refuses the whole request when a parameter is not declared by the model schema
 * (`additionalProperties: false`), so the OpenAI-shaped body is filtered to the fields the
 * selected model actually takes.
 * @param {string|null|undefined} model
 * @returns {readonly string[]}
 * @ai.hint pure
 */
export function epicaiAllowedParams(model) {
    const name = String(model ?? '');
    if (isNanoBananaName(name)) {
        return /nano-banana-3$/i.test(name) ? EPICAI_NANO3_PARAMS : EPICAI_NANO_PARAMS;
    }
    if (SEEDREAM.test(name)) return EPICAI_SEEDREAM_PARAMS;
    if (GPT_IMAGE_3.test(name)) return EPICAI_GPT3_PARAMS;
    if (GPT_IMAGE_26.test(name)) return EPICAI_GPT26_PARAMS;
    if (GPT_IMAGE_25.test(name)) return EPICAI_GPT25_PARAMS;
    return EPICAI_UNIVERSAL_PARAMS;
}

/** The Nano Banana family under either the canonical or the bare EpicAI id. */
const isNanoBananaName = (name) => NANO_BANANA.test(String(name ?? ''))
    || /^nano-banana(?:-|$)/i.test(String(name ?? '').trim());

/**
 * Adapt an OpenAI-shaped picture body to the protocol of EpicAI.
 *
 * EpicAI has no `/images/edits` route and no `input_references` field: the source pictures
 * travel as `images` (data URIs or URLs) of `/images/generations`, the parameters of the model
 * are flat fields of the body, and an unknown parameter is refused with 400. Its picture
 * families are also tuned by `aspect_ratio` + `resolution`, not by an arbitrary pixel `size`:
 * a pixel frame is snapped to the closest supported shape and the tier that holds its pixels.
 * The caller is told whether the frame was snapped (`frameAdapted`) so it can put the answer
 * back on the exact frame of the source afterwards.
 * @param {object|string|null} backend
 * @param {object} rawBody
 * @param {{ references?: string[]|null, mask?: string|null }} [options]
 * @returns {{ body: object, frameAdapted: boolean }}
 * @exports
 * @ai.hint pure
 */
export function epicaiImageBody(backend, rawBody, { references = null, mask = null } = {}) {
    if (!isEpicaiBackend(backend)) {
        return { body: rawBody, frameAdapted: false };
    }
    const body = { ...(rawBody && typeof rawBody === 'object' ? rawBody : {}) };
    const model = String(body.model ?? '');
    let frameAdapted = false;

    let refs = Array.isArray(references) ? references.slice() : null;
    if (!refs && Array.isArray(body.images)) refs = body.images.slice();
    if (!refs && Array.isArray(body.input_references)) {
        refs = body.input_references
            .map((item) => (typeof item === 'string' ? item : item?.image_url?.url))
            .filter((url) => typeof url === 'string' && url);
    }
    delete body.input_references;
    if (refs && refs.length) body.images = refs;
    else delete body.images;

    // The mask of an edit is a file; EpicAI takes only a public https link for it.
    delete body.mask;
    if (body.mask_url && !/^https?:\/\//i.test(String(body.mask_url))) delete body.mask_url;
    if (typeof mask === 'string' && /^https?:\/\//i.test(mask)) body.mask_url = mask;

    // The format is `output_format` on the EpicAI picture models.
    if (body.image_format) {
        if (!body.output_format) body.output_format = body.image_format;
        delete body.image_format;
    }
    if (body.format) {
        if (!body.output_format) body.output_format = body.format;
        delete body.format;
    }

    if (GPT_IMAGE_26.test(model) || GPT_IMAGE_3.test(model)) {
        if (!body.version) {
            if (/sunburst/i.test(model)) body.version = 'sunburst';
            else if (/flare/i.test(model)) body.version = 'flare';
        }
        if (body.size && /^\d+\s*x\s*\d+$/i.test(String(body.size))) {
            const frame = parseImageSize(body.size);
            if (frame) {
                const wanted = frame.width / frame.height;
                const options = [['1024x1024', 1], ['1024x1536', 1024 / 1536], ['1536x1024', 1536 / 1024]];
                let best = options[0][0];
                let bestDelta = Infinity;
                for (const [token, ratio] of options) {
                    const delta = Math.abs(Math.log(wanted / ratio));
                    if (delta < bestDelta) { bestDelta = delta; best = token; }
                }
                if (best !== String(body.size).replace(/\s+/g, '').toLowerCase()) frameAdapted = true;
                body.size = best;
            }
        }
    }

    if (GPT_IMAGE_25.test(model)) {
        if (!body.version) {
            if (/sunburst/i.test(model)) body.version = 'sunburst';
            else if (/flare/i.test(model)) body.version = 'flare';
        }
        if (body.size && /^\d+\s*x\s*\d+$/i.test(String(body.size))) {
            const frame = parseImageSize(body.size);
            if (frame) {
                const ratio = nearestModelRatio(`${frame.width}x${frame.height}`, model) || '1:1';
                const key = body.resolution
                    ? snapResolution(body.resolution, model)
                    : inferResolution(frame, model);
                const tier = key === '3k' ? '4K' : String(key ?? '1k').toUpperCase();
                delete body.size;
                body.aspect_ratio = ratio;
                body.resolution = tier;
                frameAdapted = true;
            }
        }
    }

    if (isNanoBananaName(model) || SEEDREAM.test(model)) {
        if (body.size && /^\d+\s*x\s*\d+$/i.test(String(body.size))) {
            const frame = parseImageSize(body.size);
            if (frame) {
                const ratio = nearestModelRatio(`${frame.width}x${frame.height}`, model)
                    || (frame.width === frame.height ? '1:1' : 'auto');
                const tier = body.resolution
                    ? body.resolution
                    : resolutionTierForFrame(frame, model);
                delete body.size;
                body.aspect_ratio = ratio;
                if (tier) body.resolution = tier;
                frameAdapted = true;
            }
        }
    }

    const keep = new Set([
        'model', 'prompt', 'images', 'videos', 'audios', 'source', 'webhook_url',
        'response_format', 'async', ...epicaiAllowedParams(model),
    ]);
    const out = {};
    for (const [key, value] of Object.entries(body)) {
        if (!keep.has(key)) continue;
        if (value === undefined || value === null || value === '') continue;
        out[key] = value;
    }
    return { body: out, frameAdapted };
}

/**
 * The body of one picture request for one backend.
 *
 * RouterAI and the other OpenAI-shaped gateways take the body as it is; EpicAI gets its own
 * adaptation of the references, the frame and the parameter allow-list.
 * @param {object|string|null} backend
 * @param {object} body
 * @param {{ references?: string[]|null, mask?: string|null }} [options]
 * @returns {{ body: object, frameAdapted: boolean }}
 * @exports
 * @ai.hint pure
 */
export function imageBodyForBackend(backend, body, options = {}) {
    if (!isEpicaiBackend(backend)) return { body, frameAdapted: false };
    return epicaiImageBody(backend, body, options);
}

/**
 * The body of the SVG task of Nano Banana 3 on `/images/generations`.
 *
 * RouterAI names the mode `task: "svg"` and the source pictures `input_references`; EpicAI
 * names them `task_type: "svg"` and `images` (data URIs or URLs). The answer of RouterAI
 * carries the SVG and a PNG preview; the caller keeps the SVG document.
 * @param {{ model: string, prompt: string, size?: string|null, references?: string[],
 *   backend?: object|null }} params
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function svgTaskBody({ model, prompt, size = null, references = [], backend = null } = {}) {
    const epicai = isEpicaiBackend(backend);
    const body = {
        model: modelForBackend(backend, model),
        prompt: String(prompt ?? ''),
    };
    if (epicai) body.task_type = 'svg';
    else body.task = 'svg';
    const aspect = normalizeVectorRatio(size);
    if (aspect) body.aspect_ratio = aspect;
    if (Array.isArray(references) && references.length) {
        if (epicai) {
            body.images = references.slice(0, 14);
        } else {
            body.input_references = references.map((url) => ({
                type: 'image_url',
                image_url: { url },
            }));
        }
    }
    return body;
}

/**
 * Keep only the base64 payloads that carry an SVG document.
 *
 * The SVG task of RouterAI answers with two files — the editable SVG and a PNG preview —
 * and the preview is not the document that was asked for.
 * @param {string[]} payloads
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function svgPayloads(payloads) {
    const out = [];
    for (const payload of Array.isArray(payloads) ? payloads : []) {
        if (typeof payload !== 'string' || !payload.trim()) continue;
        const bytes = Buffer.from(payload, 'base64');
        const head = bytes.subarray(0, 1024).toString('utf8').replace(/^\uFEFF/, '').trimStart();
        if (/^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head))) {
            out.push(payload);
        }
    }
    return out;
}

/**
 * Extract an SVG document from the text of a model answer.
 *
 * The model may wrap the document in an XML/HTML fence or add a line of prose before it. The
 * root `<svg>` element is what is kept: from the opening `<svg` to the closing `</svg>` (or
 * the self-closing root when the drawing has no children). A data URL of `image/svg+xml` is
 * decoded as well.
 * @param {string|null|undefined} text
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function extractSvgDocument(text) {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    const dataUrl = /^data:image\/svg\+xml((?:;[^,]*)?),([\s\S]+)$/i.exec(raw);
    if (dataUrl) {
        try {
            return /;base64/i.test(dataUrl[1])
                ? Buffer.from(dataUrl[2], 'base64').toString('utf8')
                : decodeURIComponent(dataUrl[2]);
        } catch {
            // Fall through to searching for the markup itself.
        }
    }
    const lower = raw.toLowerCase();
    const start = lower.indexOf('<svg');
    if (start === -1) return null;
    const close = lower.indexOf('</svg>', start);
    if (close !== -1) return raw.slice(start, close + '</svg>'.length).trim();
    const selfClosing = /^<svg\b[^>]*\/>/i.exec(raw.slice(start));
    return selfClosing ? selfClosing[0] : null;
}

/**
 * Map a requested vector aspect ratio to the nearest supported ratio. The request may name the
 * shape any way a caller does it: `4:3`, `1024x768`, `1.33`, `landscape`, `a4`. The vector gateway
 * only answers to its own list, so the shape is rounded to the closest ratio there.
 * @param {string|null|undefined} ratio
 * @returns {string|null}
 */
export function normalizeVectorRatio(ratio) {
    const value = String(ratio ?? '').trim().toLowerCase();
    if (!value || value === 'auto') return null;
    if (VECTOR_RATIOS.includes(value)) return value;
    return nearestAspect(value, VECTOR_RATIOS);
}

/**
 * Build the JSON body accepted by /images/generations for the selected model family.
 *
 * The fields are the ones the model really takes: the frame (`size`, `resolution`, `aspect_ratio`),
 * the quality, the format, the background and the seed. A field the model does not know stays out
 * of the request — the gateway drops what it does not serve, but a field that is there and wrong
 * costs the whole request.
 * @param {{ model: string, prompt: string, size?: string|null, quality?: string|null,
 *   n?: number|null, format?: string|null, background?: string|null, references?: string[]|null,
 *   resolution?: string|null, sizeHint?: 'auto'|'always'|'never', seed?: number|null,
 *   compression?: number|null, frameCount?: number|null, frameDurationMs?: number|null,
 *   mask?: string|null }} request
 * @returns {object}
 */
export function generationBody({ model, prompt, size = null, quality = null, n = null, format = null,
    background = null, references = null, resolution = null, sizeHint = 'auto', seed = null,
    compression = null, frameCount = null, frameDurationMs = null, mask = null }) {
    const body = { model, prompt };
    const profile = imageModelProfile(model);
    // How many pictures one request may carry: the model has a ceiling of its own.
    const count = Number.isSafeInteger(n) && n > 1 ? Math.min(n, Math.max(1, profile.maxImages ?? 1)) : null;
    if (Array.isArray(references) && references.length) {
        body.input_references = references.map((url) => ({ type: 'image_url', image_url: { url } }));
    }
    // The mask of the area to repaint: only the gpt-image family takes it, and only together
    // with a source picture.
    if (profile.mask && mask && Array.isArray(references) && references.length) {
        body.mask = { image_url: { url: mask } };
    }
    if (isSvgRequest({ model, format })) {
        // A free-frame family draws the vector on the frame it is handed, so a pixel frame stays a
        // pixel frame. A ratio-only vector model (recraft) knows no such field and is tuned by
        // `aspect_ratio` alone; collapsing a frame into a ratio there would drop information it has
        // no field for, and inventing a `size` it rejects costs the whole request.
        const asked = String(size ?? '').trim();
        const frame = /^\d+\s*x\s*\d+$/.test(asked) && profile.customSizes
            ? asked.replace(/\s+/g, '')
            : null;
        // The frame is still the model's own frame: a vector call is validated like any other, so
        // a source that names 810x810 is asked as 816x816. The document answers by its own geometry.
        if (frame) body.size = sameAspectImageSize(frame, model) || frame;
        else {
            const aspect = normalizeVectorRatio(size);
            if (aspect) body.aspect_ratio = aspect;
        }
        if (count) body.n = count;
        body[imageFormatField(model)] = 'svg';
        const svgModel = svgConversionModel(model);
        if (svgModel) body.svg = svgModel;
        body.prompt = withSizeHint(prompt, body, model, sizeHint);
        return body;
    }
    const fields = imageSizeFields(size, model, resolution);
    if (fields.size) body.size = fields.size;
    else if (!fields.resolution && !fields.aspect_ratio) {
        const frame = imageRequestSize(size, model, resolution);
        if (frame) body.size = frame;
    }
    if (fields.resolution) body.resolution = fields.resolution;
    if (fields.aspect_ratio) body.aspect_ratio = fields.aspect_ratio;
    body.prompt = withSizeHint(prompt, body, model, sizeHint);
    if (!profile.keepProSuffix) {
        const sizePair = body.size?.split('x').map((part) => parseInt(part || '0', 10));
        if (sizePair?.[0] <= 1024 && sizePair?.[1] <= 1024) body.model = body.model?.replace(/\-pro$/, '') || body.model;
    }
    if (count) body.n = count;
    const fmt = resolveImageFormat({ model, format });
    if (fmt) body[imageFormatField(model)] = fmt;
    const backgroundField = backgroundValue({ model, format: fmt, background });
    if (backgroundField) body.background = backgroundField;
    // The quality of the picture: only the models that take the field get one.
    const level = imageQualityValue({ model, quality });
    if (level) body.quality = level;
    // The seed makes the answer repeatable — only the models that keep it.
    if (profile.seed && Number.isSafeInteger(seed) && seed >= 0) body.seed = seed;
    // The degree of compression of a jpeg or a webp.
    if (profile.outputCompression && Number.isSafeInteger(compression) && compression >= 0 && compression <= 100
        && (fmt === 'jpeg' || fmt === 'webp')) body.output_compression = compression;
    // The frames of an animated GIF.
    if (profile.gif && fmt === 'gif') {
        if (Number.isSafeInteger(frameCount) && frameCount >= 2 && frameCount <= 16) body.frame_count = frameCount;
        if (Number.isSafeInteger(frameDurationMs) && frameDurationMs >= 20 && frameDurationMs <= 2000) {
            body.frame_duration_ms = frameDurationMs;
        }
    }
    return body;
}

export { parseAspectToken };
