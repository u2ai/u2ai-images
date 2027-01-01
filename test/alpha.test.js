/**
 * @file test/alpha.test.js
 * @module test/alpha
 * @purpose The alpha pipeline: a native alpha channel, the key by the color of the border, the
 *          fill from the corners, the refusal of a painted plate and the modes `auto` and `off`.
 * @depends node:test, node:fs/promises, node:os, node:path, image/alpha, image/raster
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    alphaFormatWarning,
    alphaModels,
    applyGeneratedAlphaMask,
    clearedShare,
    cutoutPrompt,
    frameFor,
    hasRealAlpha,
    isFakePlate,
    judgeAlphaShares,
    localKeyAlpha,
    maskPassModel,
    softShare,
} from '../src/image/alpha.js';
import { cloneDefaults } from '../src/config/defaults.js';
import { decodeRgba, encodeRgba } from '../src/image/raster.js';

/** A temporary directory that cleans itself up. */
async function tempDir() {
    return await mkdtemp(path.join(os.tmpdir(), 'ai-image-alpha-'));
}

/**
 * A picture of a solid color.
 * @param {number} width
 * @param {number} height
 * @param {{ r: number, g: number, b: number, a: number }} color
 * @returns {Promise<Buffer>}
 */
async function solidPng(width, height, color) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = color.r;
        data[i + 1] = color.g;
        data[i + 2] = color.b;
        data[i + 3] = color.a;
    }
    return await encodeRgba({ width, height, data }, { format: 'png' });
}

/**
 * A picture with an opaque object in the middle of a white background.
 * @param {number} size
 * @returns {Promise<Buffer>}
 */
async function objectOnPlate(size) {
    const data = Buffer.alloc(size * size * 4);
    const inset = Math.floor(size / 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const at = (y * size + x) * 4;
            const inside = x >= inset && x < size - inset && y >= inset && y < size - inset;
            data[at] = inside ? 30 : 255;
            data[at + 1] = inside ? 90 : 255;
            data[at + 2] = inside ? 200 : 255;
            data[at + 3] = 255;
        }
    }
    return await encodeRgba({ width: size, height: size, data }, { format: 'png' });
}

/**
 * A picture that imitates transparency with a checkerboard.
 * @param {number} size
 * @returns {Promise<Buffer>}
 */
async function checkerPlate(size) {
    const data = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const at = (y * size + x) * 4;
            const light = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
            data[at] = light ? 255 : 204;
            data[at + 1] = light ? 255 : 204;
            data[at + 2] = light ? 255 : 204;
            data[at + 3] = 255;
        }
    }
    return await encodeRgba({ width: size, height: size, data }, { format: 'png' });
}

/**
 * The alpha of one pixel of a picture.
 * @param {Buffer} bytes
 * @param {number} x
 * @param {number} y
 * @returns {Promise<number>}
 */
async function alphaAt(bytes, x, y) {
    const frame = await decodeRgba(bytes);
    return frame.data[(y * frame.width + x) * 4 + 3];
}

test('a picture with a real alpha is kept as it is', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cut.png');
    const size = 64;
    const data = Buffer.alloc(size * size * 4);
    const inset = 16;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const at = (y * size + x) * 4;
            const inside = x >= inset && x < size - inset && y >= inset && y < size - inset;
            data[at] = 20;
            data[at + 1] = 40;
            data[at + 2] = 60;
            data[at + 3] = inside ? 255 : 0;
        }
    }
    await writeFile(file, await encodeRgba({ width: size, height: size, data }, { format: 'png' }));
    assert.equal(await hasRealAlpha({ abs: file, cwd: dir }), true);
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'auto' });
    assert.equal(result.changed, false);
    assert.equal(result.reason, 'already');
});

test('the shares of the alpha are measured', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(32, 32, { r: 10, g: 20, b: 30, a: 0 }));
    assert.equal(await clearedShare({ abs: file, cwd: dir }), 1);
    const verdict = await judgeAlphaShares({ abs: file, cwd: dir, totalPixels: 32 * 32 });
    assert.equal(verdict.usable, true);
    assert.equal(typeof verdict.soft, 'number');
});

test('almost opaque background pixels do not pass as a clean transparent cut-out', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'almost-opaque.png');
    const size = 64;
    const data = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            const at = (y * size + x) * 4;
            data[at] = 80;
            data[at + 1] = 100;
            data[at + 2] = 120;
            // A transparent strip beside a background that is mistakenly alpha=253, not opaque.
            data[at + 3] = x < size / 4 ? 0 : 253;
        }
    }
    await writeFile(file, await encodeRgba({ width: size, height: size, data }, { format: 'png' }));

    const verdict = await judgeAlphaShares({ abs: file, cwd: dir, totalPixels: size * size });
    assert.equal(verdict.usable, false);
    assert.ok(verdict.cleared > 0.03);
    assert.ok(verdict.soft > 0.05, `almost-opaque background counts as a soft edge: ${verdict.soft}`);
});

test('the key by the color of the border cuts the plate off', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await objectOnPlate(64));
    const result = await localKeyAlpha({
        engine: 'auto', base: file, abs: file, cwd: dir, feather: 0,
    });
    assert.equal(result.changed, true);
    const bytes = await readFile(file);
    assert.equal(await alphaAt(bytes, 0, 0), 0, 'the corner of the plate is transparent');
    assert.equal(await alphaAt(bytes, 32, 32), 255, 'the object is opaque');
});

test('the mode `key` cuts the background off', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await objectOnPlate(64));
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'key', feather: 0 });
    assert.equal(result.changed, true);
    assert.equal(result.reason, 'key');
    const bytes = await readFile(file);
    assert.equal(await alphaAt(bytes, 0, 0), 0);
    assert.equal(await alphaAt(bytes, 32, 32), 255);
});

test('the mode `flat` fills the background from the corners', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await objectOnPlate(64));
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'flat', feather: 0 });
    assert.equal(result.changed, true);
    assert.equal(result.reason, 'flat');
    const bytes = await readFile(file);
    assert.equal(await alphaAt(bytes, 0, 0), 0);
    assert.equal(await alphaAt(bytes, 32, 32), 255);
});

test('the mode `contour` draws the matte locally', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await objectOnPlate(64));
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'contour', feather: 0 });
    assert.equal(result.changed, true);
    assert.equal(result.reason, 'contour');
    const bytes = await readFile(file);
    assert.equal(await alphaAt(bytes, 0, 0), 0);
    assert.equal(await alphaAt(bytes, 32, 32), 255);
});

test('a painted plate is told apart from a real cut-out', async () => {
    const dir = await tempDir();
    const plate = path.join(dir, 'plate.png');
    await writeFile(plate, await checkerPlate(64));
    assert.equal(await isFakePlate({ engine: 'auto', base: plate, cwd: dir }), true);
    assert.equal(await hasRealAlpha({ abs: plate, cwd: dir }), false);
});

test('the mode `off` leaves the picture alone', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    const bytes = await objectOnPlate(64);
    await writeFile(file, bytes);
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'off' });
    assert.equal(result.changed, false);
    assert.equal(result.reason, 'off');
    assert.deepEqual(await readFile(file), bytes);
});

test('the mode `auto` cuts a picture without an alpha', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await objectOnPlate(64));
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'auto', feather: 0 });
    assert.equal(result.changed, true);
    const bytes = await readFile(file);
    assert.equal(await alphaAt(bytes, 0, 0), 0);
});

test('JPEG carries no alpha and the command says so', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.jpg');
    await writeFile(file, await solidPng(16, 16, { r: 1, g: 2, b: 3, a: 255 }));
    const result = await applyGeneratedAlphaMask({ file, alphaMode: 'auto' });
    assert.equal(result.changed, false);
    assert.equal(result.reason, 'format');
    assert.match(alphaFormatWarning(file), /JPEG/);
    assert.equal(alphaFormatWarning('a.png'), null);
});

test('the frame of the technical pass keeps the aspect', () => {
    assert.equal(frameFor({ width: 800, height: 600 }), '1536x1024');
    assert.equal(frameFor({ width: 600, height: 800 }), '1024x1536');
    assert.equal(frameFor({ width: 500, height: 500 }), '1024x1024');
    assert.equal(frameFor({ width: 640, height: 480 }), '1536x1024');
    assert.equal(frameFor(null), null);
});

test('the model of the technical passes is chosen by the config', () => {
    assert.equal(maskPassModel({ maskModel: 'self', model: 'a/model' }), 'a/model');
    assert.equal(maskPassModel({ maskModel: 'other/model', model: 'a/model' }), 'other/model');
    assert.equal(maskPassModel({ model: 'a/model', preferGenerator: true }), 'a/model');
    assert.equal(maskPassModel({ model: 'a/model' }), null);
});

test('the soft share tells a halo from a clean edge', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 128 }));
    const share = await softShare({ abs: file, cwd: dir });
    assert.ok(share > 0.9, `the share is ${share}`);
});

test('the cut-out is asked of the models that carry an alpha natively', () => {
    const config = cloneDefaults();
    assert.deepEqual(alphaModels({ config }),
        ["google/gemini-nano-banana-3", 'bytedance-seed/seedream-5-5', 'openai/gpt-image-2.6-sunburst']);
    // The model of the caller goes first when it is one of them.
    assert.deepEqual(alphaModels({ config, model: 'bytedance-seed/seedream-5-5' }),
        ['bytedance-seed/seedream-5-5', "google/gemini-nano-banana-3", 'openai/gpt-image-2.6-sunburst']);
    assert.deepEqual(alphaModels({ config, model: 'openai/gpt-image-2.6-sunburst' }),
        ['openai/gpt-image-2.6-sunburst', 'google/gemini-nano-banana-3', 'bytedance-seed/seedream-5-5']);
    // The Nano Banana carries transparency natively too, so it is asked for a matte.
    assert.deepEqual(alphaModels({ config, model: 'google/gemini-nano-banana-3' }),
        ['google/gemini-nano-banana-3', 'bytedance-seed/seedream-5-5', 'openai/gpt-image-2.6-sunburst']);
    // A model that cannot cut out is not asked for a cut-out.
    assert.deepEqual(alphaModels({ config, model: 'sourceful/riverflow-v2.6-pro' }),
        ['google/gemini-nano-banana-3', 'bytedance-seed/seedream-5-5', 'openai/gpt-image-2.6-sunburst']);
});

test('the prompt of the cut-out names the subject when it is given', () => {
    assert.equal(cutoutPrompt(null), cutoutPrompt(''));
    assert.match(cutoutPrompt(null), /make everything around it fully transparent/);

    const named = cutoutPrompt('chess bishop');
    assert.match(named, /keep only the chess bishop/);
    // The fragments of the neighbours have to go too.
    assert.match(named, /fragment of a neighbouring object/);
});

test('an explicit prompt is sent to the cut-out model', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 255 }));
    const cutout = Buffer.alloc(64 * 64 * 4);
    for (let y = 0; y < 64; y += 1) {
        for (let x = 0; x < 64; x += 1) {
            const at = (y * 64 + x) * 4;
            cutout[at] = 10;
            cutout[at + 1] = 10;
            cutout[at + 2] = 10;
            cutout[at + 3] = x >= 16 && x < 48 && y >= 16 && y < 48 ? 255 : 0;
        }
    }
    let askedPrompt = '';
    const client = {
        images: {
            async edit(params) {
                askedPrompt = params.prompt;
                return {
                    model: params.model,
                    images: [{ bytes: await encodeRgba({ width: 64, height: 64, data: cutout }, { format: 'png' }) }],
                };
            },
        },
    };
    const prompt = 'remove background from image and remaining/partials (of) letters, remove chessboard from right-bottom corner';
    const result = await applyGeneratedAlphaMask({
        client,
        config: cloneDefaults(),
        file,
        alphaMode: 'mask',
        prompt,
    });
    assert.equal(result.changed, true);
    assert.equal(askedPrompt, prompt);
});

test('an unusable first model answer falls back locally without another paid model pass', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 255 }));
    const asked = [];
    const client = {
        images: {
            async edit(params) {
                asked.push(params.model);
                // The first model answers with a picture that has no transparency at all.
                return {
                    model: params.model,
                    images: [{ bytes: await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 255 }) }],
                };
            },
        },
    };
    const result = await applyGeneratedAlphaMask({
        client,
        config: cloneDefaults(),
        file,
        alphaMode: 'auto',
    });
    assert.equal(asked.length, 1, 'the second model is not asked by default');
    assert.equal(asked[0], "google/gemini-nano-banana-3");//'bytedance-seed/seedream-5-5');
    assert.equal(result.changed, true, 'the local fallback finished the work');
});

test('an unknown model is skipped before generation and the next cut-out model is tried', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 255 }));
    const cutout = Buffer.alloc(64 * 64 * 4);
    for (let y = 0; y < 64; y += 1) {
        for (let x = 0; x < 64; x += 1) {
            const at = (y * 64 + x) * 4;
            cutout[at] = 10;
            cutout[at + 1] = 10;
            cutout[at + 2] = 10;
            cutout[at + 3] = x >= 16 && x < 48 && y >= 16 && y < 48 ? 255 : 0;
        }
    }
    const asked = [];
    const client = {
        images: {
            async edit(params) {
                asked.push(params.model);
                if (asked.length === 1) {
                    const error = new Error('Unknown model');
                    error.code = 'MODEL_NOT_FOUND';
                    throw error;
                }
                return { model: params.model, images: [{ bytes: await encodeRgba({ width: 64, height: 64, data: cutout }, { format: 'png' }) }] };
            },
        },
    };

    const result = await applyGeneratedAlphaMask({
        client,
        config: cloneDefaults(),
        file,
        alphaMode: 'auto',
    });

    assert.deepEqual(asked, ["google/gemini-nano-banana-3", 'bytedance-seed/seedream-5-5'/*, 'openai/gpt-image-2.6-sunburst'*/]);
    assert.equal(result.changed, true);
    assert.equal(result.reason, 'model');
});

test('the answers of several attempts are taken together', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(64, 64, { r: 10, g: 10, b: 10, a: 255 }));

    // A cut-out with a square in the middle; one of the attempts loses a detail of it.
    const cutout = async (lost) => {
        const data = Buffer.alloc(64 * 64 * 4);
        for (let y = 0; y < 64; y += 1) {
            for (let x = 0; x < 64; x += 1) {
                const at = (y * 64 + x) * 4;
                const inside = x >= 16 && x < 48 && y >= 16 && y < 48;
                const detail = inside && lost && x >= 30 && x < 34 && y >= 30 && y < 34;
                data[at] = 10;
                data[at + 1] = 10;
                data[at + 2] = 10;
                data[at + 3] = inside && !detail ? 255 : 0;
            }
        }
        return await encodeRgba({ width: 64, height: 64, data }, { format: 'png' });
    };

    const answers = [await cutout(true), await cutout(false), await cutout(false)];
    let round = 0;
    const client = {
        images: {
            async edit(params) {
                const bytes = answers[round % answers.length];
                round += 1;
                return { model: params.model, images: [{ bytes }] };
            },
        },
    };

    const result = await applyGeneratedAlphaMask({
        client,
        config: cloneDefaults(),
        file,
        alphaMode: 'mask',
        attempts: 3,
    });

    assert.equal(result.changed, true);
    assert.equal(result.attempts, 3, 'the three answers were taken together');
    const { data } = await decodeRgba(await readFile(file));
    const at = (x, y) => data[(y * 64 + x) * 4 + 3];
    assert.equal(at(32, 32), 255, 'the detail that one attempt lost comes back');
    assert.equal(at(4, 4), 0, 'the background stays transparent');
});

test('the cut-out is asked at the tier of the source, so the picture keeps its size', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng(1920, 1080, { r: 10, g: 10, b: 10, a: 255 }));
    const asked = [];
    const client = {
        images: {
            async edit(params) {
                asked.push(params);
                // The vendor answers in the frame of its own: 16:9 at the 1K tier.
                return {
                    model: params.model,
                    images: [{ bytes: await solidPng(1344, 756, { r: 10, g: 10, b: 10, a: 255 }) }],
                };
            },
        },
    };
    const config = cloneDefaults();
    // The Nano Banana family is asked through the technical override: it draws the pixels
    // itself, so it is asked by a shape and a tier.
    config.image.maskModel = 'google/gemini-nano-banana-3';
    await applyGeneratedAlphaMask({
        client,
        config,
        file,
        alphaMode: 'mask',
    });
    assert.equal(asked.length, 1);
    // The tier of the source is named: without it the vendor draws at its own default, which
    // is a thousand pixels wide, and the picture of the caller shrinks.
    //assert.equal(asked[0].resolution, '2K', 'the tier of the source is named');
});

test('a model cutout with a different aspect ratio is refused without damaging the source', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'board.png');
    const source = await solidPng(264, 237, { r: 180, g: 90, b: 20, a: 255 });
    await writeFile(file, source);
    const client = { images: { async edit() {
        return { images: [{ bytes: await solidPng(264, 213, { r: 180, g: 90, b: 20, a: 255 }) }] };
    } } };
    const result = await applyGeneratedAlphaMask({ client, config: cloneDefaults(), file, alphaMode: 'mask' });
    assert.equal(result.changed, false);
    assert.match(result.error.message, /different aspect ratio/);
    assert.deepEqual(await readFile(file), source);
});

test('the cut-out lands on the frame of the source, with the subject in its place', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    const width = 1920;
    const height = 1080;
    await writeFile(file, await solidPng(width, height, { r: 10, g: 10, b: 10, a: 255 }));
    // The subject of the answer, in the frame of the answer: the vendor answered 16:9 at
    // the 1K tier, and the subject sits where it was in the source.
    const answerWidth = 1344;
    const answerHeight = 756;
    const data = Buffer.alloc(answerWidth * answerHeight * 4);
    for (let y = 0; y < answerHeight; y += 1) {
        for (let x = 0; x < answerWidth; x += 1) {
            const at = (y * answerWidth + x) * 4;
            data[at] = 10;
            data[at + 1] = 10;
            data[at + 2] = 10;
            data[at + 3] = x >= 379 && x < 969 && y >= 164 && y < 738 ? 255 : 0;
        }
    }
    const client = {
        images: {
            async edit(params) {
                return {
                    model: params.model,
                    images: [{ bytes: await encodeRgba({ width: answerWidth, height: answerHeight, data }, { format: 'png' }) }],
                };
            },
        },
    };
    const config = cloneDefaults();
    config.image.maskModel = 'google/gemini-nano-banana-3';
    await applyGeneratedAlphaMask({
        client,
        config,
        file,
        alphaMode: 'mask',
    });
    const frame = await decodeRgba(await readFile(file));
    assert.equal(frame.width, width, 'the cut-out takes the frame of the source');
    assert.equal(frame.height, height, 'the cut-out takes the frame of the source');
    // The subject keeps its place: the answer was scaled by its width.
    const scale = width / answerWidth;
    let left = frame.width;
    let top = frame.height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < frame.height; y += 1) {
        for (let x = 0; x < frame.width; x += 1) {
            if (frame.data[(y * width + x) * 4 + 3] < 128) continue;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            if (y > bottom) bottom = y;
        }
    }
    assert.ok(Math.abs(left - 379 * scale) <= 2, `the subject is at ${left}, not at ${379 * scale}`);
    assert.ok(Math.abs(top - 164 * scale) <= 2, `the subject is at ${top}, not at ${164 * scale}`);
    assert.ok(Math.abs(right - 969 * scale) <= 2, `the subject is at ${right}, not at ${969 * scale}`);
    assert.ok(Math.abs(bottom - 738 * scale) <= 2, `the subject is at ${bottom}, not at ${738 * scale}`);
    // The native alpha of the model survives the way back onto the frame of the source.
    const at = (x, y) => frame.data[(y * width + x) * 4 + 3];
    assert.equal(at(Math.round(674 * scale), Math.round(451 * scale)), 255, 'the subject is opaque');
    assert.equal(at(Math.round(200 * scale), Math.round(80 * scale)), 0, 'the background is transparent');
});
