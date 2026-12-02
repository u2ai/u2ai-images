/**
 * @file src/image/sharp.js
 * @module image/sharp
 * @purpose The sharp adapter of the local raster layer: decoding to raw RGBA, encoding back,
 *          resampling and reading the metadata.
 * @depends sharp (optional, native)
 * @usedBy image/raster
 * @exports sharpAvailable, sharpDecode, sharpEncode, sharpScale, sharpMetadata, sharpFilter
 * @ai.tags sharp, image, raster
 * @ai.hint io
 *
 * Every adapter of the package speaks the same language: a frame is
 * `{ width, height, data }` where `data` is a raw RGBA buffer. The rest of the package
 * never touches a native type, so a build without sharp still works through canvas.
 */

/** Cached module handle. null = not tried yet, false = unavailable, object = the module. */
let cached = null;

/**
 * Load sharp once. Returns the module or `null` when the native binary is missing.
 * @returns {Promise<object|null>}
 * @exports
 * @ai.hint io
 */
export async function sharpLib() {
    if (cached === null) {
        try {
            const module = await import('sharp');
            cached = module.default ?? module;
        } catch {
            cached = false;
        }
    }
    return cached || null;
}

/**
 * Is sharp usable in this installation?
 * @returns {Promise<boolean>}
 * @exports
 * @ai.hint io
 */
export async function sharpAvailable() {
    return Boolean(await sharpLib());
}

/**
 * The metadata of a picture: the frame, the format and the presence of an alpha channel.
 * @param {Buffer} bytes
 * @returns {Promise<{ width: number, height: number, format: string, hasAlpha: boolean }|null>}
 * @exports
 * @ai.hint io
 */
export async function sharpMetadata(bytes) {
    const sharp = await sharpLib();
    if (!sharp) return null;
    const meta = await sharp(bytes).metadata();
    // The EXIF orientation 5..8 swaps the sides: the picture is shown turned.
    const swap = [5, 6, 7, 8].includes(meta.orientation);
    return {
        width: (swap ? meta.height : meta.width) ?? 0,
        height: (swap ? meta.width : meta.height) ?? 0,
        format: meta.format ?? '',
        hasAlpha: Boolean(meta.hasAlpha),
    };
}

/**
 * Decode a picture into raw RGBA.
 * @param {Buffer} bytes
 * @param {{ maxSide?: number|null }} [options] Cap of the longest side while decoding.
 * @returns {Promise<{ width: number, height: number, data: Buffer }|null>}
 * @exports
 * @ai.hint io
 */
export async function sharpDecode(bytes, { maxSide = null } = {}) {
    const sharp = await sharpLib();
    if (!sharp) return null;
    let pipe = sharp(bytes).rotate();
    if (maxSide) pipe = pipe.resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true });
    const { data, info } = await pipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data };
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
export async function sharpScale(frame, width, height) {
    const sharp = await sharpLib();
    if (!sharp) return null;
    if (frame.width === width && frame.height === height) return frame;
    const { data } = await sharp(frame.data, {
        raw: { width: frame.width, height: frame.height, channels: 4 },
    })
        .resize(width, height, { fit: 'fill', kernel: 'lanczos3' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    return { width, height, data };
}

/**
 * Encode a raw RGBA frame into a picture.
 * @param {{ width: number, height: number, data: Buffer }} frame
 * @param {{ format?: string, quality?: number }} [options] `png`, `jpeg` or `webp`.
 * @returns {Promise<Buffer|null>}
 * @exports
 * @ai.hint io
 */
export async function sharpEncode(frame, { format = 'png', quality = 92 } = {}) {
    const sharp = await sharpLib();
    if (!sharp) return null;
    const pipe = sharp(frame.data, {
        raw: { width: frame.width, height: frame.height, channels: 4 },
    });
    if (format === 'jpeg' || format === 'jpg') return await pipe.flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    if (format === 'webp') return await pipe.webp({ quality }).toBuffer();
    return await pipe.png().toBuffer();
}

/**
 * Apply the local filters to the bytes of a picture.
 *
 * The filters are the ones of the wasm of ImageMagick, by the same names and the same
 * numbers: the blur is a radius, the sharpen is a radius and an amount, the colours are
 * three numbers where 100 is the picture as it is.
 *
 * The bytes come back as they were — the same format, the same size. A picture that is
 * filtered is not a picture that is drawn again: no model is paid for it.
 * @param {Buffer} bytes
 * @param {{ blur?: number, sharpen?: { radius?: number, amount?: number },
 *   modulate?: { brightness?: number, saturation?: number, hue?: number },
 *   grayscale?: boolean }} [options]
 * @returns {Promise<Buffer|null>} the bytes of the filtered picture, or null
 * @exports
 * @ai.hint io
 */
export async function sharpFilter(bytes, options = {}) {
    const sharp = await sharpLib();
    if (!sharp) return null;
    try {
        let pipe = sharp(bytes);
        if (options.blur !== undefined) pipe = pipe.blur(Math.max(0, Number(options.blur) || 0));
        if (options.sharpen) {
            const { radius = 1, amount = 1 } = options.sharpen;
            pipe = pipe.sharpen({ sigma: Math.max(0, Number(radius) || 0), m1: Math.max(0, Number(amount) || 0), m2: 1 });
        }
        if (options.modulate) {
            const { brightness = 100, saturation = 100, hue = 100 } = options.modulate;
            // **The numbers of the house are the numbers of ImageMagick:** 100 is the picture
            // as it is. sharp counts the brightness and the saturation as multipliers (1 is
            // the picture as it is) and the hue in degrees (0 is the picture as it is). So
            // the three are translated here, and the difference of the engines never reaches
            // the caller.
            //
            // The numbers are read with `??`, not with `||`: a zero is a number the caller
            // asked for — the picture without the colours — and `||` would turn it into 100.
            const light = options.modulate.brightness ?? 100;
            const colour = options.modulate.saturation ?? 100;
            const turn = options.modulate.hue ?? 100;
            const modulate = {
                brightness: Math.max(0, Number(light) / 100),
                saturation: Math.max(0, Number(colour) / 100),
            };
            if (Number(turn) !== 100) modulate.hue = Number(turn) - 100;
            pipe = pipe.modulate(modulate);
        }
        if (options.grayscale === true) pipe = pipe.grayscale();
        // The format of the picture stays the format it was: the bytes come back whole.
        return await pipe.toBuffer();
    } catch {
        return null;
    }
}
