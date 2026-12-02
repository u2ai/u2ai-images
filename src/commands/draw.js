/**
 * @file src/commands/draw.js
 * @module commands/draw
 * @purpose `ai-image draw`: the local drawing of a picture — the shapes and the text of a
 *          decorative layer, without a model.
 *
 *   The drawing is described as JSON: the size, the background and the list of the shapes.
 *   The answer is a PNG on the disk.
 *
 * @depends image/draw, commands/common
 * @exports run
 * @ai.tags cli, draw, image
 * @ai.hint keep
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { drawPicture, DRAW_SHAPES } from '../image/draw.js';
import {
    localTarget,
    reportPlan,
    reportResult,
    usageError,
} from './common.js';

/**
 * Read the description of the drawing.
 *
 * The description is JSON: the caller names the file, or gives it in the argument. A
 * description that is not JSON is a refusal, not a picture with nothing in it.
 * @param {{ options: object, cwd: string }} ctx
 * @returns {Promise<object>}
 */
async function readDrawing({ options, cwd }) {
    const file = options.positionals[0];
    const text = file
        ? await readFile(path.resolve(cwd, file), 'utf8').catch(() => null)
        : null;
    if (text === null) {
        throw usageError('Give the drawing: `ai-image draw drawing.json` '
            + 'or `ai-image draw "{\\"width\\": 800, \\"shapes\\": []}"`.');
    }
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        return parsed;
    } catch (error) {
        throw usageError(`The drawing is not a JSON object: ${error.message}`);
    }
}

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const drawing = await readDrawing({ options, cwd });
    const shapes = Array.isArray(drawing.shapes) ? drawing.shapes : [];
    for (const shape of shapes) {
        const kind = String(shape?.kind ?? '').trim().toLowerCase();
        if (!DRAW_SHAPES.includes(kind)) {
            throw usageError(`The shape must be one of: ${DRAW_SHAPES.join(', ')}. Got "${kind}".`);
        }
    }
    const output = localTarget({ options, cwd, input: options.positionals[0] ?? 'drawing.json', suffix: 'draw' });

    const plan = {
        command: 'draw',
        width: drawing.width ?? null,
        height: drawing.height ?? null,
        background: drawing.background ?? null,
        shapes: shapes.length,
        output: path.relative(cwd, output).split(path.sep).join('/'),
    };
    if (options.dryRun) return reportPlan({ options, renderer }, plan);

    const result = await drawPicture({ drawing, output, cwd });
    return reportResult({ options, renderer }, {
        command: 'draw',
        files: [result.rel],
        width: result.width,
        height: result.height,
        text: `the picture was drawn: ${result.width}x${result.height}`,
    });
}
