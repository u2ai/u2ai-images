/**
 * @file test/media-animation.test.js
 * @module test/media-animation
 * @purpose Tests of the foundation of the animations: the frames, the delays and the writing.
 * @depends node:test, node:assert, media/animation, media/apng
 * @ai.tags test, media, animation
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { animationFrames, animationInfo, writeAnimation } from '@u2ai/shared/media-animation';
import { readApng, writeApng } from '@u2ai/shared/media-apng';

/**
 * A PNG of the given size, made by sharp.
 * @param {number} width
 * @param {number} height
 * @param {number} value the grey value of the frame
 * @returns {Promise<Buffer>}
 */
async function pngOf(width, height, value = 200) {
    const { default: sharp } = await import('sharp');
    const data = Buffer.alloc(width * height * 4, value);
    return await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * An animated GIF of two frames.
 * @returns {Promise<Buffer>}
 */
async function gifOf() {
    const { default: sharp } = await import('sharp');
    const first = await pngOf(16, 16, 200);
    const second = await pngOf(16, 16, 100);
    return await sharp([first, second], { join: { across: 1, animated: true } })
        .gif({ loop: 0, delay: [120, 80] })
        .toBuffer();
}

/**
 * Whether the APNG of the house is here.
 * @returns {Promise<boolean>}
 */
async function hasUpng() {
    const module = await import('upng-js').catch(() => null);
    return Boolean(module);
}

test('the animation of a file is told', async () => {
    const gif = await gifOf();
    const answer = await animationInfo({ media: gif });
    assert.equal(answer.ok, true);
    assert.equal(answer.mime, 'image/gif');
    assert.equal(answer.frames, 2);
    assert.deepEqual(answer.delays, [120, 80]);
    assert.equal(answer.loop, 0);
    assert.equal(answer.duration, 200);
});

test('the frames of a GIF are read one by one', async () => {
    const gif = await gifOf();
    const answer = await animationFrames({ media: gif });
    assert.equal(answer.ok, true);
    assert.equal(answer.frames, 2);
    assert.equal(answer.images.length, 2);
    // Кадр — это ровно кадр, а не полоса: высота равна высоте одного кадра.
    assert.equal(answer.images[0].width, 16);
    assert.equal(answer.images[0].height, 16);
    assert.equal(answer.images[0].data.length, 16 * 16 * 4);
});

test('the asked frames are read, and only they', async () => {
    const gif = await gifOf();
    const answer = await animationFrames({ media: gif, indexes: [1] });
    assert.equal(answer.ok, true);
    assert.equal(answer.images.length, 1);
    assert.equal(answer.images[0].index, 1);
});

test('an animation is written as a GIF', async () => {
    const first = await pngOf(8, 8, 200);
    const second = await pngOf(8, 8, 100);
    const answer = await writeAnimation({
        frames: [first, second],
        width: 8,
        height: 8,
        delays: [100, 100],
        loop: 0,
        format: 'gif',
    });
    assert.equal(answer.ok, true);
    assert.equal(answer.format, 'gif');
    assert.equal(answer.frames, 2);
    const bytes = Buffer.from(answer.bytes, 'base64');
    assert.equal(bytes.toString('latin1', 0, 3), 'GIF');
    // Написанный GIF читается обратно: два кадра и их задержки.
    const read = await animationInfo({ media: bytes });
    assert.equal(read.frames, 2);
    assert.deepEqual(read.delays, [100, 100]);
});

test('one frame is a picture, not an animation', async () => {
    const png = await pngOf(8, 8);
    const answer = await writeAnimation({ frames: [png], format: 'gif' });
    assert.equal(answer.ok, true);
    assert.equal(answer.frames, 1);
    assert.equal(answer.format, 'png');
});

test('an APNG is written and read back', async (t) => {
    if (!await hasUpng()) {
        t.skip('upng-js is not installed');
        return;
    }
    const w = 8;
    const h = 8;
    const first = Buffer.alloc(w * h * 4, 200);
    first[3] = 255;
    const second = Buffer.alloc(w * h * 4, 100);
    second[3] = 255;
    const answer = await writeApng({ frames: [first, second], width: w, height: h, delays: [100, 100] });
    assert.equal(answer.ok, true);
    assert.equal(answer.format, 'apng');
    assert.equal(answer.frames, 2);
    const bytes = Buffer.from(answer.bytes, 'base64');
    // В файле есть оба лишних чанка APNG.
    const text = bytes.toString('latin1');
    assert.match(text, /acTL/);
    assert.match(text, /fcTL/);
    const read = await readApng({ media: bytes });
    assert.equal(read.ok, true);
    assert.equal(read.frames, 2);
    assert.equal(read.width, w);
    assert.equal(read.height, h);
    assert.deepEqual(read.delays, [100, 100]);
});

test('the frames of an animation are needed to write one', async () => {
    const answer = await writeAnimation({ frames: [] });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /frames/);
});
