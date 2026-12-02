/**
 * @file src/image/canvas.js
 * @module image/canvas
 * @purpose The node-canvas adapter of the local raster layer: the same operations as the sharp
 *          adapter, for the installations where the sharp binary is not there.
 * @depends canvas (optional, native)
 * @usedBy image/raster
 * @exports canvasAvailable, canvasDecode, canvasEncode, canvasScale, canvasMetadata, canvasDraw
 * @ai.tags canvas, image, raster
 * @ai.hint io
 *
 * The adapter speaks the same language as the sharp one: a frame is
 * `{ width, height, data }` where `data` is a raw RGBA buffer. The canvas is only a
 * drawing surface — everything the package computes itself stays engine-independent.
 */

/** Cached module handle. null = not tried yet, false = unavailable, object = the module. */
let cached = null;

/**
 * Load node-canvas once. Returns the module or `null` when the native build is missing.
 * @returns {Promise<object|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasLib() {
    if (cached === null) {
        try {
            cached = await import('canvas');
        } catch {
            cached = false;
        }
    }
    return cached || null;
}

/**
 * Is node-canvas usable in this installation?
 * @returns {Promise<boolean>}
 * @exports
 * @ai.hint io
 */
export async function canvasAvailable() {
    return Boolean(await canvasLib());
}

/**
 * Draw a picture into a canvas and read the pixels back.
 * @param {Buffer} bytes
 * @param {{ width?: number, height?: number }} [options] The size of the surface; the picture is
 *   stretched into it.
 * @returns {Promise<{ width: number, height: number, data: Buffer }|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasDecode(bytes, { width = null, height = null } = {}) {
    const canvas = await canvasLib();
    if (!canvas) return null;
    const image = await canvas.loadImage(bytes);
    const targetWidth = width ?? image.width;
    const targetHeight = height ?? image.height;
    if (!targetWidth || !targetHeight) return null;
    const surface = canvas.createCanvas(targetWidth, targetHeight);
    const ctx = surface.getContext('2d');
    ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
    const frame = ctx.getImageData(0, 0, targetWidth, targetHeight);
    return {
        width: targetWidth,
        height: targetHeight,
        data: Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.length),
    };
}

/**
 * Scale a raw RGBA frame into another frame, keeping the pixels proportional.
 * @param {{ width: number, height: number, data: Buffer }} frame
 * @param {number} width
 * @param {number} height
 * @returns {Promise<{ width: number, height: number, data: Buffer }|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasScale(frame, width, height) {
    const canvas = await canvasLib();
    if (!canvas) return null;
    if (frame.width === width && frame.height === height) return frame;
    const source = canvas.createCanvas(frame.width, frame.height);
    const sourceCtx = source.getContext('2d');
    const image = sourceCtx.createImageData(frame.width, frame.height);
    image.data.set(frame.data);
    sourceCtx.putImageData(image, 0, 0);
    const surface = canvas.createCanvas(width, height);
    const ctx = surface.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    const out = ctx.getImageData(0, 0, width, height);
    return {
        width,
        height,
        data: Buffer.from(out.data.buffer, out.data.byteOffset, out.data.length),
    };
}

/**
 * Encode a raw RGBA frame into a picture.
 * @param {{ width: number, height: number, data: Buffer }} frame
 * @param {{ format?: string, quality?: number }} [options] `png`, `jpeg` or `webp`.
 * @returns {Promise<Buffer|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasEncode(frame, { format = 'png', quality = 0.92 } = {}) {
    const canvas = await canvasLib();
    if (!canvas) return null;
    const surface = canvas.createCanvas(frame.width, frame.height);
    const ctx = surface.getContext('2d');
    const image = ctx.createImageData(frame.width, frame.height);
    image.data.set(frame.data);
    ctx.putImageData(image, 0, 0);
    if (format === 'jpeg' || format === 'jpg') return surface.toBuffer('image/jpeg', { quality });
    if (format === 'webp') return surface.toBuffer('image/webp', { quality });
    return surface.toBuffer('image/png');
}

/**
 * The frame of a picture. The format is not reported: the canvas does not know it, and the
 * callers that care about the format read the magic bytes themselves.
 * @param {Buffer} bytes
 * @returns {Promise<{ width: number, height: number, format: string, hasAlpha: boolean }|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasMetadata(bytes) {
    const canvas = await canvasLib();
    if (!canvas) return null;
    const image = await canvas.loadImage(bytes);
    return { width: image.width ?? 0, height: image.height ?? 0, format: '', hasAlpha: true };
}

/**
 * Draw on a surface and read the pixels back.
 *
 * The canvas is a drawing surface: it is the way the house makes a decorative layer
 * without a model — a ribbon, a frame, a separator, a caption. The shapes and the text
 * are the plain ones of the 2D context, and the answer is a picture.
 *
 * The drawing is described in one object, so the caller does not have to know the API of
 * the canvas: `{ width, height, background, shapes: [...] }`.
 *
 * @param {{ width: number, height: number, background?: string|null,
 *   shapes?: Array<object> }} drawing
 * @returns {Promise<{ png: Buffer, width: number, height: number }|null>}
 * @exports
 * @ai.hint io
 */
export async function canvasDraw(drawing = {}) {
    const canvas = await canvasLib();
    if (!canvas) return null;
    const width = Math.max(1, Math.round(Number(drawing.width) || 1));
    const height = Math.max(1, Math.round(Number(drawing.height) || 1));
    const surface = canvas.createCanvas(width, height);
    const ctx = surface.getContext('2d');

    const background = drawing.background ?? null;
    if (background) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, width, height);
    }

    for (const shape of Array.isArray(drawing.shapes) ? drawing.shapes : []) {
        if (!shape || typeof shape !== 'object') continue;
        const kind = String(shape.kind ?? '').trim().toLowerCase();
        if (kind === 'rect') {
            if (shape.fill) {
                ctx.fillStyle = shape.fill;
                ctx.fillRect(Number(shape.x) || 0, Number(shape.y) || 0, Number(shape.width) || 0, Number(shape.height) || 0);
            }
            if (shape.stroke) {
                ctx.strokeStyle = shape.stroke;
                ctx.lineWidth = Number(shape.lineWidth) || 1;
                ctx.strokeRect(Number(shape.x) || 0, Number(shape.y) || 0, Number(shape.width) || 0, Number(shape.height) || 0);
            }
            continue;
        }
        if (kind === 'circle' || kind === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(
                Number(shape.x) || 0,
                Number(shape.y) || 0,
                Math.max(0, Number(shape.rx ?? shape.width) || 0),
                Math.max(0, Number(shape.ry ?? shape.height) || 0),
                Number(shape.rotation) || 0,
                0,
                Math.PI * 2,
            );
            if (shape.fill) {
                ctx.fillStyle = shape.fill;
                ctx.fill();
            }
            if (shape.stroke) {
                ctx.strokeStyle = shape.stroke;
                ctx.lineWidth = Number(shape.lineWidth) || 1;
                ctx.stroke();
            }
            continue;
        }
        if (kind === 'line') {
            ctx.beginPath();
            ctx.moveTo(Number(shape.x1) || 0, Number(shape.y1) || 0);
            ctx.lineTo(Number(shape.x2) || 0, Number(shape.y2) || 0);
            ctx.strokeStyle = shape.stroke ?? '#000000';
            ctx.lineWidth = Number(shape.lineWidth) || 1;
            ctx.stroke();
            continue;
        }
        if (kind === 'text') {
            ctx.fillStyle = shape.fill ?? '#000000';
            ctx.font = shape.font ?? '16px sans-serif';
            ctx.textAlign = shape.align ?? 'left';
            ctx.textBaseline = shape.baseline ?? 'alphabetic';
            const text = String(shape.text ?? '');
            if (shape.maxWidth) {
                ctx.fillText(text, Number(shape.x) || 0, Number(shape.y) || 0, Number(shape.maxWidth));
            } else {
                ctx.fillText(text, Number(shape.x) || 0, Number(shape.y) || 0);
            }
            continue;
        }
    }

    return { png: surface.toBuffer('image/png'), width, height };
}
