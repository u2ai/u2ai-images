/**
 * @file src/commands/b64.js
 * @module commands/b64
 * @purpose `ai-image b64`: the bytes of a picture as a data URL — the way a model can see it.
 *
 *   A model cannot read a file: it reads **bytes**. The house gives it the bytes of a
 *   picture as an image part of the request — not as a path, and not as a wall of
 *   characters in the prompt.
 *
 *   The command gives the same bytes in a form that any tool can carry: a **data URL**.
 *
 *   ```
 *   ai-image b64 logo.png
 *   → data:image/png;base64,iVBORw0KGgo...
 *   ```
 *
 *   Why a data URL and not the bare base64:
 *
 *   - it names the type of the file, so the house knows that the bytes are a picture and
 *     not a word of text;
 *   - the house **recognizes** it: a data URL in the answer of a tool is cut out of the
 *     text and given to the model as what it is — as an image, as a file, as a text. So a
 *     model that calls this command or reads a file that holds such a URL **sees the
 *     picture**, and the request does not grow by the size of the picture;
 *   - it travels anywhere: a path cannot travel, a data URL can.
 *
 *   The modes:
 *
 *   | Mode | Что печатает |
 *   |---|---|
 *   | `url` (по умолчанию) | `data:<type>;base64,<payload>` |
 *   | `base64` | только полезная нагрузка |
 *   | `bytes` | размер и тип, без полезной нагрузки |
 *
 * @depends node:path, node:fs/promises, media/image-size, commands/common
 * @exports run, pictureDataUrl, readPictureBytes
 * @ai.tags cli, images, base64
 * @ai.hint keep
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { detectMediaMime } from '@u2ai/shared/media-image-size';
import { isJxlBytes, jxlDecodePng } from '@u2ai/shared/media-jxl';
import { usageError } from './common.js';

/** The modes of the команды. */
export const B64_MODES = Object.freeze(['url', 'base64', 'bytes']);

/**
 * The bytes of a picture and its type.
 *
 * The type is **по байтам**, а не по расширению: имя файла — это утверждение, а байты —
 * это факт. A `.png` with the bytes of a jpeg is a jpeg.
 *
 * @param {string} abs the absolute path of the picture
 * @returns {Promise<{ bytes: Buffer, mime: string, size: number }>}
 * @exports
 * @ai.hint io
 */
export async function readPictureBytes(abs) {
    const bytes = await readFile(abs);
    const mime = detectMediaMime(abs, bytes) ?? 'application/octet-stream';
    return { bytes, mime, size: bytes.length };
}

/**
 * The data URL of a picture.
 *
 * @param {string} abs the absolute path of the picture
 * @returns {Promise<{ url: string, mime: string, size: number, base64: string }>}
 * @exports
 * @ai.hint io
 */
export async function pictureDataUrl(abs) {
    const { bytes, mime, size } = await readPictureBytes(abs);
    // JPEG XL is decoded to PNG before it is given to a model: providers do not take
    // `image/jxl`, and the PNG data URL is seen without a temporary file.
    if (isJxlBytes(bytes) || mime === 'image/jxl') {
        const decoded = await jxlDecodePng(bytes);
        return {
            url: decoded.dataUrl,
            mime: 'image/png',
            size: decoded.png.length,
            base64: decoded.base64,
            sourceMime: 'image/jxl',
            originalSize: size,
            converted: true,
            width: decoded.width,
            height: decoded.height,
        };
    }
    const base64 = bytes.toString('base64');
    return { url: `data:${mime};base64,${base64}`, mime, size, base64 };
}

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const file = options.positionals[0];
    if (!file) throw usageError('Give the picture: `ai-image b64 picture.png`.');

    const mode = String(options.as ?? options.format ?? 'url').trim().toLowerCase();
    if (!B64_MODES.includes(mode)) {
        throw usageError(`The mode must be one of: ${B64_MODES.join(', ')}. Got "${mode}".`);
    }

    const abs = path.resolve(cwd, file);
    if (mode === 'bytes') {
        const original = await readPictureBytes(abs).catch((error) => {
            throw usageError(`The picture ${file} is not readable: ${error?.message ?? String(error)}`);
        });
        renderer.line('info', `${original.mime} ${original.size} bytes`);
        return 0;
    }
    const picture = await pictureDataUrl(abs).catch((error) => {
        throw usageError(`The picture ${file} is not readable: ${error?.message ?? String(error)}`);
    });

    if (mode === 'base64') {
        renderer.line('info', picture.base64);
        return 0;
    }
    // The data URL: её дом узнаёт и отдаст модели как картинку.
    renderer.line('info', picture.url);
    return 0;
}
