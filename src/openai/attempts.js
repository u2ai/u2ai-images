/**
 * @file src/openai/attempts.js
 * @module openai/attempts
 * @purpose The choice between the answers of several attempts: which one of them is the edit.
 *
 *   A picture model is not repeatable: the same request with the same picture gives a
 *   different answer every time, and the answers differ in quality. One of them continues the
 *   picture where it was asked to, another one redraws the subject from scratch, a third one
 *   forgets the corner it was told about.
 *
 *   The house asks for a few answers and keeps the best one. "Best" is measured without a
 *   model: the edit has to keep the picture it was given. The parts of the source the task
 *   did not name have to be the very same pixels in the answer — that is what an edit is —
 *   and the answer that kept the most of them is the answer that did the task.
 *
 * @depends image/raster
 * @exports scoreAnswer, chooseBestAnswer
 * @ai.tags openai, images, attempts
 * @ai.hint pure
 */

/**
 * The score of one answer: how much of the source it kept.
 *
 * Two things are measured, and they are weighed against each other:
 *
 *   - the **kept share** — the part of the source that is still there, pixel by pixel. This is
 *     what says whether the edit was an edit;
 *   - the **filled share** — the part of the frame that the answer made opaque. A task that
 *     asks to complete a picture wants that share to grow; a task that asks to remove
 *     something wants it to shrink.
 *
 * The score is the kept share, and the filled share is reported beside it — the caller
 * decides what the task wants from it.
 * @param {{ source: Buffer, answer: Buffer, engine?: string, tolerance?: number }} options
 * @returns {Promise<{ kept: number|null, filled: number|null, score: number }>}
 * @exports
 * @ai.hint io
 */
export async function scoreAnswer({ source, answer, engine = 'auto', tolerance = 24 } = {}) {
    const { rasterAlphaShare, rasterPreservedShare } = await import('../image/raster.js');
    const kept = await rasterPreservedShare({ source, answer, engine, tolerance }).catch(() => null);
    const filled = await rasterAlphaShare({ input: answer, engine }).catch(() => null);
    // A picture that could not be measured cannot win: the score of an unknown answer is the
    // lowest one, so a measured answer always wins over it.
    const score = kept === null ? 0 : kept;
    return { kept, filled, score };
}

/**
 * The best of several answers.
 *
 * The answers are compared with the measure of the edit: the one that kept the most of the
 * source wins. When the measure cannot be made for any of them, the first answer wins — the
 * house has no ground to prefer one over another.
 * @param {{ source: Buffer, answers: string[], engine?: string, tolerance?: number }} options
 * @returns {Promise<{ payload: string, index: number, kept: number|null, filled: number|null,
 *   score: number, considered: number }>}
 * @exports
 * @ai.hint io
 */
export async function chooseBestAnswer({ source, answers = [], engine = 'auto', tolerance = 24 } = {}) {
    const list = (Array.isArray(answers) ? answers : []).filter(Boolean);
    if (!list.length) return null;
    let best = { payload: list[0], index: 0, kept: null, filled: null, score: -1 };
    for (const [index, payload] of list.entries()) {
        const bytes = Buffer.from(payload, 'base64');
        const scored = await scoreAnswer({ source, answer: bytes, engine, tolerance });
        if (scored.score > best.score) {
            best = { payload, index, ...scored };
        }
    }
    return { ...best, considered: list.length };
}
