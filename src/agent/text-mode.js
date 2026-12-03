/**
 * @file src/agent/text-mode.js
 * @module agent/text-mode
 * @purpose The mode of the text work: through the sub-agent, or directly.
 *
 *   The images system has no text models of its own: the text work is the work of the
 *   sub-agent, and the roles of the pictures are the contracts it speaks. But a run must
 *   not break because the sub-agent is not there — a missing key, a missing package, a
 *   host that refuses.
 *
 *   So the mode is a decision, and the decision is told in the report:
 *
 *   - `'subagent'` — the text work goes through the sub-agent. The sub-agent is not there
 *     → the run says so and **stops**: the caller asked for it and deserves the truth.
 *   - `'direct'` — the text work goes through the own client of the package. This is the
 *     way back: the roles work as they always did, and the pictures are made.
 *   - `'auto'` — the sub-agent first, and the direct way when it is not there. The run
 *     says which one it used, and the report carries it.
 *
 *   The direct way is never a secret: the answer of the run names the mode it used, so a
 *   picture made without the sub-agent is a picture that says so.
 *
 * @depends none
 * @usedBy agent/ask, commands/process
 * @exports TEXT_MODES, modeOf, subagentModule, subagentAvailable, describeMode
 * @ai.tags house, images, text, mode
 * @ai.hint io
 */

/**
 * The modes of the text work.
 *
 * @type {Readonly<Record<string, string>>}
 * @exports
 */
export const TEXT_MODES = Object.freeze({
    auto: 'auto',
    direct: 'direct',
    subagent: 'subagent',
});

/**
 * The mode of the text work.
 *
 * @param {object|null} [options] `{ mode, config }`
 * @returns {string} 'auto' | 'direct' | 'subagent'
 * @exports
 * @ai.hint pure
 */
export function modeOf({ mode = null, config = null } = {}) {
    const asked = String(mode ?? '').trim().toLowerCase();
    if (asked === 'direct' || asked === 'subagent') return asked;
    const configured = String(config?.subagent?.mode ?? '').trim().toLowerCase();
    if (configured === 'direct' || configured === 'subagent') return configured;
    // The config may switch the sub-agent off entirely: then the text work is direct.
    if (config?.subagent?.enabled === false) return 'direct';
    return 'auto';
}

/**
 * The module of the sub-agent of the house, or null when there is none.
 *
 * The lookup is **late**: the module is asked for when the text work is about to happen,
 * so a package that never needs the sub-agent does not pay for it.
 *
 * @returns {Promise<object|null>}
 * @exports
 * @ai.hint io
 */
export async function subagentModule() {
    if (cached !== undefined) return cached;
    try {
        // The import is the check: a package without the sub-agent fails here.
        cached = await import('@u2ai/subagent');
    } catch {
        cached = null;
    }
    return cached;
}

/**
 * Is the sub-agent of the house there?
 *
 * @returns {Promise<boolean>}
 * @exports
 * @ai.hint io
 */
export async function subagentAvailable() {
    return Boolean(await subagentModule());
}

/** The module of the sub-agent: it is asked for once. */
let cached = undefined;

/**
 * The description of the mode, for the report of the run.
 *
 * @param {string} mode the mode of the run
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function describeMode(mode) {
    const key = String(mode ?? '').trim().toLowerCase();
    if (key === 'direct') {
        return 'The text work went through the own client of the package: the sub-agent was not asked.';
    }
    return 'The text work went through the sub-agent of the house.';
}
