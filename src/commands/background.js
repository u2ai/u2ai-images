/**
 * @file src/commands/background.js
 * @module commands/background
 * @purpose `ai-image background`: remove the background of a picture.
 * @depends image/alpha, commands/common, openai/client
 * @exports run
 * @ai.tags cli, alpha, background
 * @ai.hint keep
 */

import path from 'node:path';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { alphaFormatWarning, applyGeneratedAlphaMask } from '../image/alpha.js';
import { trimPicture } from '../image/tools.js';
import {
    createCommandClient,
    localTarget,
    reportPlan,
    reportResult,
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
        throw usageError('Give the picture: `ai-image background picture.png`.');
    }
    // The background of a picture is removed by building an alpha channel: `auto` is the mode
    // that tries every way of cutting it out.
    const mode = String(options.alphaMode ?? 'auto').trim().toLowerCase();
    // The subject is what the model has to keep: the name of the object of the picture.
    const subject = String(options.subject ?? '').trim() || null;
    // The explicit prompt names what has to go (the background, the overlapping letters, the
    // neighbour object) when the generic cut-out prompt would keep them.
    const prompt = String(options.prompt ?? '').trim() || null;
    // An explicit value sets the number of model attempts. Otherwise the cut-out is asked once:
    // every additional attempt is a paid image request.
    const asked = Number.parseInt(String(options.attempts ?? '').trim(), 10);
    const attempts = options.attempts == null
        ? 1
        : Number.isSafeInteger(asked) && asked > 0 ? asked : 1;
    const output = localTarget({ options, cwd, input, suffix: 'background', ext: '.png' });

    const plan = {
        command: 'background',
        input,
        output: path.relative(cwd, output).split(path.sep).join('/'),
        mode,
        attempts,
        trim: options.trim === true,
        ...(subject ? { subject } : {}),
        ...(prompt ? { prompt } : {}),
    };
    if (options.dryRun) return reportPlan({ options, renderer }, plan);

    const warning = alphaFormatWarning(output);
    if (warning) throw usageError(warning);

    await mkdir(path.dirname(output), { recursive: true });
    const tempDir = await mkdtemp(path.join(path.dirname(output), '.ai-background-'));
    const staged = path.join(tempDir, 'result.png');
    let client = null;
    try {
        await copyFile(path.resolve(cwd, input), staged);
        client = await createCommandClient({ config, env, renderer, options, cwd });
        const result = await applyGeneratedAlphaMask({
            client,
            config,
            file: staged,
            signal: null,
            model: options.imageModel ?? null,
            alphaMode: mode,
            subject,
            attempts,
            resolution: options.resolution ?? config?.image?.resolution ?? null,
            prompt,
        });
        if (!result.changed && result.reason !== 'already') {
            throw new Error(`The background was not removed: ${result.reason}${result.error?.message ? `: ${result.error.message}` : ''}. The output was not replaced.`);
        }
        let trimmed = null;
        if (options.trim === true && (result.changed || result.reason === 'already')) {
            trimmed = await trimPicture({
                input: staged, output: staged, transparentOnly: true, cwd,
                engine: config?.image?.rasterEngine ?? 'auto',
            });
        }
        await rename(staged, output);
        return reportResult({ options, renderer }, {
            command: 'background',
            mode,
            attempts,
            changed: result.changed,
            reason: result.reason,
            ...(trimmed ? { trim: trimmed } : {}),
            ...(result.model ? { model: result.model } : {}),
            files: [path.relative(cwd, output).split(path.sep).join('/')],
            text: result.changed
                ? `the background is removed (${result.reason})${result.model ? ` by ${result.model}` : ''}${trimmed?.changed ? '; transparent margins trimmed' : ''}`
                : `the background was not removed: ${result.reason}`,
        });
    } finally {
        client?.close();
        await rm(tempDir, { recursive: true, force: true });
    }
}
