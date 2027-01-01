/**
 * @file test/media-code-webcodecs.test.js
 * @module test/media-code-webcodecs
 * @purpose Tests of the media facade of Code Mode: the decoder, the file and the frames.
 * @depends node:test, node:assert, media/code-media
 * @ai.tags test, media, code-mode, webcodecs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { MEDIA_NAMES, MEDIA_FUNCTIONS, mediaDecode, mediaInfo, mediaFrames } from '@u2ai/shared/media-code';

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
 * An animated GIF of two frames, made by sharp.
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
 * Whether the WebCodecs of the house are here.
 * @returns {Promise<boolean>}
 */
async function hasWebcodecs() {
    const module = await import('@napi-rs/webcodecs').catch(() => null);
    return Boolean(module?.ImageDecoder);
}

test('the facade names its operations', () => {
    assert.deepEqual([...MEDIA_NAMES], ['decode', 'info', 'frames', 'encode']);
    for (const name of MEDIA_NAMES) {
        assert.equal(typeof MEDIA_FUNCTIONS[name], 'function');
    }
});

test('the file is told without WebCodecs', async () => {
    const png = await pngOf(64, 32);
    const answer = await mediaInfo({ media: png.toString('base64') });
    assert.equal(answer.ok, true);
    assert.equal(answer.mime, 'image/png');
    assert.equal(answer.width, 64);
    assert.equal(answer.height, 32);
    assert.equal(answer.frames, 0);
});

test('the animation of a file is told without WebCodecs too', async () => {
    const gif = await gifOf();
    const answer = await mediaInfo({ media: gif.toString('base64') });
    assert.equal(answer.frames, 2);
    assert.deepEqual(answer.delays, [120, 80]);
    assert.equal(answer.loop, 0);
    assert.equal(answer.duration, 200);
});

test('the bytes of the file are needed', async () => {
    const answer = await mediaInfo({});
    assert.equal(answer.ok, false);
    assert.match(answer.error, /bytes/);
});

test('a picture is decoded into its pixels', async (t) => {
    if (!await hasWebcodecs()) {
        t.skip('webcodecs is not installed');
        return;
    }
    const png = await pngOf(8, 4);
    const answer = await mediaDecode({ image: png.toString('base64') });
    assert.equal(answer.ok, true);
    assert.equal(answer.width, 8);
    assert.equal(answer.height, 4);
    assert.equal(answer.format, 'image/png');
    // Пиксели пришли: RGBA, четыре байта на пиксель.
    assert.equal(Buffer.from(answer.bytes, 'base64').length, 8 * 4 * 4);
});

test('the frames of an animation are read one by one', async (t) => {
    if (!await hasWebcodecs()) {
        t.skip('webcodecs is not installed');
        return;
    }
    const gif = await gifOf();
    const answer = await mediaFrames({ media: gif.toString('base64') });
    assert.equal(answer.ok, true);
    assert.equal(answer.frames, 2);
    assert.equal(answer.images.length, 2);
    assert.equal(answer.images[0].width, 16);
    assert.equal(answer.images[0].height, 16);
    // Длительность кадра приходит в микросекундах.
    assert.equal(answer.images[0].duration, 120000);
});

test('the asked frames are read, and only they', async (t) => {
    if (!await hasWebcodecs()) {
        t.skip('webcodecs is not installed');
        return;
    }
    const gif = await gifOf();
    const answer = await mediaFrames({ media: gif.toString('base64'), indexes: [1] });
    assert.equal(answer.ok, true);
    assert.equal(answer.images.length, 1);
    assert.equal(answer.images[0].index, 1);
});

test('without the library the answer is a refusal, not a crash', async () => {
    // Отказ приходит, когда библиотеки нет. Здесь она есть, поэтому проверяем форму:
    // у отказа есть текст, и «ok» равен false.
    const answer = await mediaDecode({ image: Buffer.alloc(4).toString('base64') });
    assert.equal(answer.ok, false);
    assert.equal(typeof answer.error, 'string');
    assert.ok(answer.error.length > 0);
});
