/**
 * @file src/model/vector.js
 * @module model/vector
 * @purpose The model that draws a vector document, and the prompt it draws it with.
 *
 *   The house picks the model: the pin of the config (`vectorModel`) wins, then the first
 *   model of the house's own lists that knows how to write a document, then the Sunburst of
 *   OpenAI — the model that takes `output_format: svg`.
 *
 *   **The redirect.** A picture model that cannot write a document (the seedream, the
 *   riverflow) is redirected to the model that writes one: the redirect of the model
 *   (`redirect.models`, the Sunburst by built-in) first, then the vector model of the
 *   house. The Nano Banana of Google draws the document through the SVG task of the images
 *   route (or its text route where the task is missing), and its redirect is the fallback
 *   when that route fails. A model the house does not know is trusted — a user who names a
 *   vector model knows what it is.
 *
 * @depends model/profiles, model/redirect
 * @usedBy commands/generate, commands/vectorize, image/vectorize, stages/vectorize,
 *          roles/processor, agent/tools
 * @exports DEFAULT_VECTOR_MODEL, VECTOR_PROMPT, SVG_TEXT_RULES, canDrawDocument, vectorModelFor,
 *          vectorModelForRequest, vectorModelChain
 * @ai.tags model, vector
 * @ai.hint pure
 */

import { DEFAULT_VECTOR_MODEL, imageModelFamily, imageModelProfile } from './profiles.js';
import { redirectChain } from './redirect.js';

/**
 * The instruction that turns a picture into a vector document.
 *
 * The gpt-image family paints the picture and the conversion model writes the document,
 * while the Nano Banana family writes the document itself through the text route of the
 * API. Either way the prompt has to ask for a document and not for a picture.
 *
 * **Прозрачность — часть задания.** Растр с прозрачным фоном (логотип, знак, капля) — это
 * фигура на пустоте, и документ должен быть фигурой на пустоте: без фона, без
 * прямоугольника, без холста. Модель рисует картинку целиком: холст холста, а прозрачные
 * места становятся чёрным прямоугольником — и картинка, что должна была стать знаком,
 * становится чёрным квадратом.
 *
 * **Размер — как в оригинале.** Модель увеличивает маленький растр до большого холста и
 * обводит пустоту. Холст документа — те же пропорции и та же ширина, что у источника.
 */
/**
 * The rule for live text in an SVG document.
 *
 * The picture models tend to emit CSS classes without their `<style>` block or an external
 * font import, and the document then opens with invisible or wrongly sized letters. The
 * attributes on the `<text>` element are self-contained and open anywhere.
 * @type {string}
 * @exports
 * @ai.hint pure
 */
export const SVG_TEXT_RULES = 'For text in the SVG: do not use CSS classes or <style> blocks '
    + 'and do not import external fonts; set font-family="Arial, Helvetica, sans-serif", '
    + 'font-size, font-weight, fill and letter-spacing directly as attributes on every <text> '
    + 'element. Keep every letter of the source text complete and readable around the circle.';

export const VECTOR_PROMPT = 'Draw this as a vector SVG document: the same shapes, the same '
    + 'colours, the same proportions, and no raster parts. '
    + 'The transparent background of the source stays transparent: there is no background '
    + 'rectangle, no filled canvas, and no shape where the source is empty — the drawing is '
    + 'only the object itself, on nothing. '
    + 'The width, the height and the viewBox of the document are the width, the height and '
    + 'the viewBox of the source picture, in its own pixels: the drawing is not enlarged and '
    + 'not padded. '
    + SVG_TEXT_RULES
    + ' '
    + 'The result is an SVG file that a browser opens as it is.';

/**
 * May this model draw a document?
 *
 * The house knows what the families do: the gpt-image family takes `output_format: svg`
 * (and the recraft vector family its own `image_format: svg`), the Nano Banana family has
 * the SVG task of the images route (or writes the document as text where that task is
 * missing), while the seedream and the riverflow are picture models and carry no document
 * mode. A model the house does not know is trusted — it may be a vector model of another
 * vendor.
 * @param {string|null|undefined} model
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function canDrawDocument(model) {
    const name = String(model ?? '').trim();
    if (!name) return false;
    if (imageModelFamily(name) === 'generic') return true;
    return imageModelProfile(name).vector === true;
}

/**
 * The model that draws a vector document for the house.
 *
 * The pin of the config wins when it can draw a document; a pinned model that cannot (a
 * picture model of the house) is redirected to one that does. Then the first model of the
 * house's own lists that knows how to write a document, then the Sunburst of OpenAI.
 *
 * @param {object|null} config the configuration of the run
 * @returns {string} the id of the model
 * @exports
 * @ai.hint pure
 */
export function vectorModelFor(config = null) {
    const pinned = String(config?.vectorModel ?? '').trim();
    if (pinned && canDrawDocument(pinned)) return pinned;
    const groups = config?.purpose?.models ?? {};
    for (const list of Object.values(groups)) {
        if (!Array.isArray(list)) continue;
        for (const model of list) {
            const name = String(model ?? '').trim();
            if (name && imageModelProfile(name).vector) return name;
        }
    }
    return DEFAULT_VECTOR_MODEL;
}

/**
 * The model that really draws the document of the request.
 *
 * The model named by the caller (`--image-model`, the role) is kept when it can draw a
 * document. A model that cannot (the Nano Banana of Google, the seedream) is redirected: the
 * redirect of the model first (`redirect.models`, the Sunburst by built-in), then the vector
 * model of the house. A chain of redirects is followed to a model that can draw; a loop ends
 * in the vector model of the house.
 * @param {object|null} config the configuration of the run
 * @param {string|null} [model] the model asked for; null keeps the model of the house
 * @returns {string} the id of the model
 * @exports
 * @ai.hint pure
 */
export function vectorModelForRequest(config = null, model = null) {
    let current = String(model ?? '').trim() || null;
    const seen = new Set();
    for (let hop = 0; hop < 8; hop++) {
        if (!current) return vectorModelFor(config);
        if (canDrawDocument(current)) return current;
        if (seen.has(current)) break;
        seen.add(current);
        current = redirectChain(config, current)[0] ?? null;
    }
    return vectorModelFor(config);
}

/**
 * The models to try for a document, in order: the model of the request (or the redirect of
 * the one that cannot draw), then the redirect of the one that failed, then the model of the
 * house as the last word.
 *
 * A document that does not open is not a document: the vectorizer asks the next model of this
 * chain when the answer of the first one is broken, and the target of the run is written only
 * when a document opens.
 * @param {object|null} config
 * @param {string|null} [model]
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function vectorModelChain(config = null, model = null) {
    const chain = [];
    const push = (name) => {
        const id = String(name ?? '').trim();
        if (id && !chain.includes(id)) chain.push(id);
    };
    const first = vectorModelForRequest(config, model);
    push(first);
    // Follow the redirect of the first model to the end: the fallback of the fallback is
    // still a model that may answer the document.
    const seen = new Set([first]);
    let current = first;
    for (let hop = 0; hop < 8; hop++) {
        const next = redirectChain(config, current)[0] ?? null;
        if (!next || seen.has(next)) break;
        push(next);
        seen.add(next);
        current = next;
    }
    push(vectorModelFor(config));
    return chain;
}
