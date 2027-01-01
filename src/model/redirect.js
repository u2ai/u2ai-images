/**
 * @file src/model/redirect.js
 * @module model/redirect
 * @purpose The redirect of a model: the other model that answers when the model of the request
 *          cannot do the work or the work failed.
 *
 *   The redirect is not the fallback of a refusal: the fallback chain is the ladder of the
 *   models when a host refuses the model itself (an unknown id, a cap of the day). The
 *   redirect is the answer of two other questions:
 *
 *   1. **The model cannot do the work.** A picture model that does not write a document
 *      (the Nano Banana of Google, the seedream, the riverflow) cannot vectorize: the
 *      document goes to the model that writes one (the Sunburst of OpenAI).
 *   2. **The operation failed.** The network broke, the host answered 500 or the answer was
 *      not the answer: the same work goes to the model the redirect of the failed one names.
 *
 *   The map is built in and may be changed by the configuration: `redirect.models` names the
 *   model of the redirect for a model, and `redirect.enabled: false` turns every redirect off.
 *
 * @depends model/profiles
 * @usedBy model/vector, openai/client, roles/vectorizer
 * @exports MODEL_REDIRECTS, redirectTarget, redirectChain
 * @ai.tags model, redirect, fallback
 * @ai.hint pure
 */

import { DEFAULT_VECTOR_MODEL } from './profiles.js';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * The bare name of a model: the part after the vendor prefix.
 * @param {string} model
 * @returns {string}
 * @ai.hint pure
 */
function bareName(model) {
    const name = textOf(model);
    const at = name.lastIndexOf('/');
    return at === -1 ? name : name.slice(at + 1);
}

/**
 * The built-in redirect of a model: the model that answers when this one cannot do the work
 * or the work failed.
 *
 * The Nano Banana of Google draws the document through the SVG task of the images route
 * (or its text route where the task is missing); when it cannot answer (the route is
 * unavailable, the answer carries no document or the host fails), the Sunburst of OpenAI
 * answers — it is the second model of every purpose and the model that takes
 * `output_format: svg`. The keys are the bare names: the lookup matches the model with or
 * without its vendor prefix.
 * @type {Readonly<Record<string, string>>}
 */
export const MODEL_REDIRECTS = Object.freeze({
    'gemini-nano-banana-3': DEFAULT_VECTOR_MODEL,
    'gemini-nano-banana-3-ext': DEFAULT_VECTOR_MODEL,
    'nano-banana-3': DEFAULT_VECTOR_MODEL,
    'nano-banana-3-ext': DEFAULT_VECTOR_MODEL,
});

/**
 * The model of the redirect of one model, if there is one.
 *
 * The list of the configuration (`redirect.models`) wins over the built-in map: a model may be
 * pointed to another model of the house. The keys may be bare or prefixed with the vendor.
 * @param {object|null} config
 * @param {string|null|undefined} model
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function redirectTarget(config, model) {
    if (config?.redirect?.enabled === false) return null;
    const name = textOf(model);
    if (!name) return null;
    const map = isRecord(config?.redirect?.models) ? config.redirect.models : {};
    const own = textOf(map[name]) || textOf(map[bareName(name)]);
    if (own) return own;
    const built = MODEL_REDIRECTS[name] ?? MODEL_REDIRECTS[bareName(name)] ?? null;
    return built || null;
}

/**
 * The chain of the redirect of one model: the model the request goes to when the model of the
 * request cannot do the work or the work failed. A model without a redirect has an empty chain.
 * @param {object|null} config
 * @param {string|null|undefined} model
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function redirectChain(config, model) {
    const target = redirectTarget(config, model);
    if (!target || target === textOf(model)) return [];
    return [target];
}
