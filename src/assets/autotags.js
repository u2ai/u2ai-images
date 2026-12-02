/**
 * @file src/assets/autotags.js
 * @module assets/autotags
 * @purpose The tags of a new asset, named by a model that looks at it.
 *
 *   A picture that goes into the library is worth a few words: the words are what the next
 *   run searches for, and a picture without them is a picture nobody finds. A person may
 *   write the words by hand — and the model writes them when the flag says so.
 *
 *   The model is a **small** one: it sees the picture and answers with a few words. It is a
 *   cheap request, and it is paid for once — at the moment the asset goes into the library.
 *
 *   The rule of the flag: `assets.autoTags` is off by default, because a paid request that
 *   nobody asked for is a surprise. With the flag on, the tags of the model are added to the
 *   tags of the person, and the person still has the last word — the tags are merged, not
 *   replaced.
 *
 *   **A model that fails is not a failure of the run.** The tags stay as they were, the
 *   picture goes into the library anyway, and the answer says that the model said nothing.
 *
 * @depends node:path, node:fs/promises, agent/ask, agent/schemas, assets/tags, openai/images
 * @usedBy commands/assets, agent/tools
 * @exports TAGGER_INSTRUCTIONS, tagAsset, autoTagsFor
 * @ai.tags assets, tags, vision
 * @ai.hint io
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { askRole } from '../agent/ask.js';
import { ASSET_TAGS_SCHEMA } from '../agent/schemas.js';
import { normalizeTags } from './tags.js';
import { sniffImage } from '../openai/images.js';

/**
 * The instructions of the namer of the tags.
 *
 * The model sees one picture and answers with words. The words are for a person who looks
 * for the picture later, so they are the plain words of the picture and not the words of the
 * design.
 */
export const TAGGER_INSTRUCTIONS = `You name the assets of a library. You see one picture and you answer with the words that lead to it later.

Answer with:
- tags — at most five short words, lower case, one word each: what the picture shows, what it is for, and what it looks like. "fox", "logo", "dark", "flat". Not the words of the design ("premium", "modern"), and not the name of the file.
- description — one sentence: what the picture shows and what it may be used for.

Answer with nothing else. When the picture shows nothing that a word may name, answer with an empty list of tags and a plain description.`;

/**
 * The tags and the description of an asset, named by the model.
 *
 * @param {{ client: object, config?: object|null, file: string, model?: string|null,
 *   cwd?: string, signal?: AbortSignal|null }} options
 * @returns {Promise<{ tags: string[], description: string, model: string|null, errors: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function tagAsset({
    client, config = null, file, model = null, cwd = process.cwd(), signal = null,
}) {
    const empty = { tags: [], description: '', model: model ?? null, errors: [] };
    if (!client?.responses) return { ...empty, errors: ['no text model is configured'] };

    const { readFile } = await import('node:fs/promises');
    const abs = path.isAbsolute(String(file ?? '')) ? String(file) : path.resolve(cwd, String(file ?? ''));    const bytes = await readFile(abs).catch(() => null);
    if (!bytes) return { ...empty, errors: ['the file of the asset is not readable'] };

    const kind = sniffImage(bytes);
    const used = model ?? config?.assets?.tagModel ?? config?.roles?.assetTagger?.model ?? config?.model ?? null;
    try {
        const answer = await askRole({
            client,
            model: used,
            instructions: TAGGER_INSTRUCTIONS,
            input: [
                {
                    type: 'input_text',
                    text: 'Name this picture for a library of the assets.',
                },
                { type: 'input_image', image_url: `data:${kind.mime};base64,${bytes.toString('base64')}` },
            ],
            schema: ASSET_TAGS_SCHEMA,
            name: 'tags',
            signal,
            effort: config?.reasoning?.effort ?? null,
        });
        if (!answer.data) {
            return { ...empty, model: used, errors: answer.errors ?? ['the answer is not JSON'] };
        }
        return {
            tags: normalizeTags(Array.isArray(answer.data.tags) ? answer.data.tags : []),
            description: String(answer.data.description ?? '').trim().slice(0, 240),
            model: used,
            errors: answer.valid ? [] : answer.errors,
        };
    } catch (error) {
        return { ...empty, model: used, errors: [error?.message ?? String(error)] };
    }
}

/**
 * The tags of an asset, with the tags of the model added to the tags of the person.
 *
 * The tags of the model are added only when the flag says so, and the tags of the person
 * come first: the person knows what the asset is for, and the model only sees the picture.
 * @param {{ client: object, config?: object|null, file: string, model?: string|null,
 *   tags?: string[]|string, cwd?: string, signal?: AbortSignal|null }} options
 * @returns {Promise<{ tags: string[], description: string, model: string|null, errors: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function autoTagsFor({
    client, config = null, file, model = null, tags = [], cwd = process.cwd(), signal = null,
}) {
    const mine = normalizeTags(tags);
    if (config?.assets?.autoTags !== true) {
        return { tags: mine, description: '', model: null, errors: [] };
    }
    const named = await tagAsset({ client, config, file, model, cwd, signal });
    if (!named.tags.length && !named.description) {
        return { ...named, tags: mine };
    }
    return { ...named, tags: normalizeTags([...mine, ...named.tags]) };
}
