/**
 * @file src/commands/jxl.js
 * @module commands/jxl
 * @purpose `ai-image jxl`: encode, decode and inspect JPEG XL (ISO/IEC 18181) pictures.
 *
 *   The decode side can print a PNG data URL or base64 straight to the output, so a model
 *   can see the picture without a temporary file on the disk.
 *
 * @depends node:path, node:fs/promises, image/raster, shared/media-jxl, commands/common
 * @exports run
 * @ai.tags cli, jxl, jpeg-xl, encode, decode
 * @ai.hint keep
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodeRgba, encodeRgba } from '../image/raster.js';
import {
    isJxlBytes,
    jxlDecodePng,
    jxlEncode,
    jxlInfo,
} from '@u2ai/shared/media-jxl';
import {
    engineOf,
    numberOption,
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
    const action = String(options.positionals[0] ?? '').trim().toLowerCase();
    const file = options.positionals[1] ?? null;
    if (!['encode', 'decode', 'info'].includes(action) || !file) {
        throw usageError('Use `ai-image jxl encode|decode|info <file>`.');
    }
    const abs = path.resolve(cwd, file);
    const bytes = await readFile(abs).catch(() => null);
    if (!bytes) throw usageError(`The picture ${file} is not readable.`);

    if (action === 'info') {
        if (!isJxlBytes(bytes)) throw usageError(`The file ${file} is not a JPEG XL picture.`);
        const info = await jxlInfo(bytes);
        const text = [
            `${path.relative(cwd, abs).split(path.sep).join('/')}`,
            `${info.width}x${info.height} jxl`,
            `${bytes.length} bytes`,
            `alpha: ${info.hasAlpha ? 'yes' : 'no'}`,
            info.frames > 0 ? `animation: ${info.frames} frames, ${info.duration} ms` : '',
        ].filter(Boolean).join(' · ');
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'info',
            file,
            width: info.width,
            height: info.height,
            bytes: bytes.length,
            alpha: info.hasAlpha,
            frames: info.frames,
            delays: info.delays,
            loop: info.loop,
            duration: info.duration,
            text,
        });
    }

    if (action === 'decode') {
        if (!isJxlBytes(bytes)) throw usageError(`The file ${file} is not a JPEG XL picture.`);
        const mode = String(options.as ?? '').trim().toLowerCase();
        if (mode === 'url' || mode === 'base64' || mode === 'bytes') {
            const decoded = await jxlDecodePng(bytes);
            if (mode === 'url') renderer.line('info', decoded.dataUrl);
            else if (mode === 'base64') renderer.line('info', decoded.base64);
            else renderer.line('info', `image/png ${decoded.png.length} bytes (from image/jxl ${bytes.length} bytes)`);
            return 0;
        }
        const output = options.out
            ? path.resolve(cwd, options.out)
            : path.join(path.dirname(abs), `${path.parse(abs).name}.png`);
        const decoded = await jxlDecodePng(bytes);
        await mkdir(path.dirname(output), { recursive: true });
        await writeFile(output, decoded.png);
        const rel = path.relative(cwd, output).split(path.sep).join('/');
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'decode',
            file,
            width: decoded.width,
            height: decoded.height,
            files: [rel],
            text: `the JPEG XL is decoded: ${decoded.width}x${decoded.height} → ${rel}`,
        });
    }

    // encode
    const frame = await decodeRgba(bytes, engineOf({ options, config }));
    const compression = numberOption(options.compression, '--compression', { min: 1, max: 100 }) ?? 92;
    const lossless = options.lossless === true || compression >= 100;
    const encoded = await jxlEncode(frame, { lossless, quality: compression });
    const output = options.out
        ? path.resolve(cwd, options.out)
        : path.join(path.dirname(abs), `${path.parse(abs).name}.jxl`);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, encoded);
    const rel = path.relative(cwd, output).split(path.sep).join('/');
    return reportResult({ options, renderer }, {
        command: 'jxl',
        action: 'encode',
        file,
        width: frame.width,
        height: frame.height,
        lossless,
        bytes: encoded.length,
        files: [rel],
        text: `the picture is encoded as JPEG XL (${lossless ? 'lossless' : `quality ${compression}`}): ${frame.width}x${frame.height} → ${rel}`,
    });
}
