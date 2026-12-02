/**
 * @file src/commands/filter.js
 * @module commands/filter
 * @purpose `ai-image filter`: the local filters of a picture — the blur, the sharpen, the change
 *          of the colours and the grey.
 *
 *   These are the edits that **no model is paid for**: they are filters of the raster, and
 *   the same filter in every engine. So the command costs nothing and takes no time, and it
 *   is the answer to the edits that do not need a mind.
 *
 * @depends image/filters, commands/common
 * @exports run
 * @ai.tags cli, filter, image
 * @ai.hint keep
 */

import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { applyFilter, FILTER_NAMES } from '../image/filters.js';
import {
    engineOf,
    localTarget,
    numberOption,
    reportPlan,
    reportResult,
    usageError,
} from './common.js';

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const input = options.positionals[0];
    if (!input) {
        throw usageError('Give the picture: `ai-image filter picture.png --filter blur --radius 2`.');
    }
    const filter = String(options.filter ?? '').trim().toLowerCase();
    if (!filter) {
        throw usageError(`Name the filter: one of ${FILTER_NAMES.join(', ')}.`);
    }
    if (!FILTER_NAMES.includes(filter)) {
        throw usageError(`The filter must be one of: ${FILTER_NAMES.join(', ')}. Got "${filter}".`);
    }

    const radius = numberOption(options.radius, '--radius', { min: 0, max: 100 });
    const amount = numberOption(options.amount, '--amount', { min: 0, max: 100 });
    const brightness = numberOption(options.brightness, '--brightness', { min: 0, max: 200 });
    const saturation = numberOption(options.saturation, '--saturation', { min: 0, max: 200 });
    const hue = numberOption(options.hue, '--hue', { min: 0, max: 200 });
    const output = localTarget({ options, cwd, input, suffix: filter });

    const plan = {
        command: 'filter',
        input,
        filter,
        output: path.relative(cwd, output).split(path.sep).join('/'),
        radius,
        amount,
        brightness,
        saturation,
        hue,
    };
    if (options.dryRun) return reportPlan({ options, renderer }, plan);

    const result = await applyFilter({
        input: path.resolve(cwd, input),
        filter,
        cwd,
        radius,
        amount,
        brightness,
        saturation,
        hue,
        engine: engineOf({ options, config }),
    });
    if (!result.changed) {
        renderer.line('warn', `The picture was not filtered: ${result.reason}.`);
        return 1;
    }
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, result.bytes);
    return reportResult({ options, renderer }, {
        command: 'filter',
        filter,
        changed: true,
        files: [path.relative(cwd, output).split(path.sep).join('/')],
        text: `the picture was filtered: ${filter}`,
    });
}
