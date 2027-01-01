/**
 * @file src/image/blend.js
 * @module image/blend
 * @purpose The blend modes of the local compositor: straight-alpha RGBA blending of one frame
 *          onto another with the common separable and non-separable modes.
 * @depends none
 * @usedBy image/compose
 * @exports BLEND_MODES, normalizeBlendMode, blendFrame
 * @ai.tags image, blend, compose, raster
 * @ai.hint pure
 */

/** The blend modes the compositor understands. */
export const BLEND_MODES = Object.freeze([
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
    'color-dodge', 'color-burn', 'hard-light', 'soft-light',
    'difference', 'exclusion', 'add', 'subtract', 'average',
    'negation', 'hue', 'saturation', 'color', 'luminosity',
]);

/** Aliases people use for the modes. */
const ALIASES = Object.freeze({
    'source-over': 'normal',
    over: 'normal',
    plus: 'add',
    'linear-dodge': 'add',
    minus: 'subtract',
    'linear-burn': 'subtract',
    'hard-light': 'hard-light',
    'soft-light': 'soft-light',
    'color-dodge': 'color-dodge',
    'color-burn': 'color-burn',
    'darker': 'darken',
    'lighter': 'lighten',
    'darker-color': 'darken',
    'lighter-color': 'lighten',
    'linear-light': 'add',
    'vivid-light': 'hard-light',
    'pin-light': 'hard-light',
});

/**
 * Normalize a blend mode name to one of BLEND_MODES; null when unknown.
 * @param {string|null|undefined} name
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function normalizeBlendMode(name) {
    const key = String(name ?? '').trim().toLowerCase();
    if (!key) return 'normal';
    if (BLEND_MODES.includes(key)) return key;
    const alias = ALIASES[key];
    return alias && BLEND_MODES.includes(alias) ? alias : null;
}

/**
 * A separable channel blend on 0..255 values.
 * @param {string} mode
 * @param {number} cb
 * @param {number} cs
 * @returns {number}
 * @ai.hint pure
 */
function blendChannel(mode, cb, cs) {
    switch (mode) {
        case 'multiply': return (cb * cs) / 255;
        case 'screen': return 255 - ((255 - cb) * (255 - cs)) / 255;
        case 'overlay': return cb < 128
            ? (2 * cb * cs) / 255
            : 255 - (2 * (255 - cb) * (255 - cs)) / 255;
        case 'darken': return Math.min(cb, cs);
        case 'lighten': return Math.max(cb, cs);
        case 'color-dodge':
            if (cb === 0) return 0;
            if (cs === 255) return 255;
            return Math.min(255, (255 * cb) / (255 - cs));
        case 'color-burn':
            if (cb === 255) return 255;
            if (cs === 0) return 0;
            return 255 - Math.min(255, (255 * (255 - cb)) / cs);
        case 'hard-light': return cs < 128
            ? (2 * cb * cs) / 255
            : 255 - (2 * (255 - cb) * (255 - cs)) / 255;
        case 'soft-light': {
            const b = cb / 255;
            const s = cs / 255;
            if (s <= 0.5) return (b - (1 - 2 * s) * b * (1 - b)) * 255;
            const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
            return (b + (2 * s - 1) * (d - b)) * 255;
        }
        case 'difference': return Math.abs(cb - cs);
        case 'exclusion': return cb + cs - (2 * cb * cs) / 255;
        case 'add': return Math.min(255, cb + cs);
        case 'subtract': return Math.max(0, cb - cs);
        case 'average': return (cb + cs) / 2;
        case 'negation': return 255 - Math.abs(255 - cb - cs);
        default: return cs;
    }
}

/**
 * Convert RGB 0..255 to HSL (h 0..360, s 0..1, l 0..1).
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {{ h: number, s: number, l: number }}
 * @ai.hint pure
 */
function rgbToHsl(r, g, b) {
    const red = r / 255;
    const green = g / 255;
    const blue = b / 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === red) h = ((green - blue) / d + (green < blue ? 6 : 0)) * 60;
    else if (max === green) h = ((blue - red) / d + 2) * 60;
    else h = ((red - green) / d + 4) * 60;
    return { h, s, l };
}

/**
 * Convert HSL back to RGB 0..255.
 * @param {number} h 0..360
 * @param {number} s 0..1
 * @param {number} l 0..1
 * @returns {{ r: number, g: number, b: number }}
 * @ai.hint pure
 */
function hslToRgb(h, s, l) {
    if (s === 0) {
        const value = l * 255;
        return { r: value, g: value, b: value };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = ((h % 360) + 360) % 360 / 360;
    const channel = (t) => {
        let x = t;
        if (x < 0) x += 1;
        if (x > 1) x -= 1;
        if (x < 1 / 6) return p + (q - p) * 6 * x;
        if (x < 1 / 2) return q;
        if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
        return p;
    };
    return {
        r: channel(hue + 1 / 3) * 255,
        g: channel(hue) * 255,
        b: channel(hue - 1 / 3) * 255,
    };
}

/**
 * The non-separable HSL blend of one pixel.
 * @param {string} mode
 * @param {number} br
 * @param {number} bg
 * @param {number} bb
 * @param {number} sr
 * @param {number} sg
 * @param {number} sb
 * @returns {{ r: number, g: number, b: number }}
 * @ai.hint pure
 */
function blendNonSeparable(mode, br, bg, bb, sr, sg, sb) {
    const back = rgbToHsl(br, bg, bb);
    const source = rgbToHsl(sr, sg, sb);
    let h = back.h;
    let s = back.s;
    let l = back.l;
    if (mode === 'hue') { h = source.h; s = source.s; l = back.l; }
    else if (mode === 'saturation') { h = back.h; s = source.s; l = back.l; }
    else if (mode === 'color') { h = source.h; s = source.s; l = back.l; }
    else if (mode === 'luminosity') { h = back.h; s = back.s; l = source.l; }
    return hslToRgb(h, s, l);
}

/**
 * Blend one RGBA frame onto another at an offset with straight-alpha source-over and a blend
 * mode, the way a compositor does it.
 *
 * @param {{ width: number, height: number, data: Buffer|Uint8Array }} canvas destination frame
 * @param {{ width: number, height: number, data: Buffer|Uint8Array }} frame source frame
 * @param {{ x?: number, y?: number, mode?: string, opacity?: number }} [options]
 *   `opacity` is 0..1 (or 0..100 when above 1).
 * @returns {{ width: number, height: number, data: Buffer }}
 * @exports
 * @ai.hint pure
 */
export function blendFrame(canvas, frame, { x = 0, y = 0, mode = 'normal', opacity = 1 } = {}) {
    const chosen = normalizeBlendMode(mode) ?? 'normal';
    const alphaScale = opacity > 1 ? Math.min(1, opacity / 100) : Math.max(0, opacity);
    if (alphaScale <= 0) return canvas;
    const separable = !['hue', 'saturation', 'color', 'luminosity'].includes(chosen);
    const nonSeparable = !separable;
    const left = Math.max(0, Math.trunc(x));
    const top = Math.max(0, Math.trunc(y));
    const right = Math.min(canvas.width, Math.trunc(x) + frame.width);
    const bottom = Math.min(canvas.height, Math.trunc(y) + frame.height);
    const dest = canvas.data;
    const source = frame.data;
    for (let ty = top; ty < bottom; ty++) {
        for (let tx = left; tx < right; tx++) {
            const from = ((ty - Math.trunc(y)) * frame.width + (tx - Math.trunc(x))) * 4;
            const sa = (source[from + 3] / 255) * alphaScale;
            if (sa <= 0) continue;
            const to = (ty * canvas.width + tx) * 4;
            const sr = source[from];
            const sg = source[from + 1];
            const sb = source[from + 2];
            const da = dest[to + 3] / 255;
            if (da <= 0) {
                dest[to] = Math.max(0, Math.min(255, Math.round(sr)));
                dest[to + 1] = Math.max(0, Math.min(255, Math.round(sg)));
                dest[to + 2] = Math.max(0, Math.min(255, Math.round(sb)));
                dest[to + 3] = Math.max(0, Math.min(255, Math.round(sa * 255)));
                continue;
            }
            const dr = dest[to];
            const dg = dest[to + 1];
            const db = dest[to + 2];
            let br;
            let bg;
            let bb;
            if (nonSeparable) {
                const mixed = blendNonSeparable(chosen, dr, dg, db, sr, sg, sb);
                br = mixed.r;
                bg = mixed.g;
                bb = mixed.b;
            } else {
                br = blendChannel(chosen, dr, sr);
                bg = blendChannel(chosen, dg, sg);
                bb = blendChannel(chosen, db, sb);
            }
            const outA = sa + da * (1 - sa);
            const mix = (dc, sc, bc) => {
                const premul = sa * (1 - da) * sc + sa * da * bc + (1 - sa) * da * dc;
                return outA > 0 ? premul / outA : 0;
            };
            dest[to] = Math.max(0, Math.min(255, Math.round(mix(dr, sr, br))));
            dest[to + 1] = Math.max(0, Math.min(255, Math.round(mix(dg, sg, bg))));
            dest[to + 2] = Math.max(0, Math.min(255, Math.round(mix(db, sb, bb))));
            dest[to + 3] = Math.max(0, Math.min(255, Math.round(outA * 255)));
        }
    }
    return canvas;
}
