/**
 * @file test/media-jxl.test.js
 * @module test/media-jxl
 * @purpose JPEG XL: encode and decode, direct PNG/base64/data-URL delivery to a model,
 *          animation frames, and the media facade.
 * @depends node:test, node:assert, shared/media-jxl, shared/media-code, image/raster, commands/b64
 * @ai.tags test, jpeg-xl, jxl, media
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import {
    isJxlBytes,
    readJxlSize,
    jxlAvailable,
    jxlDecode,
    jxlDecodePng,
    jxlEncode,
    jxlEncodeAnimation,
    jxlDecodeFrames,
    jxlInfo,
    jxlPackLayers,
    jxlComposite,
    jxlFrameDifference,
    jxlXmp,
} from '@u2ai/shared/media-jxl';
import { mediaDecode, mediaEncode, mediaFrames, mediaInfo } from '@u2ai/shared/media-code';
import { detectMediaMime, pictureSize } from '@u2ai/shared/media-image-size';
import { decodeRgba, encodeRgba, rasterInfo } from '../src/image/raster.js';
import { pictureDataUrl } from '../src/commands/b64.js';
import { sniffImage, readImageSize } from '../src/openai/images.js';
import { applyFilter } from '../src/image/filters.js';

/** A small RGBA frame with a transparent corner. */
function sampleFrame(width = 24, height = 16) {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            data[i] = x * 9;
            data[i + 1] = y * 13;
            data[i + 2] = (x + y) * 5;
            data[i + 3] = (x < 4 || y < 4) ? 128 : 255;
        }
    }
    return { width, height, data };
}

test('the JPEG XL libraries are installed', async () => {
    const availableNow = await jxlAvailable();
    assert.equal(availableNow.decode, true);
    assert.equal(availableNow.encode, true);
    assert.equal(availableNow.layers, true);
});

test('lossless JPEG XL keeps every RGBA byte and the size header', async () => {
    const frame = sampleFrame();
    const bytes = await jxlEncode(frame, { lossless: true });
    assert.equal(isJxlBytes(bytes), true);
    assert.deepEqual(readJxlSize(bytes), { width: frame.width, height: frame.height });
    assert.equal(detectMediaMime('picture.bin', bytes), 'image/jxl');
    assert.equal(detectMediaMime('picture.jxl', null), 'image/jxl');
    const decoded = await jxlDecode(bytes);
    assert.equal(decoded.width, frame.width);
    assert.equal(decoded.height, frame.height);
    assert.equal(decoded.data.length, frame.data.length);
    assert.deepEqual([...decoded.data], [...frame.data]);
});

test('a decoded JPEG XL is a PNG data URL without a temporary file', async () => {
    const frame = sampleFrame();
    const bytes = await jxlEncode(frame, { lossless: true });
    const decoded = await jxlDecodePng(bytes);
    assert.match(decoded.dataUrl, /^data:image\/png;base64,/);
    assert.equal(decoded.base64, decoded.png.toString('base64'));
    assert.equal(decoded.width, frame.width);
    assert.equal(decoded.height, frame.height);
    // The PNG is valid for the raster layer and gives the same pixels back.
    const again = await decodeRgba(decoded.png);
    assert.deepEqual([...again.data], [...frame.data]);
});

test('the raster layer encodes and decodes JPEG XL', async () => {
    const frame = sampleFrame();
    const jxl = await encodeRgba(frame, { format: 'jxl', lossless: true });
    assert.equal(sniffImage(jxl).mime, 'image/jxl');
    assert.deepEqual(readImageSize(jxl), { width: frame.width, height: frame.height });
    const back = await decodeRgba(jxl);
    assert.deepEqual([...back.data], [...frame.data]);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-'));
    try {
        const file = path.join(dir, 'a.jxl');
        await writeFile(file, jxl);
        const info = await rasterInfo(file);
        assert.equal(info.format, 'jxl');
        assert.equal(info.width, frame.width);
        assert.equal(info.height, frame.height);
        const size = await pictureSize(dir, 'a.jxl');
        assert.equal(size.mime, 'image/jxl');
        assert.equal(size.width, frame.width);
        assert.equal(size.error, null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('b64 turns a JPEG XL picture into a PNG data URL a model sees', async () => {
    const frame = sampleFrame();
    const jxl = await encodeRgba(frame, { format: 'jxl', lossless: true });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-b64-'));
    try {
        const file = path.join(dir, 'picture.jxl');
        await writeFile(file, jxl);
        const picture = await pictureDataUrl(file);
        assert.equal(picture.mime, 'image/png');
        assert.equal(picture.sourceMime, 'image/jxl');
        assert.equal(picture.converted, true);
        assert.match(picture.url, /^data:image\/png;base64,/);
        const back = await decodeRgba(Buffer.from(picture.base64, 'base64'));
        assert.deepEqual([...back.data], [...frame.data]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the media facade decodes and encodes JPEG XL in base64', async () => {
    const frame = sampleFrame(8, 8);
    const encoded = await mediaEncode({
        pixels: frame.data.toString('base64'),
        width: frame.width,
        height: frame.height,
        format: 'jxl',
        lossless: true,
    });
    assert.equal(encoded.ok, true);
    assert.equal(encoded.mime, 'image/jxl');
    const info = await mediaInfo({ media: encoded.bytes });
    assert.equal(info.ok, true);
    assert.equal(info.mime, 'image/jxl');
    assert.equal(info.width, 8);
    assert.equal(info.height, 8);
    const decoded = await mediaDecode({ image: encoded.bytes });
    assert.equal(decoded.ok, true);
    assert.equal(decoded.format, 'image/jxl');
    assert.deepEqual([...Buffer.from(decoded.bytes, 'base64')], [...frame.data]);
    assert.match(decoded.dataUrl, /^data:image\/png;base64,/);
    assert.equal(Buffer.from(decoded.png, 'base64').equals(Buffer.from(decoded.dataUrl.split(',')[1], 'base64')), true);
});

test('an animated JPEG XL keeps its frames and delays', async () => {
    const first = sampleFrame(8, 8);
    const second = sampleFrame(8, 8);
    second.data.fill(40);
    const bytes = await jxlEncodeAnimation({
        width: 8,
        height: 8,
        loops: 2,
        frames: [{ data: first.data, duration: 100 }, { data: second.data, duration: 250 }],
    });
    const info = await jxlInfo(bytes);
    assert.equal(info.frames, 2);
    assert.deepEqual(info.delays, [100, 250]);
    assert.equal(info.loop, 2);
    assert.equal(info.duration, 350);
    const decoded = await jxlDecodeFrames(bytes);
    assert.equal(decoded.frames.length, 2);
    assert.deepEqual([...decoded.frames[0].data], [...first.data]);
    assert.deepEqual([...decoded.frames[1].data], [...second.data]);
    const facade = await mediaFrames({ media: bytes.toString('base64') });
    assert.equal(facade.ok, true);
    assert.equal(facade.frames, 2);
    assert.equal(facade.images.length, 2);
    assert.equal(facade.images[0].duration, 100000);
    assert.equal(facade.images[0].width, 8);
});

test('layers pack into one native JPEG XL file whose composite matches the layers', async () => {
    const width = 16;
    const height = 16;
    const base = { width, height, data: Buffer.alloc(width * height * 4) };
    for (let i = 0; i < width * height; i++) {
        base.data[i * 4] = 100;
        base.data[i * 4 + 1] = 100;
        base.data[i * 4 + 2] = 100;
        base.data[i * 4 + 3] = 255;
    }
    const red = { width: 4, height: 4, data: Buffer.alloc(4 * 4 * 4) };
    const blue = { width: 4, height: 4, data: Buffer.alloc(4 * 4 * 4) };
    for (let i = 0; i < 16; i++) {
        red.data[i * 4] = 200;
        red.data[i * 4 + 3] = 128;
        blue.data[i * 4 + 2] = 200;
        blue.data[i * 4 + 3] = 128;
    }
    const metadata = { kind: 'test-layers', layers: ['red', 'blue'] };
    const packed = await jxlPackLayers({
        width,
        height,
        base,
        layers: [
            { ...red, x: 2, y: 2, name: 'red' },
            { ...blue, x: 4, y: 4, name: 'blue' },
        ],
        metadata,
    });
    assert.equal(isJxlBytes(packed), true);
    assert.deepEqual(readJxlSize(packed), { width, height });
    assert.deepEqual(await jxlXmp(packed), metadata);
    const expected = jxlComposite({
        width,
        height,
        base,
        layers: [
            { ...red, x: 2, y: 2, blend: 'blend' },
            { ...blue, x: 4, y: 4, blend: 'blend' },
        ],
    });
    const decoded = await jxlDecode(packed);
    const diff = jxlFrameDifference(expected, decoded);
    assert.ok(diff.maxError <= 1, `the composite differs by ${diff.maxError}`);
    assert.ok(diff.similarity > 99.99);
});

test('a filter keeps a JPEG XL input as JPEG XL', async () => {
    const frame = sampleFrame(12, 12);
    const jxl = await encodeRgba(frame, { format: 'jxl', lossless: true });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-filter-'));
    try {
        const file = path.join(dir, 'in.jxl');
        await writeFile(file, jxl);
        const result = await applyFilter({ input: file, filter: 'grayscale', cwd: dir, engine: 'auto' });
        assert.equal(result.changed, true);
        assert.equal(isJxlBytes(result.bytes), true);
        const decoded = await jxlDecode(result.bytes);
        assert.equal(decoded.width, 12);
        assert.equal(decoded.height, 12);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
