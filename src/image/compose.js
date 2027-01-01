/**
 * @file src/image/compose.js
 * @module image/compose
 * @purpose The local compositor: join pictures side by side (row, column, grid) or blend them
 *          on one canvas with blend modes, opacity, fitting, anchoring and optional canvas
 *          extension.
 * @depends node:path, node:fs/promises, image/raster, image/blend
 * @usedBy commands/compose
 * @exports COMPOSE_LAYOUTS, COMPOSE_FITS, COMPOSE_ANCHORS, composeImages
 * @ai.tags image, compose, blend, join, extend, resize
 * @ai.hint io
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import {
    decodeRgba,
    encodeRgba,
    formatForPath,
    parseColor,
    rasterScale,
} from './raster.js';
import { BLEND_MODES, blendFrame, normalizeBlendMode } from './blend.js';

/** The arrangements of the compositor. */
export const COMPOSE_LAYOUTS = Object.freeze(['blend', 'row', 'column', 'grid']);

/** The ways an image is fitted into a frame or a cell. */
export const COMPOSE_FITS = Object.freeze(['none', 'contain', 'cover', 'fill']);

/** The anchors of an image inside a frame or a cell. */
export const COMPOSE_ANCHORS = Object.freeze([
    'center', 'top', 'bottom', 'left', 'right',
    'top-left', 'top-right', 'bottom-left', 'bottom-right',
]);

/**
 * Normalize the name of a layout; null when unknown.
 * @param {string|null|undefined} value
 * @returns {string|null}
 * @ai.hint pure
 */
export function normalizeLayout(value) {
    const key = String(value ?? 'blend').trim().toLowerCase();
    if (key === 'overlay' || key === 'stack' || key === 'layers') return 'blend';
    if (key === 'horizontal' || key === 'side-by-side' || key === 'sidebyside') return 'row';
    if (key === 'vertical') return 'column';
    return COMPOSE_LAYOUTS.includes(key) ? key : null;
}

/**
 * Normalize the name of a fit mode; null when unknown.
 * @param {string|null|undefined} value
 * @returns {string|null}
 * @ai.hint pure
 */
export function normalizeFit(value) {
    const key = String(value ?? '').trim().toLowerCase();
    if (!key) return null;
    if (key === 'stretch') return 'fill';
    return COMPOSE_FITS.includes(key) ? key : null;
}

/**
 * Parse a `WxH` size token.
 * @param {string|null|undefined} value
 * @returns {{ width: number, height: number }|null}
 * @ai.hint pure
 */
function parseSize(value) {
    const match = /^(\d+)\s*[xх*]\s*(\d+)$/i.exec(String(value ?? '').trim());
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The horizontal and vertical parts of an anchor.
 * @param {string|null|undefined} anchor
 * @returns {{ h: 'left'|'center'|'right', v: 'top'|'center'|'bottom' }}
 * @ai.hint pure
 */
function anchorParts(anchor) {
    const key = String(anchor ?? 'center').trim().toLowerCase();
    const tokens = key.split(/[-_\s]+/).filter(Boolean);
    const h = tokens.includes('left') ? 'left' : (tokens.includes('right') ? 'right' : 'center');
    const v = tokens.includes('top') ? 'top' : (tokens.includes('bottom') ? 'bottom' : 'center');
    return { h, v };
}

/**
 * The top-left corner of a content box inside a container box.
 * @param {{ width: number, height: number }} container
 * @param {{ width: number, height: number }} content
 * @param {string|null|undefined} anchor
 * @returns {{ x: number, y: number }}
 * @ai.hint pure
 */
function anchorOffset(container, content, anchor) {
    const parts = anchorParts(anchor);
    const x = parts.h === 'left' ? 0 : (parts.h === 'right' ? container.width - content.width : Math.floor((container.width - content.width) / 2));
    const y = parts.v === 'top' ? 0 : (parts.v === 'bottom' ? container.height - content.height : Math.floor((container.height - content.height) / 2));
    return { x, y };
}

/**
 * A canvas filled with one colour.
 * @param {number} width
 * @param {number} height
 * @param {string} color
 * @returns {{ width: number, height: number, data: Buffer }}
 * @ai.hint pure
 */
function blankFrame(width, height, color) {
    const w = Math.max(1, Math.trunc(width));
    const h = Math.max(1, Math.trunc(height));
    const parsed = parseColor(color);
    const data = Buffer.alloc(w * h * 4);
    const r = Math.max(0, Math.min(255, Math.round(parsed.r)));
    const g = Math.max(0, Math.min(255, Math.round(parsed.g)));
    const b = Math.max(0, Math.min(255, Math.round(parsed.b)));
    const a = Math.max(0, Math.min(255, Math.round((Number.isFinite(parsed.alpha) ? parsed.alpha : 0) * 255)));
    if (a > 0) {
        for (let i = 0; i < data.length; i += 4) {
            data[i] = r;
            data[i + 1] = g;
            data[i + 2] = b;
            data[i + 3] = a;
        }
    }
    return { width: w, height: h, data };
}

/**
 * Copy a rectangular region out of a frame.
 * @param {{ width: number, height: number, data: Buffer }} frame
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @returns {{ width: number, height: number, data: Buffer }}
 * @ai.hint pure
 */
function cropFrame(frame, x, y, width, height) {
    const w = Math.max(1, Math.trunc(width));
    const h = Math.max(1, Math.trunc(height));
    const data = Buffer.alloc(w * h * 4);
    const sx = Math.max(0, Math.min(frame.width - w, Math.trunc(x)));
    const sy = Math.max(0, Math.min(frame.height - h, Math.trunc(y)));
    for (let row = 0; row < h; row++) {
        const from = ((sy + row) * frame.width + sx) * 4;
        frame.data.copy(data, row * w * 4, from, from + w * 4);
    }
    return { width: w, height: h, data };
}

/**
 * Scale a frame into a target box according to the fit mode.
 * `contain` and `cover` keep the aspect ratio; `fill` stretches; `none` leaves the frame as is.
 * @param {{ width: number, height: number, data: Buffer }} frame
 * @param {number} targetWidth
 * @param {number} targetHeight
 * @param {string} fit
 * @param {string} engine
 * @returns {Promise<{ width: number, height: number, data: Buffer }>}
 * @ai.hint io
 */
async function fitFrame(frame, targetWidth, targetHeight, fit, engine) {
    if (fit === 'none' || !targetWidth || !targetHeight) return frame;
    if (fit === 'fill') return await rasterScale(frame, targetWidth, targetHeight, engine);
    const scale = fit === 'cover'
        ? Math.max(targetWidth / frame.width, targetHeight / frame.height)
        : Math.min(targetWidth / frame.width, targetHeight / frame.height);
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    let scaled = width === frame.width && height === frame.height
        ? frame
        : await rasterScale(frame, width, height, engine);
    if (fit === 'cover') {
        const sx = Math.floor((scaled.width - targetWidth) / 2);
        const sy = Math.floor((scaled.height - targetHeight) / 2);
        scaled = cropFrame(scaled, sx, sy, targetWidth, targetHeight);
    }
    return scaled;
}

/**
 * Parse a comma list of blend modes, one per overlay.
 * @param {string|null|undefined} value
 * @param {number} count
 * @returns {string[]}
 * @ai.hint pure
 */
function blendList(value, count) {
    const raw = String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    if (!raw.length) return Array.from({ length: count }, () => 'normal');
    const modes = raw.map((item) => {
        const mode = normalizeBlendMode(item);
        if (!mode) {
            throw new Error(`Unknown blend mode "${item}". Known: ${BLEND_MODES.join(', ')}.`);
        }
        return mode;
    });
    return Array.from({ length: count }, (_, index) => modes[index] ?? modes[modes.length - 1]);
}

/**
 * Parse a comma list of opacity percentages, one per overlay.
 * @param {string|null|undefined} value
 * @param {number} count
 * @returns {number[]}
 * @ai.hint pure
 */
function opacityList(value, count) {
    const raw = String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    if (!raw.length) return Array.from({ length: count }, () => 100);
    const values = raw.map((item) => {
        const number = Number(item);
        if (!Number.isFinite(number) || number < 0 || number > 100) {
            throw new Error(`The opacity must be between 0 and 100, got "${item}".`);
        }
        return number;
    });
    return Array.from({ length: count }, (_, index) => values[index] ?? values[values.length - 1]);
}

/**
 * Compose pictures: blend them on one canvas or place them next to each other.
 *
 * @param {{ files: string[], output: string, layout?: string, blend?: string|null,
 *   opacity?: string|null, fit?: string|null, width?: number|null, height?: number|null,
 *   size?: string|null, extend?: boolean, anchor?: string|null, gap?: number|null,
 *   cols?: number|null, color?: string|null, x?: number|null, y?: number|null,
 *   cwd?: string, engine?: string, maxBytes?: number|null }} request
 * @returns {Promise<{ rel: string, bytes: number, width: number, height: number,
 *   layout: string, fit: string, blend: string|null, files: string[], items: object[] }>}
 * @exports
 * @ai.hint io
 */
export async function composeImages({
    files,
    output,
    layout = 'blend',
    blend = null,
    opacity = null,
    fit = null,
    width = null,
    height = null,
    size = null,
    extend = false,
    anchor = 'center',
    gap = 0,
    cols = null,
    color = 'transparent',
    x = null,
    y = null,
    cwd = process.cwd(),
    engine = 'auto',
    maxBytes = null,
}) {
    if (!Array.isArray(files) || files.length < 2) {
        throw new Error('A composition needs at least two pictures.');
    }
    const chosenLayout = normalizeLayout(layout);
    if (!chosenLayout) {
        throw new Error(`The layout must be one of: ${COMPOSE_LAYOUTS.join(', ')}. Got "${layout}".`);
    }
    const requestedFit = normalizeFit(fit);
    if (fit && !requestedFit) {
        throw new Error(`The fit must be one of: ${COMPOSE_FITS.join(', ')}. Got "${fit}".`);
    }
    const anchorName = String(anchor ?? 'center').trim().toLowerCase() || 'center';
    if (!COMPOSE_ANCHORS.includes(anchorName)) {
        throw new Error(`The anchor must be one of: ${COMPOSE_ANCHORS.join(', ')}. Got "${anchor}".`);
    }
    const gapValue = Number.isFinite(Number(gap)) ? Math.max(0, Math.trunc(Number(gap))) : 0;
    const sizeFrame = parseSize(size);
    if (size && !sizeFrame) throw new Error(`The size must be WxH, got "${size}".`);
    let widthFrame = width ? Math.max(1, Math.trunc(width)) : null;
    let heightFrame = height ? Math.max(1, Math.trunc(height)) : null;
    let explicitCell = Boolean(widthFrame && heightFrame);
    let effectiveFit = requestedFit ?? ((explicitCell || (sizeFrame && chosenLayout === 'blend')) ? 'contain' : 'none');

    const frames = [];
    for (const file of files) {
        const abs = path.isAbsolute(file) ? file : path.join(cwd, file);
        const bytes = await readFile(abs);
        if (maxBytes && bytes.length > maxBytes) {
            throw new Error(`The picture is larger than the limit of ${maxBytes} bytes: ${file}`);
        }
        const frame = await decodeRgba(bytes, engine);
        frames.push({ file, frame });
    }

    // The target frame of each picture: an explicit cell or output frame, or the base frame.
    const baseFrame = frames[0].frame;
    if (widthFrame && !heightFrame) {
        heightFrame = Math.max(1, Math.round(widthFrame * baseFrame.height / baseFrame.width));
    } else if (heightFrame && !widthFrame) {
        widthFrame = Math.max(1, Math.round(heightFrame * baseFrame.width / baseFrame.height));
    }
    explicitCell = Boolean(widthFrame && heightFrame);
    effectiveFit = requestedFit ?? ((explicitCell || (sizeFrame && chosenLayout === 'blend')) ? 'contain' : 'none');
    const targetFrame = explicitCell
        ? { width: widthFrame, height: heightFrame }
        : (sizeFrame && chosenLayout === 'blend' ? { ...sizeFrame } : { width: baseFrame.width, height: baseFrame.height });

    let canvas;
    const items = [];
    let usedBlend = null;

    if (chosenLayout === 'blend') {
        const modes = blendList(blend, frames.length - 1);
        const opacities = opacityList(opacity, frames.length - 1);
        usedBlend = modes[0] ?? 'normal';
        const prepared = [];
        for (const [index, entry] of frames.entries()) {
            const fitted = await fitFrame(entry.frame, targetFrame.width, targetFrame.height, effectiveFit, engine);
            const baseCanvas = sizeFrame ?? targetFrame;
            const offset = anchorOffset(baseCanvas, fitted, anchorName);
            const dx = index === 0 ? 0 : (Number.isFinite(Number(x)) ? Math.trunc(Number(x)) : 0);
            const dy = index === 0 ? 0 : (Number.isFinite(Number(y)) ? Math.trunc(Number(y)) : 0);
            prepared.push({
                ...entry,
                frame: fitted,
                x: offset.x + dx,
                y: offset.y + dy,
                mode: index === 0 ? 'normal' : modes[index - 1],
                opacity: index === 0 ? 1 : opacities[index - 1] / 100,
                role: index === 0 ? 'base' : `layer-${index}`,
            });
        }
        const canvasFrame = sizeFrame ?? targetFrame;
        let minX = 0;
        let minY = 0;
        let maxX = canvasFrame.width;
        let maxY = canvasFrame.height;
        if (extend) {
            for (const item of prepared) {
                minX = Math.min(minX, item.x);
                minY = Math.min(minY, item.y);
                maxX = Math.max(maxX, item.x + item.frame.width);
                maxY = Math.max(maxY, item.y + item.frame.height);
            }
        }
        const width = Math.max(1, maxX - minX);
        const height = Math.max(1, maxY - minY);
        canvas = blankFrame(width, height, color);
        for (const item of prepared) {
            blendFrame(canvas, item.frame, {
                x: item.x - minX,
                y: item.y - minY,
                mode: item.mode,
                opacity: item.opacity,
            });
            items.push({
                file: item.file,
                role: item.role,
                x: item.x - minX,
                y: item.y - minY,
                width: item.frame.width,
                height: item.frame.height,
                blend: item.mode,
                opacity: Math.round(item.opacity * 100),
            });
        }
    } else {
        // The layout of the cells: row is one row of N, column is one column, grid uses cols.
        const count = frames.length;
        const gridCols = chosenLayout === 'row'
            ? count
            : (chosenLayout === 'column' ? 1 : Math.max(1, Math.min(count, Math.trunc(Number(cols) || Math.ceil(Math.sqrt(count))))));
        const gridRows = Math.ceil(count / gridCols);
        let cellWidth = explicitCell ? widthFrame : 0;
        let cellHeight = explicitCell ? heightFrame : 0;
        if (!explicitCell) {
            for (const entry of frames) {
                cellWidth = Math.max(cellWidth, entry.frame.width);
                cellHeight = Math.max(cellHeight, entry.frame.height);
            }
        }
        const cell = { width: cellWidth, height: cellHeight };
        const prepared = [];
        for (const [index, entry] of frames.entries()) {
            const fitted = await fitFrame(entry.frame, cell.width, cell.height, effectiveFit, engine);
            const offset = anchorOffset(cell, fitted, anchorName);
            const row = Math.floor(index / gridCols);
            const col = index % gridCols;
            prepared.push({
                ...entry,
                frame: fitted,
                cellX: col * (cell.width + gapValue),
                cellY: row * (cell.height + gapValue),
                x: offset.x,
                y: offset.y,
            });
        }
        const layoutWidth = gridCols * cell.width + (gridCols - 1) * gapValue;
        const layoutHeight = gridRows * cell.height + (gridRows - 1) * gapValue;
        const canvasWidth = sizeFrame
            ? (extend ? Math.max(sizeFrame.width, layoutWidth) : sizeFrame.width)
            : layoutWidth;
        const canvasHeight = sizeFrame
            ? (extend ? Math.max(sizeFrame.height, layoutHeight) : sizeFrame.height)
            : layoutHeight;
        const blockOffset = sizeFrame
            ? anchorOffset({ width: canvasWidth, height: canvasHeight }, { width: layoutWidth, height: layoutHeight }, anchorName)
            : { x: 0, y: 0 };
        canvas = blankFrame(canvasWidth, canvasHeight, color);
        for (const item of prepared) {
            const px = blockOffset.x + item.cellX + item.x;
            const py = blockOffset.y + item.cellY + item.y;
            blendFrame(canvas, item.frame, { x: px, y: py, mode: 'normal', opacity: 1 });
            items.push({
                file: item.file,
                x: px,
                y: py,
                width: item.frame.width,
                height: item.frame.height,
                cell: {
                    x: blockOffset.x + item.cellX,
                    y: blockOffset.y + item.cellY,
                    width: cell.width,
                    height: cell.height,
                },
            });
        }
    }

    const outAbs = path.isAbsolute(output) ? output : path.join(cwd, output);
    await mkdir(path.dirname(outAbs), { recursive: true });
    const encoded = await encodeRgba(canvas, { format: formatForPath(output) }, engine);
    await writeFile(outAbs, encoded);
    return {
        rel: path.relative(cwd, outAbs).split(path.sep).join('/'),
        bytes: encoded.length,
        width: canvas.width,
        height: canvas.height,
        layout: chosenLayout,
        fit: effectiveFit,
        blend: usedBlend,
        files: frames.map((entry) => entry.file),
        items,
    };
}
