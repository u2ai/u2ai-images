/**
 * @file src/agent/executor.js
 * @module agent/executor
 * @purpose The executor of the images: the tools of the system, run for the sub-agent.
 *
 *   A sub-agent never touches a file by itself: it asks the parent to run a tool, and the
 *   parent runs it with its own rights and its own rules. So the images system needs an
 *   **executor** — the bridge between the calls of the sub-agent and the tools of the
 *   pictures.
 *
 *   The answer of a tool is an **object**: `{ files, model, route }` for a made picture,
 *   `{ file, width, height }` for a cut one. The sub-agent reads answers as text, so the
 *   executor gives it the JSON of the object: the model sees the path of the picture it
 *   made, and the parent keeps the object for itself.
 *
 *   A tool that fails is a fact of the work, not the end of the cycle: the failure is
 *   answered as the text of the tool, and the model reads it and goes on.
 *
 * @depends none
 * @usedBy agent/subagent
 * @exports createImageExecutor
 * @ai.tags house, images, executor, tools
 * @ai.hint io
 */

import { toolSpecs } from './tool-specs.js';
import { encodeForModel } from '@u2ai/shared/model-format';

/**
 * The executor of the tools of the images.
 *
 * @param {{ tools?: object, config?: object|null }} options
 *   `tools` is the toolset of the images: it answers `execute(name, args)`.
 * @returns {{ execute: Function, specs: Function, names: Function }}
 * @exports
 * @ai.hint io
 */
export function createImageExecutor({ tools = null, config = null } = {}) {
    /**
     * Run one tool of the images.
     *
     * @param {string} name the name of the tool
     * @param {object} args the arguments of the call
     * @returns {Promise<string>} the answer of the tool, as text
     * @ai.hint io
     */
    const execute = async (name, args = {}) => {
        if (!tools || typeof tools.execute !== 'function') {
            throw new Error(`The tool ${name} is not available here.`);
        }
        const answer = await tools.execute(name, args ?? {});
        // The answer of a tool is an object; the sub-agent reads text.
        if (answer === null || answer === undefined) return '';
        if (typeof answer === 'string') return answer;
        try {
            return encodeForModel(answer).text;
        } catch {
            return String(answer);
        }
    };

    return {
        execute,
        /**
         * The specifications of the tools: what the model is told about them.
         * @param {object} [toolsConfig] the switches of the tools
         * @returns {object[]}
         */
        specs(toolsConfig = config?.tools) {
            return toolSpecs(toolsConfig ?? {});
        },
        /**
         * The names of the tools the executor may run.
         * @returns {string[]}
         */
        names() {
            return typeof tools?.toolNames === 'function' ? tools.toolNames() : [];
        },
    };
}
