/**
 * @file test/media-image-size.test.js
 * @module test/media-image-size
 * @purpose Tests of the size of a picture, read from its own bytes.
 * @depends node:test, node:assert, media/image-size, media/tools
 * @ai.tags test, media, size
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import {
    detectMediaMime,
    readAnimationInfo,
    readRasterSize,
    svgSize,
    pictureSize,
    pictureSizes,
    formatSize,
} from '@u2ai/shared/media-image-size';
import { mediaSize } from '@u2ai/shared/media-tools';

/**
 * A temporary directory that cleans itself up.
 * @returns {Promise<string>}
 */
async function tempDir() {
    return await mkdtemp(path.join(os.tmpdir(), 'ai-image-media-size-'));
}

/**
 * A PNG of the given frame, made by sharp.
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

test('the size of a PNG is read from its header', async () => {
    const png = await pngOf(64, 32);
    assert.deepEqual(readRasterSize(png, 'image/png'), { width: 64, height: 32 });
});

test('the size of a JPEG is read from its header', async () => {
    const { default: sharp } = await import('sharp');
    const jpeg = await sharp(await pngOf(120, 80)).jpeg().toBuffer();
    assert.deepEqual(readRasterSize(jpeg, 'image/jpeg'), { width: 120, height: 80 });
});

test('the size of a GIF and of a WebP is read from their headers', async () => {
    const { default: sharp } = await import('sharp');
    const gif = await sharp(await pngOf(48, 24)).gif().toBuffer();
    assert.deepEqual(readRasterSize(gif, 'image/gif'), { width: 48, height: 24 });
    const webp = await sharp(await pngOf(48, 24)).webp().toBuffer();
    assert.deepEqual(readRasterSize(webp, 'image/webp'), { width: 48, height: 24 });
});

test('the mime type is told by the bytes, not by the name', async () => {
    const png = await pngOf(8, 8);
    // Имя врёт, а байты — нет.
    assert.equal(detectMediaMime('picture.jpg', png), 'image/png');
    assert.equal(detectMediaMime('picture.png', null), 'image/png');
    assert.equal(detectMediaMime('picture.svg', null), 'image/svg+xml');
    assert.equal(detectMediaMime('picture.unknown', null), null);
});

test('the size of a vector is its viewBox and its width', () => {
    const size = svgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"></svg>');
    assert.equal(size.width, 24);
    assert.equal(size.height, 24);
    assert.equal(size.viewBox, '0 0 24 24');
    assert.equal(size.ratio, 1);
});

test('the percentage of a vector is not a size', () => {
    const size = svgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100%" height="100%"></svg>');
    assert.equal(size.width, null);
    assert.equal(size.height, null);
    assert.equal(size.viewBox, '0 0 100 50');
});

test('the animation of a GIF is read from its header', async () => {
    const { default: sharp } = await import('sharp');
    const first = await pngOf(16, 16, 200);
    const second = await pngOf(16, 16, 100);
    const gif = await sharp([first, second], { join: { across: 1, animated: true } })
        .gif({ loop: 0, delay: [120, 80] })
        .toBuffer();
    const animation = readAnimationInfo(gif, 'image/gif');
    assert.equal(animation.frames, 2);
    assert.deepEqual(animation.delays, [120, 80]);
    assert.equal(animation.loop, 0);
    assert.equal(animation.duration, 200);
});

test('the animation of a WebP is read from its header', async () => {
    const { default: sharp } = await import('sharp');
    const first = await pngOf(16, 16, 200);
    const second = await pngOf(16, 16, 100);
    const webp = await sharp([first, second], { join: { across: 1, animated: true } })
        .webp({ loop: 0, delay: [50, 50] })
        .toBuffer();
    const animation = readAnimationInfo(webp, 'image/webp');
    assert.equal(animation.frames, 2);
    assert.deepEqual(animation.delays, [50, 50]);
    assert.equal(animation.loop, 0);
});

test('the size of a picture of the project is answered with the numbers', async () => {
    const dir = await tempDir();
    try {
        await writeFile(path.join(dir, 'a.png'), await pngOf(100, 50));
        const size = await pictureSize(dir, 'a.png');
        assert.equal(size.width, 100);
        assert.equal(size.height, 50);
        assert.equal(size.ratio, 2);
        assert.equal(size.bytes > 0, true);
        assert.equal(size.error, null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('several pictures are answered at once', async () => {
    const dir = await tempDir();
    try {
        await writeFile(path.join(dir, 'a.png'), await pngOf(10, 10));
        await writeFile(path.join(dir, 'b.png'), await pngOf(20, 40));
        const sizes = await pictureSizes(dir, ['a.png', 'b.png']);
        assert.equal(sizes.length, 2);
        assert.equal(sizes[0].width, 10);
        assert.equal(sizes[1].width, 20);
        assert.equal(sizes[1].ratio, 0.5);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a missing file is answered with the reason, not with a crash', async () => {
    const dir = await tempDir();
    try {
        const size = await pictureSize(dir, 'nope.png');
        assert.equal(size.width, null);
        assert.match(size.error, /not readable/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the size of a picture is written in one line', async () => {
    const line = formatSize({
        path: 'a.png', width: 100, height: 50, viewBox: null, ratio: 2, bytes: 1234,
        frames: 0, delays: [], loop: null, duration: 0, error: null,
    });
    assert.match(line, /a\.png/);
    assert.match(line, /100×50/);
    assert.match(line, /1234 bytes/);
});

test('the animation is written in one line too', () => {
    const line = formatSize({
        path: 'a.gif', width: 16, height: 16, viewBox: null, ratio: 1, bytes: 900,
        frames: 3, delays: [10, 10, 10], loop: 0, duration: 30, error: null,
    });
    assert.match(line, /3 frames/);
    assert.match(line, /endless/);
});

test('a path outside the working directory is refused', async () => {
    const dir = await tempDir();
    try {
        const answer = await mediaSize({ root: dir, paths: ['../escape.png'] });
        assert.equal(answer.ok, false);
        assert.match(answer.text, /outside/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('one bad path does not kill the good ones', async () => {
    const dir = await tempDir();
    try {
        await writeFile(path.join(dir, 'a.png'), await pngOf(10, 10));
        const answer = await mediaSize({ root: dir, paths: ['a.png', '../escape.png'] });
        assert.equal(answer.ok, true);
        assert.equal(answer.sizes.filter((item) => item.width !== null).length, 1);
        assert.match(answer.text, /outside/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
