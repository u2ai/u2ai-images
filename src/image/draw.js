/**
 * @file src/image/draw.js
 * @module image/draw
 * @purpose The local drawing of a picture: the shapes and the text of a decorative layer,
 *          without a model.
 *
 *   A decorative layer — a ribbon, a frame, a separator, a caption, a badge — is geometry.
 *   The browser draws geometry natively, and node-canvas draws it here: the same shapes,
 *   the same colours, and no request to anybody.
 *
 *   The drawing is described as data, so the caller does not have to know the API of the
 *   canvas: the width, the height, the background and the list of the shapes.
 *
 *   The shapes of the layer:
 *
 *   - `rect` — a rectangle, filled or with a stroke;
 *   - `circle` — a circle or an ellipse;
 *   - `line` — a line;
 *   - `text` — a text, with its font, its colour and its place.
 *
 * @depends node:fs/promises, image/canvas
 * @usedBy commands/draw, agent/tools
 * @exports DRAW_SHAPES, drawPicture, drawPictureBytes
 * @ai.tags image, draw, canvas
 * @ai.hint io
 */

import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * The shapes the layer draws.
 * @type {ReadonlyArray<string>}
 */
export const DRAW_SHAPES = Object.freeze(['rect', 'circle', 'ellipse', 'line', 'text']);

/**
 * Draw a picture and answer with its bytes.
 *
 * @param {{ width: number, height: number, background?: string|null, shapes?: object[] }} drawing
 * @returns {Promise<{ png: Buffer, width: number, height: number }|null>} null when the canvas
 *   of the machine is not there
 * @exports
 * @ai.hint io
 */
export async function drawPictureBytes(drawing = {}) {
    const canvas = await import('./canvas.js');
    return await canvas.canvasDraw(drawing);
}

/**
 * Draw a picture and write it.
 *
 * The result is a PNG: a picture of a decoration is a picture, and the page links to it.
 * @param {{ drawing: object, output: string, cwd?: string, signal?: AbortSignal|null }} options
 * @returns {Promise<{ rel: string, bytes: number, width: number, height: number }>}
 * @exports
 * @ai.hint io
 */
export async function drawPicture({ drawing, output, cwd = process.cwd(), signal = null } = {}) {
    signal?.throwIfAborted();
    const drawn = await drawPictureBytes(drawing);
    if (!drawn) {
        throw new Error('No drawing surface is available: install node-canvas.');
    }
    const abs = path.isAbsolute(String(output ?? ''))
        ? String(output)
        : path.resolve(cwd, String(output ?? ''));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, drawn.png);
    return {
        rel: path.relative(cwd, abs).split(path.sep).join('/'),
        bytes: drawn.png.length,
        width: drawn.width,
        height: drawn.height,
    };
}
