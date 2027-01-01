/**
 * @file src/commands/compose.js
 * @module commands/compose
 * @purpose `ai-image compose`: blend pictures on one canvas or place them next to each other.
 * @depends image/compose, commands/common
 * @exports run
 * @ai.tags cli, compose, blend, join, extend
 * @ai.hint keep
 */

import path from 'node:path';
import { composeImages, normalizeFit, normalizeLayout, COMPOSE_FITS, COMPOSE_LAYOUTS } from '../image/compose.js';
import { BLEND_MODES } from '../image/blend.js';
import {
    engineOf,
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
    const files = options.positionals.filter(Boolean);
    if (files.length < 2) {
        throw usageError('Give at least two pictures: `ai-image compose base.png top.png --out result.png`.');
    }
    const layout = normalizeLayout(options.layout ?? 'blend');
    if (!layout) {
        throw usageError(`The layout must be one of: ${COMPOSE_LAYOUTS.join(', ')}. Got "${options.layout}".`);
    }
    if (options.fit && !normalizeFit(options.fit)) {
        throw usageError(`The fit must be one of: ${COMPOSE_FITS.join(', ')}. Got "${options.fit}".`);
    }
    if (options.blend) {
        for (const token of String(options.blend).split(',').map((item) => item.trim()).filter(Boolean)) {
            const mode = String(token).toLowerCase();
            const known = BLEND_MODES.includes(mode)
                || ['source-over', 'over', 'plus', 'linear-dodge', 'minus', 'linear-burn', 'stretch'].includes(mode);
            if (!known) throw usageError(`Unknown blend mode "${token}". Known: ${BLEND_MODES.join(', ')}.`);
        }
    }
    const width = numberOption(options.width, '--width', { min: 1 });
    const height = numberOption(options.height, '--height', { min: 1 });
    const gap = numberOption(options.gap, '--gap', { min: 0, max: 1024 }) ?? 0;
    const cols = numberOption(options.cols, '--cols', { min: 1, max: 64 });
    const x = numberOption(options.x, '--x', { min: null, max: null });
    const y = numberOption(options.y, '--y', { min: null, max: null });
    const size = options.size ?? null;
    if (size && !/^\d+\s*[xх*]\s*\d+$/i.test(String(size).trim())) {
        throw usageError(`The size must be WxH, got "${size}".`);
    }
    const first = path.resolve(cwd, files[0]);
    const output = options.out
        ? path.resolve(cwd, options.out)
        : path.join(path.dirname(first), `${path.parse(first).name}-compose.png`);

    const plan = {
        command: 'compose',
        files,
        output: path.relative(cwd, output).split(path.sep).join('/'),
        layout,
        blend: options.blend ?? 'normal',
        opacity: options.opacity ?? '100',
        fit: options.fit ?? 'auto',
        width,
        height,
        size,
        extend: options.extend === true,
        anchor: options.anchor ?? 'center',
        gap,
        cols,
        color: options.color ?? 'transparent',
    };
    if (options.dryRun) return reportPlan({ options, renderer }, plan);

    const result = await composeImages({
        files,
        output,
        layout,
        blend: options.blend ?? null,
        opacity: options.opacity ?? null,
        fit: options.fit ?? null,
        width,
        height,
        size,
        extend: options.extend === true,
        anchor: options.anchor ?? 'center',
        gap,
        cols,
        color: options.color ?? 'transparent',
        x,
        y,
        cwd,
        engine: engineOf({ options, config }),
        maxBytes: config?.limits?.maxImageBytes ?? null,
    });
    return reportResult({ options, renderer }, {
        command: 'compose',
        layout: result.layout,
        fit: result.fit,
        blend: result.blend,
        width: result.width,
        height: result.height,
        items: result.items,
        files: [path.relative(cwd, path.resolve(cwd, result.rel)).split(path.sep).join('/')],
        text: `${result.layout}: ${result.width}x${result.height}`,
    });
}
