/**
 * @file src/openai/fallback.js
 * @module openai/fallback
 * @purpose The fallbacks of a request: the next model of the chain, and the recognition of the
 *          failures that ask for another model, another route or another host.
 * @depends model/fallback, image/sizing, openai/rotation
 * @exports fallbackModels, fallbackChain, withModelFallback, isRouteUnsupported, isModelUnknown,
 *          isModelLimited, isOperationFailure, isImageSizeError
 * @ai.tags openai, fallback
 * @ai.hint keep
 */

import { isModelRefusal } from '@u2ai/shared/openai-errors';
import { fallbackChain, fallbackModels, withModelFallback } from '../model/fallback.js';
import { isImageSizeError } from '../image/sizing.js';
import { FAILURE, MODEL_LIMIT_WORDS, attemptsOf } from './rotation.js';

export { fallbackChain, fallbackModels, withModelFallback, isImageSizeError };

/** The words of a host that has no money left — a refusal that is not about the route. */
const NO_CREDIT_WORDS = /insufficient\s+(?:balance|funds?|credits?|quota|money)|insufficient[_ ]quota|no\s+balance|not\s+enough\s+(?:money|credit|balance|funds)|quota\s+(?:is\s+)?exceeded|payment\s+required|out\s+of\s+(?:credit|balance|funds|money)|balance\s+is\s+(?:empty|zero|low)|не\s+достаточно\s+(?:средств|денег|баланса)|недостаточно\s+(?:средств|денег|баланса)|баланс\s+[^.]{0,40}(?:нул|пуст|законч|исчерпан)/i;

/**
 * The host does not know the route.
 *
 * A gateway that serves only the Responses API answers 404 to `/images/generations`, and
 * some of them say so in words ("not found in this api", "does not support images"). Such an
 * answer is not a failure of the request: the same request goes to another route.
 *
 * When the refusal is the aggregate of a whole rotation, the answer is yes when a host said so
 * and no host said something worse — a missing model or a broken request is not a missing route.
 * @param {import('@u2ai/shared/openai-errors').ApiError|Error} error
 * @returns {boolean}
 */
export function isRouteUnsupported(error) {
    const attempts = attemptsOf(error);
    if (attempts.length) {
        if (attempts.some((item) => item.kind === FAILURE.MODEL || item.kind === FAILURE.REQUEST
            || item.kind === FAILURE.MODEL_LIMIT || item.kind === FAILURE.NO_CREDIT
            || item.kind === FAILURE.UNAUTHORIZED)) {
            return false;
        }
        return attempts.some((item) => item.kind === FAILURE.ROUTE);
    }
    if (error?.code === 'ROUTE_UNAVAILABLE') return true;
    const message = String(error?.message ?? '');
    // A refusal that names a model is about the model, not about the route.
    if (isModelRefusal(error)) return false;
    if (/\bmodel\b/i.test(message) || /модел/i.test(message)) return false;
    // A refusal about the money or about a limit of one model is not about the route either:
    // the route works, and the answer of the fallback route would only hide the real reason.
    if (MODEL_LIMIT_WORDS.test(message)) return false;
    if (NO_CREDIT_WORDS.test(message)) return false;
    if (/not\s+found\s+in\s+this\s+api|does\s+not\s+support\s+(?:images|image)|no\s+such\s+(?:route|endpoint)|unknown\s+endpoint|unsupported\s+endpoint/i.test(message)) {
        return true;
    }
    const status = error?.status;
    return status === 404 || status === 405 || status === 501;
}

/**
 * The host has capped this model for a while.
 *
 * The account is fine and the host serves the other models, but this one is not served today:
 * the spend cap of the day, the daily limit of a vendor. Such a refusal asks for the next
 * model of the chain — and for the second door of the model: a provider of another kind may
 * serve the very same model.
 *
 * A broken request is not a cap: the request itself is wrong, and every host and every
 * provider would refuse it the same way. Other refusals do not cancel the cap: a host
 * without money and a host with a bad key say nothing about the limit of this model.
 * @param {import('@u2ai/shared/openai-errors').ApiError|Error} error
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isModelLimited(error) {
    const attempts = attemptsOf(error);
    if (attempts.length) {
        if (attempts.some((item) => item.kind === FAILURE.REQUEST)) return false;
        return attempts.some((item) => item.kind === FAILURE.MODEL_LIMIT);
    }
    const message = String(error?.message ?? '');
    if (NO_CREDIT_WORDS.test(message)) return false;
    return MODEL_LIMIT_WORDS.test(message);
}

/**
 * The host does not know the model.
 *
 * A gateway that serves another family of models answers 404 (or 400) with "model not found";
 * such an answer asks for the next model of the chain, not for another host.
 *
 * When the refusal is the aggregate of a whole rotation, the answer is yes when every host that
 * was asked said that it does not know the model. A host that is out of money says nothing about
 * the model — so a rotation that died of a lack of money does not send the run to another model.
 * @param {import('@u2ai/shared/openai-errors').ApiError|Error} error
 * @returns {boolean}
 */
export function isModelUnknown(error) {
    const attempts = attemptsOf(error);
    if (attempts.length) {
        // A broken request is broken for every model: the chain would not help.
        if (attempts.some((item) => item.kind === FAILURE.REQUEST)) return false;
        // A host that is out of money says nothing about the model — but a host that said
        // "I do not know this model" is a reason to try the next one.
        return attempts.some((item) => item.kind === FAILURE.MODEL);
    }
    if (error?.code === 'MODEL_NOT_FOUND') return true;
    if (error?.apiCode === 'model_not_found') return true;
    if (isModelRefusal(error)) return true;
    const message = String(error?.message ?? '');
    if (!/\bmodel\b/i.test(message) && !/модел/i.test(message)) return false;
    return /not\s+found|does\s+not\s+exist|unknown|unavailable|no\s+such|no\s+model|not\s+supported|не\s+найден|недоступ|не\s+существ/i.test(message);
}

/** The kinds of a refusal that another model may survive: the operation failed, not the request. */
const OPERATION_FAILURES = new Set([
    FAILURE.NETWORK, FAILURE.SERVER, FAILURE.RATE, FAILURE.OTHER,
]);

/**
 * The operation failed for a reason another model may survive.
 *
 * The network broke, the host answered 500, the host is busy or the answer was not the
 * answer: the same work may be done by another model. A refused request (400, 422) is broken
 * for every model and is not one of them; a host without money, a bad key, a missing route and
 * a cancelled run are not about the model either — those have their own doors.
 *
 * When the refusal is the aggregate of a whole rotation, the answer is yes when a host said
 * so and no host said the request itself was wrong.
 * @param {import('@u2ai/shared/openai-errors').ApiError|Error} error
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isOperationFailure(error) {
    if (!error) return false;
    if (error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.code === 'ABORT_ERR') return false;
    const attempts = attemptsOf(error);
    if (attempts.length) {
        if (attempts.some((item) => item.kind === FAILURE.REQUEST || item.kind === FAILURE.ABORT)) return false;
        return attempts.some((item) => OPERATION_FAILURES.has(item.kind));
    }
    const status = Number(error?.status ?? 0);
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 405 || status === 422) return false;
    if (status >= 500) return true;
    if (status === 408 || status === 409 || status === 425 || status === 429) return true;
    if (error?.code === 'NETWORK_ERROR' || error?.code === 'INVALID_RESPONSE' || error?.code === 'API_ERROR') return true;
    return /network|fetch failed|econnreset|etimedout|socket hang up|timed out|timeout/i.test(String(error?.message ?? ''));
}
