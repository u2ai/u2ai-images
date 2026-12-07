/**
 * @file src/acp/profile-images.js
 * @module acp/profile-images
 * @purpose The profile of the images: the picture agent of the house, speaking the Agent
 *          Client Protocol.
 *
 *   The images system has no text models of its own: the text work is the work of the
 *   sub-agent, and the roles of the pictures are the **contracts** it speaks. So the
 *   profile of the images is:
 *
 *   - the catalogue of its tools — the pictures, the vector documents, the decoration and
 *     the registry of the assets;
 *   - the roles as contracts — the instructions and the schema of the answer;
 *   - the executor — the tools of the images, and the **sub-agent** for the text.
 *
 *   So an editor that speaks ACP and opens the images agent gets the picture specialist
 *   of the house, and the text of it is spoken by the sub-agent — the same way the CLI
 *   speaks it.
 *
 * @depends agent/tool-specs, agent/subagent, roles/contracts, acp/profile
 * @usedBy cli, acp/index
 * @exports createImagesProfile, IMAGES_MODES
 * @ai.tags acp, profile, images
 * @ai.hint io
 */

import { toolSpecs } from '../agent/tool-specs.js';
import { createProfile } from '@u2ai/shared/acp-profile';
import { acpInputParts } from '@u2ai/shared/acp-protocol';

/**
 * The modes of the images: the ways the agent may work.
 *
 * | Режим | Что делает |
 * |---|---|
 * | `ask` | читает и отвечает; ничего не меняет |
 * | `plan` | роль `planner`: стратегия картинки публикуется как `plan` протокола |
 * | `image` | роль `generator`: делает картинку своими инструментами |
 * | `auto` | по умолчанию: план, потом картинка |
 *
 * @type {ReadonlyArray<Readonly<{ id: string, name: string, description: string }>>}
 * @exports
 */
export const IMAGES_MODES = Object.freeze([
    Object.freeze({ id: 'ask', name: 'Ask', description: 'Read the project and answer. Nothing is changed.' }),
    Object.freeze({ id: 'plan', name: 'Plan', description: 'Plan the picture and show the plan.' }),
    Object.freeze({ id: 'image', name: 'Image', description: 'Make the picture with the tools of the images.' }),
    Object.freeze({ id: 'auto', name: 'Auto', description: 'Plan the picture and make it.' }),
]);

/**
 * The role of the images behind each mode of the protocol.
 *
 * The mode says how the agent works; the role says **who** works. The roles of the images
 * — `planner`, `corrector`, `svgEditor`, `svgDrawer`, `decorator`, `promptEditor` — are
 * **contracts**, и говорит их суб-агент.
 */
const ROLE_OF_MODE = Object.freeze({
    ask: 'viewer',
    plan: 'planner',
    image: 'svgDrawer',
    auto: 'planner',
});

/**
 * Create the profile of the images.
 *
 * @param {{ config?: object|null, cwd?: string, env?: object, model?: string|null,
 *           effort?: string|null, client?: object|null, tools?: object|null,
 *           spawn?: Function|null }} [options]
 *   `spawn` — спавнер суб-агента: `async (args) => {}`. По умолчанию —
 *   `createImageSpawner` пакета.
 * @returns {object} the profile
 * @exports
 * @ai.hint io
 */
export function createImagesProfile({
    config = null,
    cwd = process.cwd(),
    env = process.env,
    model = null,
    effort = null,
    client = null,
    tools = null,
    spawn = null,
} = {}) {
    /**
     * The catalogue of the tools: the tools of the pictures, cut by the configuration.
     *
     * @returns {Promise<object[]>}
     * @ai.hint io
     */
    const toolsOf = async () => {
        const list = toolSpecs(config?.tools ?? {});
        return list.map((tool) => ({
            name: tool.name,
            description: tool.description ?? '',
            parameters: tool.parameters ?? { type: 'object', properties: {} },
            category: tool.category ?? null,
        }));
    };

    /**
     * Run a tool of the images.
     *
     * @param {{ name: string, arguments?: object }} call
     * @param {{ root?: string, signal?: AbortSignal|null }} [context]
     * @returns {Promise<{ ok: boolean, output: string, summary: string, changes: object[], error: string|null }>}
     * @ai.hint io
     */
    const call = async (call, context = {}) => {
        const name = String(call?.name ?? '');
        const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};
        try {
            if (tools && typeof tools.execute === 'function') {
                const answer = await tools.execute(name, args);
                if (answer === null || answer === undefined) {
                    return { ok: true, output: '', summary: '', changes: [], error: null };
                }
                const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
                return { ok: true, output: text, summary: text.slice(0, 120), changes: [], error: null };
            }
            const { createToolset } = await import('../agent/tools.js');
            const toolset = createToolset({
                root: context.root ?? cwd,
                config: config ?? {},
                env,
                signal: context.signal ?? null,
            });
            const answer = await toolset.execute(name, args);
            const text = typeof answer === 'string' ? answer : JSON.stringify(answer ?? null);
            return { ok: true, output: text, summary: text.slice(0, 120), changes: [], error: null };
        } catch (error) {
            // Ошибка инструмента — это результат, а не падение: модель читает его и решает.
            return {
                ok: false,
                output: '',
                summary: '',
                changes: [],
                error: error?.message ?? String(error),
            };
        }
    };

    /**
     * The turn: the roles of the pictures answer through the sub-agent.
     *
     * The images system has no text models of its own, so the text of the turn goes to
     * the sub-agent with the **contract** of the role — the instructions and the schema of
     * the answer. The same spawner, the same namespace: только вызов приходит из
     * редактора, а не из командной строки.
     *
     * @param {{ prompt: string, parts?: object[], session?: object, signal?: AbortSignal|null,
     *           tools?: object[], onEvent?: Function|null }} request
     * @returns {Promise<{ text: string, stopReason?: string }>}
     * @ai.hint io
     */
    const ask = async ({ prompt, parts = [], session = null, signal = null, onEvent = null }) => {
        const mode = String(session?.mode ?? 'ask');
        const role = ROLE_OF_MODE[mode] ?? 'viewer';
        const goal = String(prompt ?? '').trim();
        if (!goal) return { text: '', stopReason: 'end_turn' };

        const spawner = typeof spawn === 'function' ? spawn : await defaultSpawner({
            config,
            cwd,
            env,
            tools,
            client,
            model,
            effort,
            signal,
            onEvent,
        });
        // The части промпта — в форме модели. The мост живёт в протоколе:
        // `acpInputParts` превращает блок редактора в `input_image` или
        // `input_text`, и субагент видит картинку как картинку.
        const modelParts = acpInputParts(parts);
        // The слова: у картинки нет текста, и она не должна потеряться в заметках.
        const words = modelParts
            .filter((part) => part.type === 'input_text')
            .map((part) => part.text)
            .filter(Boolean)
            .join('\n');
        try {
            const answer = await spawner({
                role,
                goal,
                task: goal,
                reason: 'The editor asked for it.',
                files: [],
                notes: words,
                // The картинки идут в субагента **как части**: у него есть
                // `spec.context.parts`, и картинка должна быть в запросе, а не в тексте.
                parts: modelParts,
            });
            const text = typeof answer === 'string' ? answer : String(answer?.report ?? '');
            const stopped = answer?.stopped === 'failed' ? 'refusal' : 'end_turn';
            return { text, stopReason: stopped };
        } catch (error) {
            return { text: error?.message ?? String(error), stopReason: 'refusal' };
        }
    };

    return createProfile({
        name: 'ai-image',
        title: 'Universal-AI images',
        version: '0.3.0',
        tools: toolsOf,
        call,
        ask,
        modes: async () => IMAGES_MODES.map((mode) => ({ ...mode })),
    });
}

/**
 * The spawner of the sub-agent — по умолчанию тот, что у пакета.
 *
 * @param {object} options
 * @returns {Promise<(args: object) => Promise<object>>}
 * @ai.hint io
 */
async function defaultSpawner(options) {
    const { createImageSpawner } = await import('../agent/subagent.js');
    return createImageSpawner(options);
}
