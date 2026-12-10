/**
 * @file src/openai/responses.js
 * @module openai/responses
 * @purpose The Responses API on the side of the pictures: the tool that draws, the pictures
 *          that come back, and the refusal that hides in the body of an answer.
 *
 *   The request itself is the body of the house (`@u2ai/shared/openai-responses`): the
 *   builder of the request and the reader of the answer are the same in every package of
 *   the house. What is left here is what belongs to the pictures — the built-in tool of
 *   the API that draws them, the pictures that come back in the answer, and the refusal
 *   that a gateway puts into the body of a `200`.
 *
 * @depends @u2ai/shared/openai-errors, @u2ai/shared/openai-responses
 * @usedBy openai/client
 * @exports imageGenerationTool, responsesImagePayloads, responsesOutputText, responsesError
 * @ai.tags openai, responses, images
 * @ai.hint io
 */

import { ApiError, bodyStatus } from '@u2ai/shared/openai-errors';
import { outputText } from '@u2ai/shared/openai-responses';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The built-in picture tool of the Responses API.
 *
 * The tool draws the picture itself, so the frame travels in the `size` field of the tool and
 * the format in `output_format`. `partial_images` asks the host for the intermediate frames,
 * which the caller may use as a progress hint.
 * @param {{ format?: string|null, size?: string|null, background?: string|null, quality?: string|null,
 *   partialImages?: number|null }} [params]
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function imageGenerationTool({ format = null, size = null, background = null, quality = null, partialImages = null } = {}) {
    const tool = { type: 'image_generation' };
    if (format) tool.output_format = format;
    if (size) tool.size = size;
    if (background) tool.background = background;
    if (quality) tool.quality = quality;
    if (Number.isInteger(partialImages) && partialImages > 0) tool.partial_images = partialImages;
    return tool;
}

/**
 * The base64 pictures of a Responses answer.
 *
 * The host puts a finished picture into `output[].result` of an `image_generation_call` item;
 * a partial frame (the intermediate images of a stream) is not a result and is skipped here.
 * @param {object} answer
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function responsesImagePayloads(answer) {
    const output = Array.isArray(answer?.output) ? answer.output : [];
    const payloads = [];
    for (const item of output) {
        if (item?.type !== 'image_generation_call') continue;
        if (item?.status === 'failed' || item?.error) continue;
        const result = item?.result;
        if (typeof result !== 'string' || !result.trim()) continue;
        payloads.push(result.trim());
    }
    return payloads;
}

/**
 * The text of a Responses answer: the `output_text` field, or the concatenation of the
 * `output_text` parts of the output items.
 * @param {object} answer
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function responsesOutputText(answer) {
    return outputText(answer);
}

/**
 * The error of a Responses answer, when the host answered with one instead of a picture.
 *
 * The Images API reports a refusal in the body of a 200 answer; the Responses API reports it
 * the same way, so the body has to be checked before the answer is read as a picture.
 *
 * The status of the refusal is taken from the body when the body names one: a gateway that
 * hides a `402` in the `code` of the error object means it the same way as a `402` on the
 * status line.
 * @param {object} answer
 * @param {string} [route] the route name for the message
 * @returns {ApiError|null}
 * @exports
 * @ai.hint pure
 */
export function responsesError(answer, route = 'responses') {
    if (!isRecord(answer)) return null;
    if (answer.error == null && answer.status !== 'failed') return null;
    const payload = isRecord(answer.error) ? answer.error : {};
    const message = typeof answer.error === 'string'
        ? answer.error
        : (typeof payload.message === 'string' ? payload.message : 'The gateway returned an error answer.');
    const sizeError = /\b(?:invalid\s+size|minimum\s+(?:pixel|image)\s+budget|below the current minimum pixel budget)\b/i.test(message);
    const status = bodyStatus(answer);
    return new ApiError(`${route}: ${message}`, {
        code: sizeError ? 'IMAGE_SIZE_ERROR' : 'HTTP_ERROR',
        status: Number.isInteger(status) ? status : (Number.isInteger(payload.status) ? payload.status : null),
        apiCode: payload.code ?? null,
        apiType: payload.type ?? null,
        param: payload.param ?? null,
    });
}
