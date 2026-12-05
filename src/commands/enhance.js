/**
 * @file src/commands/enhance.js
 * @module commands/enhance
 * @purpose `ai-image enhance`: enlarge a picture with the model of the house.
 * @depends image/enhance, commands/common, model/purpose, openai/client
 * @exports run
 * @ai.tags cli, enhance, upscale
 * @ai.hint keep
 */

import path from 'node:path';
import { enhancePicture, ENHANCE_SCALES } from '../image/enhance.js';
import { resolvePurposeModel } from '../model/purpose.js';
import {
    createCommandClient,
    engineOf,
    localTarget,
    numberOption,
    reportPlan,
    reportResult,
    signPictures,
    usageError,
} from './common.js';

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string, env?: object }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const env = ctx.env ?? process.env;

    const input = options.positionals[0];
    if (!input) {
        throw usageError('Give the picture: `ai-image enhance photo.png --scale 2`.');
    }
    const scale = numberOption(options.scale ?? options.factor, '--scale', { min: 1, max: 16 })
        ?? 2;
    const output = localTarget({ options, cwd, input, suffix: 'enhanced', ext: '.png' });
    const model = options.imageModel ?? resolvePurposeModel(config, 'upscale') ?? null;

    const plan = {
        command: 'enhance',
        input,
        output: path.relative(cwd, output).split(path.sep).join('/'),
        scale,
        model,
        scales: ENHANCE_SCALES.join(', '),
    };
    if (options.dryRun) return reportPlan({ options, renderer }, plan);

    const client = await createCommandClient({ config, env, renderer, options, cwd });
    try {
        const result = await enhancePicture({
            client,
            config,
            input: path.resolve(cwd, input),
            output,
            scale,
            model,
            format: 'png',
            cwd,
            engine: engineOf({ options, config }),
            maxBytes: config?.limits?.maxImageBytes ?? null,
        });
        const geometry = result.geometry;
        // The contract of the project: the pictures of this run and where they lie.
        await signPictures({
            cwd,
            config,
            files: [path.relative(cwd, path.resolve(cwd, output)).split(path.sep).join('/')],
            renderer,
            extra: { command: 'enhance', model: result.model ?? null },
        });
        return reportResult({ options, renderer }, {
            command: 'enhance',
            scale,
            model: result.model,
            width: result.width,
            height: result.height,
            frame: `${result.width}x${result.height}`,
            input: `${geometry.input.width}x${geometry.input.height}`,
            files: [path.relative(cwd, path.resolve(cwd, output)).split(path.sep).join('/')],
            text: `the picture is enlarged: ${geometry.origWidth}x${geometry.origHeight} → ${result.width}x${result.height}`,
        });
    } finally {
        client.close();
    }
}
