/**
 * @file src/roles/prompt-editor.js
 * @module roles/prompt-editor
 * @purpose The editor of a prompt: a text model that looks at the picture and writes the words
 *          the picture model has to hear.
 *
 *   A picture model is not a reader. It has no memory of the picture of the last run, and the
 *   words of the operator are addressed to a person, not to it: "дорисовать доску по углам
 *   (кроме слева-сверху)" says nothing about which corners are empty, what the board looks
 *   like, and what has to stay untouched. The model then guesses — and it guesses wrongly:
 *   it forgets the corner it was asked for, or it removes the piece it was not asked to touch.
 *
 *   So the words of the operator are read by a text model that *sees* the picture, and the
 *   picture model gets a prompt written for it: what to change, where, what to keep exactly as
 *   it is, and what the result has to look like.
 *
 * @depends agent/ask, agent/effort, agent/schemas
 * @usedBy openai/client
 * @exports PROMPT_EDITOR_INSTRUCTIONS, PROMPT_EDITOR_SCHEMA, formatPicturePrompt, editPrompt
 * @ai.tags roles, prompts, images
 * @ai.hint io
 */

import { askRole } from '../agent/ask.js';
import { effortFor } from '../agent/effort.js';

/**
 * The instructions of the editor of a prompt.
 *
 * The editor never draws and never answers about the picture itself: it writes the brief for
 * the model that draws. The brief has three parts, and the order matters — the model reads it
 * from the top, so the task comes first, then the scope of the change, then the promise of
 * what stays.
 */
export const PROMPT_EDITOR_INSTRUCTIONS = `You are the prompt editor of a picture model. You do not draw: you write the brief that the picture model will read, so that it does exactly what the operator asked and nothing more.

You see the picture the operator wants changed, and you read what the operator wrote about it. Your job is to turn the two into one precise instruction for the picture model.

What your brief must contain:

1. THE TASK — the change itself, in one or two sentences, in the words of the picture model. Say what has to change, and where in the frame. Name the place concretely: "the bottom-right corner of the frame", "the top edge of the board", not "the missing part". If the operator named a place by exception ("except the top-left corner"), say plainly which corners ARE to be filled and that the named one is not.

2. WHAT TO KEEP — an explicit list of the things that must survive the edit untouched: the subject itself, its shape, its texture, its colors, its markings, its perspective, its position, and the transparency of the background. Name the parts of this picture that a careless edit would ruin: the number "6" on the board, the grain of the wood, the angle of the top edge. An edit of a picture is judged by what it did NOT change.

3. HOW TO FINISH — the rule of the seam: the new part has to continue the old one. Say that the new work has to match the existing material in texture, color, lighting, and perspective, and that the boundary between the old and the new must not be visible.

Rules:
- Write in the language of the operator, and keep it short: a picture model answers to a clear brief, not to an essay. One paragraph of two to four sentences is usually right.
- Never invent a change the operator did not ask for. If the operator asked for one corner, do not write a brief that redraws the whole picture.
- Never name a detail that is not in the picture. If you cannot see the grain, do not ask for the grain.
- If the request is not about changing the picture (it is a generation from scratch), say so: the brief is then a description of the picture to draw, and the list of what to keep is empty.

Answer with JSON only:
{ "prompt": "the brief for the picture model", "scope": "the change in one short phrase", "preserve": ["what has to survive the edit"], "notes": "what you saw in the picture and what you made of the request" }
The prompt is the whole brief: the task, what to keep, and how to finish — everything the picture model needs, and nothing else.`;

/**
 * The picture of an edit: what the editor of a prompt has to see.
 *
 * The editor is the one who looks at the picture — the picture model gets the words only. So
 * the picture travels to the editor as a data URI, and the mime type of the source is named
 * with it: a host that does not know the type refuses the picture.
 * @param {{ filename: string, mime: string, bytes: Buffer }} file
 * @returns {{ mime: string, dataUrl: string }}
 * @exports
 * @ai.hint pure
 */
export function pictureForEditor(file) {
    const mime = String(file?.mime ?? 'image/png').trim() || 'image/png';
    const bytes = Buffer.isBuffer(file?.bytes) ? file.bytes : Buffer.from(file?.bytes ?? []);
    return { mime, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
}

const string = { type: 'string' };
const strings = { type: 'array', items: string };

/**
 * The answer of the editor of a prompt.
 */
export const PROMPT_EDITOR_SCHEMA = {
    type: 'object',
    properties: {
        prompt: { ...string, description: 'The brief for the picture model.' },
        scope: { ...string, description: 'The change itself, in one short phrase.' },
        preserve: {
            ...strings,
            description: 'What has to survive the edit untouched; empty when nothing has to be kept.',
        },
        notes: { ...string, description: 'What the editor saw and what it made of the request.' },
    },
    required: ['prompt', 'scope', 'preserve', 'notes'],
    additionalProperties: false,
};

/**
 * The brief of a picture model: the task, the promise of what stays, and the rule of the seam.
 *
 * The picture model answers to a brief with three parts. The order is the order of the
 * attention: the task first, then the scope of what may change, then the promise of what
 * stays. The constraint about the untouched parts comes last because it is the rule that
 * decides whether the edit is good.
 *
 * The list of what to keep is added only when the brief does not already say it: a brief
 * that names the preserved parts in its own words does not need them twice, and a model that
 * reads the same instruction twice reads it as an emphasis — and overdoes it.
 * @param {{ task: string, preserve?: string[], guard?: string|null }} options
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function formatPicturePrompt({ task, preserve = [], guard = null } = {}) {
    const parts = [];
    const head = String(task ?? '').trim();
    if (head) parts.push(head);
    const keep = (Array.isArray(preserve) ? preserve : [])
        .map((item) => String(item ?? '').trim())
        .filter(Boolean);
    // The brief of the editor names the preserved parts in its own words already: the list is
    // added only when the brief says nothing about them.
    const saysAlready = keep.length && /\b(сохрани|остав|keep|preserve|не измен|не трог)\w*/i.test(head);
    if (keep.length && !saysAlready) {
        parts.push(`Keep exactly as they are: ${keep.join('; ')}.`);
    }
    if (guard) parts.push(String(guard).trim());
    return parts.join('\n\n');
}

/**
 * Ask the text model to write the brief for the picture model.
 *
 * The text model sees the picture: without the eyes of the editor the brief would be a
 * guess. A model that cannot be asked (no text model, no key, a refusal) is not a failure of
 * the run: the words of the operator go to the picture model as they are.
 * @param {{ client: object|null, config?: object|null, prompt: string, image?: { mime: string, dataUrl: string }|null,
 *   model?: string|null, signal?: AbortSignal|null }} options
 * @returns {Promise<{ prompt: string, scope: string, preserve: string[], notes: string,
 *   edited: boolean, model: string|null }>}
 * @exports
 * @ai.hint io
 */
export async function editPrompt({
    client = null, config = null, prompt, image = null, model = null, signal = null,
}) {
    const asked = String(prompt ?? '').trim();
    const usedModel = model
        ?? config?.roles?.promptEditor?.model
        ?? config?.roles?.default?.model
        ?? config?.model
        ?? null;
    if (!client?.responses || !usedModel || !asked) {
        return { prompt: asked, scope: '', preserve: [], notes: '', edited: false, model: null };
    }
    const input = image
        ? [
            {
                role: 'user',
                content: [
                    {
                        type: 'input_text',
                        text: `The operator asks:\n${asked}\n\nLook at the picture and write the brief for the picture model.`,
                    },
                    { type: 'input_image', image_url: image.dataUrl },
                ],
            },
        ]
        : [
            {
                role: 'user',
                content: [
                    {
                        type: 'input_text',
                        text: `The operator asks:\n${asked}\n\nWrite the brief for the picture model.`,
                    },
                ],
            },
        ];
    try {
        const answer = await askRole({
            client,
            model: usedModel,
            instructions: PROMPT_EDITOR_INSTRUCTIONS,
            input,
            schema: PROMPT_EDITOR_SCHEMA,
            name: 'brief',
            signal,
            effort: effortFor({ config, role: 'promptEditor' }),
            // The contract of the role: the sub-agent of the house speaks it.
            role: 'promptEditor',
        });
        if (!answer.data || typeof answer.data.prompt !== 'string' || !answer.data.prompt.trim()) {
            return { prompt: asked, scope: '', preserve: [], notes: answer.errors.join('; '), edited: false, model: usedModel };
        }
        const preserve = Array.isArray(answer.data.preserve)
            ? answer.data.preserve.map((item) => String(item ?? '').trim()).filter(Boolean)
            : [];
        return {
            prompt: answer.data.prompt.trim(),
            scope: String(answer.data.scope ?? '').trim(),
            preserve,
            notes: String(answer.data.notes ?? '').trim(),
            edited: true,
            model: usedModel,
        };
    } catch (error) {
        // The editor is a help, not a gate: the words of the operator go as they are.
        return {
            prompt: asked,
            scope: '',
            preserve: [],
            notes: error?.message ?? String(error),
            edited: false,
            model: usedModel,
        };
    }
}
