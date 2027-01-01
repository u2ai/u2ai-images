/**
 * @file src/agent/subagent.js
 * @module agent/subagent
 * @purpose Handing the work of the images to a sub-agent: a separate thread that speaks the
 *          voice of the images.
 *
 *   The images system has no text models of its own: the text work is the work of the
 *   sub-agent. So a role of the pictures — the planner, the corrector, the editor of a
 *   vector document, the drawer, the decorator — is not a function that calls a model and
 *   reads its answer. It is a **contract** that the sub-agent speaks.
 *
 *   The sub-agent carries no role of its own. Everything it is comes from here: the
 *   **contract** of the role (the instructions and the schema of the answer), the **goal**
 *   of the work, the **files** it may touch, and the **rights** it has inside the project.
 *   The sub-agent asks this process to run a tool, and this process runs it with its own
 *   executor, its own rules and its own map of the run.
 *
 *   The big texts of the hand-over travel in **shared memory**: one buffer the parent
 *   writes and the thread reads. The buffer also carries the flag of cancellation: the
 *   parent sets it, and the thread winds down without a message round trip.
 *
 *   What comes back is the report of the sub-agent and the **data** of its answer: the
 *   object of the schema of the role, checked before it was accepted.
 *
 * @depends @u2ai/subagent, roles/contracts, agent/tool-specs
 * @usedBy roles/*, commands/process
 * @exports createImageSpawner, imageSubagentNote, imageRoleNames
 * @ai.tags roles, images, subagent, delegation, threads
 * @ai.hint keep
 */

import { runSubAgent } from '@u2ai/subagent';
import { createSharedBlock, sharedAvailable } from '@u2ai/shared/shared';
import { encodeForModel } from '@u2ai/shared/model-format';
import { IMAGE_ROLE_NAMES, IMAGES_NAMESPACE, imageNamespace, roleContract } from '../roles/contracts.js';
import { toolSpecs } from './tool-specs.js';

/** The names of the roles the images may hand to a sub-agent. @exports */
export const imageRoleNames = IMAGE_ROLE_NAMES;

/**
 * The rule that tells a role when to hand the work over.
 *
 * @param {string[]} names the roles the system may hand to
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function imageSubagentNote(names = []) {
    const list = Array.isArray(names) ? names : [];
    if (!list.length) return '';
    return [
        'The text work of the images is the work of a sub-agent: the roles of the pictures are',
        'contracts, and a contract is spoken by a separate thread with its own conversation.',
        'When the work needs the mind of a model and not the hands of a tool, hand it over.',
        'Name the role, the task and the reason. The sub-agent does not see this conversation,',
        'so the task has to say everything it needs — the files, what is wrong and what the',
        'result has to be.',
        'The sub-agent inherits the tools of the images and the rights of this process: it works',
        'in the same project, and the pictures it makes are written by the same code.',
    ].join('\n');
}

/**
 * The spawner of a sub-agent of the images.
 *
 * The spawner builds the spec out of the contract of the role and the goal of the work,
 * starts the thread and waits for the report. The tools of the sub-agent are the tools of
 * this process: the sub-agent asks, this process runs.
 *
 * @param {{ config?: object|null, cwd?: string, env?: object, tools?: object|null,
 *   client?: object|null, model?: string|null, effort?: string|null, baseURL?: string|null,
 *   apiKey?: string|null, transport?: string|null, maxTurns?: number|null,
 *   memoryDir?: string|null, signal?: AbortSignal|null, onEvent?: Function|null }} options
 * @returns {(args: object) => Promise<object>} the answer of the role
 * @exports
 * @ai.hint io
 */
export function createImageSpawner({
    config = null,
    cwd = process.cwd(),
    env = process.env,
    tools = null,
    client = null,
    model = null,
    effort = null,
    baseURL = null,
    apiKey = null,
    transport = null,
    maxTurns = null,
    memoryDir = null,
    signal = null,
    onEvent = null,
} = {}) {
    return async function spawn(args = {}) {
        const role = String(args?.role ?? '').trim();
        const goal = String(args?.goal ?? args?.task ?? '').trim();
        const reason = String(args?.reason ?? '').trim();
        if (!role) throw new Error('subagent: назовите роль, которую наследует суб-агент.');
        if (!goal) throw new Error('subagent: задача пуста — напишите, что именно нужно сделать.');
        if (!IMAGE_ROLE_NAMES.includes(role)) {
            throw new Error(`subagent: неизвестная роль «${role}» (доступны: ${IMAGE_ROLE_NAMES.join(', ')}).`);
        }

        // The contract of the role: the images system knows it, and the sub-agent speaks
        // it. The caller may name another schema — a role that answers with something of
        // its own — and then the named one wins.
        const contract = roleContract(role);
        const schema = args?.schema ?? contract?.schema ?? null;
        const schemaName = String(args?.schemaName ?? contract?.schemaName ?? 'response').trim() || 'response';
        // The tools of the images: their specifications travel with the spec, so the model
        // knows the arguments of every call.
        const specs = toolSpecs(config?.tools);
        const names = specs.map((spec) => String(spec?.name ?? '')).filter(Boolean);
        // The tools the namespace declares: the description, the schema of the arguments
        // and whether the tool writes.
        const toolMap = {};
        for (const spec of specs) {
            toolMap[spec.name] = {
                description: spec.description,
                parameters: spec.parameters,
                write: false,
            };
        }

        // The shared memory of the hand-over: the instructions and the notes travel in one
        // buffer when the thread transport can carry it. A process gets the texts inside
        // the spec — shared memory does not cross processes.
        const askedTransport = String(args?.transport ?? transport ?? 'thread').trim().toLowerCase() === 'process'
            ? 'process'
            : 'thread';
        const useShared = askedTransport === 'thread' && sharedAvailable();
        const notes = String(args?.notes ?? '');
        const shared = useShared ? createSharedBlock({ instructions: '', notes }) : null;

        const report = await runSubAgent({
            spec: {
                name: `images:${role}-${Date.now().toString(36)}`,
                role: {
                    // The role of the spec is the **executor**: the contract of the role —
                    // the instructions and the schema of the answer — lives in the
                    // namespace of the images.
                    name: `${IMAGES_NAMESPACE}:${role}`,
                    instructions: '',
                    tools: names,
                    schema: null,
                    schemaName: 'response',
                    // The answer of the roles of the images is an **object**, and the
                    // channel of the tool is the one that works with the tools: the model
                    // calls the schema with the answer.
                    schemaChannel: 'tool',
                },
                goal,
                reason,
                files: Array.isArray(args?.files) ? args.files : [],
                rights: { cwd, write: true },
                budget: { maxTurns: Math.min(maxTurns ?? 8, 8) },
                output: {
                    maxOutputTokens: config?.maxOutputTokens ?? null,
                    models: config?.models ?? {},
                    // The roles of the images answer with an object and write nothing: the
                    // gate of the write is the business of the tools, not of the text.
                    writeGate: false,
                },
                model: {
                    model: String(args?.model ?? model ?? config?.model ?? '').trim(),
                    baseURL: String(baseURL ?? config?.baseURL ?? '').trim(),
                    apiKey: String(apiKey ?? config?.apiKey ?? '').trim(),
                    effort: String(args?.effort ?? effort ?? config?.reasoning?.effort ?? '').trim() || null,
                },
                // The namespace of the images: the contracts of the roles, the
                // specifications of the tools and the facilities of the pictures.
                namespaces: {
                    [IMAGES_NAMESPACE]: imageNamespace({
                        tools: toolMap,
                        facilities: [
                            'images.generate',
                            'images.edit',
                            'media.decode',
                            'media.info',
                            'media.frames',
                            'media.encode',
                            'assets.search',
                            'assets.add',
                            'assets.use',
                        ],
                        // The contract of the role that is spoken now: the schema of the
                        // answer of this ask, when the caller named one.
                        roles: {
                            [role]: {
                                instructions: contract?.instructions ?? '',
                                schema,
                                schemaName,
                            },
                        },
                    }),
                },
                context: {
                    notes: shared ? '' : notes,
                    parts: Array.isArray(args?.parts) ? args.parts : [],
                },
                shared: shared?.buffer ?? null,
                memory: { dir: memoryDir ?? '', enabled: Boolean(memoryDir) },
            },
            transport: askedTransport,
            signal,
            onCancel: shared ? () => shared.cancel() : null,
            onEvent: typeof onEvent === 'function' ? onEvent : null,
            // The tools are the tools of this process: the sub-agent asks, this process runs.
            onCall: async (call) => {
                if (!tools || typeof tools.execute !== 'function') {
                    throw new Error(`The tool ${call?.name} is not available here.`);
                }
                const answer = await tools.execute(call?.name, call?.arguments ?? {});
                if (answer === null || answer === undefined) return '';
                if (typeof answer === 'string') return answer;
                try {
                    return encodeForModel(answer).text;
                } catch {
                    return String(answer);
                }
            },
        });

        return {
            ok: report?.ok === true,
            role,
            name: report?.name ?? '',
            turns: Number(report?.turns ?? 0),
            // **The data of the answer**: the object of the schema of the role. The role
            // answered with the contract of the images, and the object is checked.
            data: report?.data ?? null,
            // The problems of the answer: a broken answer is named, not taken.
            problems: Array.isArray(report?.problems) ? report.problems : [],
            report: String(report?.report ?? ''),
            error: report?.error ?? null,
            stopped: String(report?.stopped ?? 'failed'),
            files: Array.isArray(report?.files) ? report.files : [],
        };
    };
}
