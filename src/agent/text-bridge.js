/**
 * @file src/agent/text-bridge.js
 * @module agent/text-bridge
 * @purpose The bridge of the text work: the own client of the package asks the sub-agent.
 *
 *   The images system has no text models of its own: the text work is the work of the
 *   sub-agent, and the roles of the pictures are the **contracts** it speaks. So the client
 *   of the pictures is wrapped, and the wrap changes one thing: a **text** request goes to
 *   the sub-agent, and the answer comes back as it was.
 *
 *   The picture requests do not change: the images of the pictures go to the API of the
 *   pictures, and they always did.
 *
 *   The bridge is narrow on purpose:
 *
 *   - it works only when the request carries the **contract** of a role — the name of the
 *     role, the schema of the answer and the instructions. A request without a contract is
 *     a request of the package, and it goes as it always did;
 *   - it falls back to the own client when the sub-agent is not there or when it does not
 *     answer with the object of the contract. A run must not break because the sub-agent
 *     is missing;
 *   - it says which way it went: the report of the run names the mode.
 *
 * @depends agent/subagent, agent/text-mode
 * @usedBy commands/common
 * @exports withTextBridge, textBridge
 * @ai.tags house, images, text, bridge
 * @ai.hint io
 */

import { describeMode, modeOf } from './text-mode.js';
import { createImageSpawner } from './subagent.js';

/**
 * The wrap of the client of the pictures.
 *
 * The client keeps its shape: `responses.create`, `responses.text`, `images.generate`,
 * `images.edit` and the rest. Only the **text** requests change — and only those that
 * carry the contract of a role.
 *
 * @param {{ client: object, config?: object|null, cwd?: string, env?: object,
 *   tools?: object|null, mode?: string|null, onEvent?: Function|null }} options
 * @returns {{ client: object, mode: string, notes: string[] }}
 * @exports
 * @ai.hint io
 */
export function withTextBridge({ client, config = null, cwd = process.cwd(), env = process.env, tools = null, mode = null, onEvent = null } = {}) {
    const way = modeOf({ mode, config });
    const notes = [];
    if (way === 'direct' || !client?.responses?.create) {
        return { client, mode: 'direct', notes };
    }

    const spawn = createImageSpawner({
        config,
        cwd,
        env,
        tools,
        model: config?.model ?? null,
        effort: config?.reasoning?.effort ?? null,
        baseURL: config?.baseURL ?? null,
        apiKey: config?.apiKey ?? null,
        transport: config?.subagent?.transport ?? null,
        maxTurns: config?.subagent?.maxTurns ?? null,
        memoryDir: config?.subagent?.memoryDir ?? null,
        onEvent,
    });

    // The own client stays: it is the way back, and it serves the picture requests.
    const own = client.responses.create.bind(client.responses);
    let used = 'direct';

    const bridged = {
        ...client,
        responses: {
            ...client.responses,
            /**
             * Ask the model for a text.
             *
             * A request that carries the **contract** of a role goes to the sub-agent; every
             * other request goes to the own client, as it always did.
             *
             * @param {object} request the request of the API
             * @param {object} [options] the options of the request
             * @returns {Promise<object>} the answer of the API
             * @ai.hint io
             */
            async create(request = {}, options = {}) {
                const contract = request?.contract ?? null;
                if (!contract?.role) {
                    return await own(request, options);
                }
                // The contract is **not** a field of the API: it is the address of the role
                // for the house, and it never goes on the wire.
                const { contract: _drop, ...wire } = request;
                const answer = await spawn({
                    role: contract.role,
                    goal: goalOf(request?.input),
                    notes: notesOf(request?.input),
                    model: request?.model ?? null,
                    effort: request?.effort ?? null,
                    schema: contract.schema ?? request?.text?.schema ?? null,
                    schemaName: contract.schemaName ?? 'response',
                    parts: partsOf(request?.input),
                });
                if (answer?.data) {
                    used = 'subagent';
                    // The answer of the sub-agent comes back as the answer of the API: the
                    // text of it is the JSON of the object, so the house reads it the way it
                    // reads every answer.
                    const text = JSON.stringify(answer.data);
                    return {
                        status: 'completed',
                        output_text: text,
                        output: [{
                            type: 'message',
                            content: [{ type: 'output_text', text }],
                        }],
                    };
                }
                // A role that answers with **text** and not with an object: the report of
                // the sub-agent is the answer.
                if (!contract.schema && answer?.report) {
                    used = 'subagent';
                    const text = String(answer.report);
                    return {
                        status: 'completed',
                        output_text: text,
                        output: [{
                            type: 'message',
                            content: [{ type: 'output_text', text }],
                        }],
                    };
                }
                // The sub-agent did not answer with the object of the contract: the run goes
                // on with the own client, and the reason is named.
                const reason = answer?.problems?.length
                    ? answer.problems.join('; ')
                    : (answer?.error ?? 'the sub-agent gave no answer');
                notes.push(`The sub-agent did not answer the role ${contract.role}: ${reason}. `
                    + 'The own client of the package answered instead.');
                return await own(wire, options);
            },
        },
    };

    return {
        client: bridged,
        /**
         * The way the text work went: 'subagent' when the sub-agent answered, 'direct'
         * when the own client of the package answered.
         * @returns {string}
         */
        get mode() {
            return used;
        },
        notes,
    };
}

/**
 * The text of the request of a role: the goal of the work.
 *
 * @param {unknown} input the input of the request
 * @returns {string}
 * @ai.hint pure
 */
export function goalOf(input) {
    if (typeof input === 'string') return input.trim();
    if (!Array.isArray(input)) return '';
    const parts = [];
    for (const item of input) {
        if (typeof item === 'string') {
            parts.push(item);
            continue;
        }
        if (item?.type === 'input_text' && typeof item.text === 'string') {
            parts.push(item.text);
            continue;
        }
        if (item?.type === 'message') {
            for (const part of Array.isArray(item.content) ? item.content : []) {
                if (part?.type === 'input_text' && typeof part.text === 'string') parts.push(part.text);
            }
        }
    }
    return parts.join('\n\n').trim();
}

/**
 * The notes of the request: the texts that are not the goal.
 *
 * @param {unknown} input the input of the request
 * @returns {string}
 * @ai.hint pure
 */
export function notesOf(input) {
    if (!Array.isArray(input)) return '';
    const parts = [];
    for (const item of input) {
        if (item?.type === 'input_text' && typeof item.text === 'string') parts.push(item.text);
    }
    return parts.join('\n\n').trim();
}

/**
 * The parts of the request: the pictures that travel with it.
 *
 * @param {unknown} input the input of the request
 * @returns {object[]}
 * @ai.hint pure
 */
export function partsOf(input) {
    if (!Array.isArray(input)) return [];
    const parts = [];
    for (const item of input) {
        if (item?.type === 'input_image') parts.push(item);
        if (item?.type === 'message' && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part?.type === 'input_image') parts.push(part);
            }
        }
    }
    return parts;
}

/**
 * The description of the mode, for the report of the run.
 *
 * @param {string} mode the mode of the run
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export { describeMode };
