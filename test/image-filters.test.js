/**
 * @file test/image-filters.test.js
 * @purpose Tests of the local filters of a picture: the blur, the sharpen, the change of the
 *          colours and the grey.
 *
 * The filters are the edits of a picture that no model is paid for, so they have to work on
 * every machine — and they have to give the same picture in every engine.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, image/filters, image/raster
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import { applyFilter, blurBytes, FILTER_NAMES, grayscaleBytes, modulateBytes } from '../src/image/filters.js';
import { decodeRgba, encodeRgba } from '../src/image/raster.js';

/**
 * A picture of a solid colour.
 * @param {number} width
 * @param {number} height
 * @param {number[]} rgb
 * @returns {Promise<Buffer>}
 */
async function solidPng(width = 40, height = 40, rgb = [200, 30, 40]) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = rgb[0];
        data[i + 1] = rgb[1];
        data[i + 2] = rgb[2];
        data[i + 3] = 255;
    }
    return await encodeRgba({ width, height, data }, { format: 'png' });
}

/**
 * A picture of its own in a temporary directory.
 * @returns {Promise<{ dir: string, file: string }>}
 */
async function tempPicture() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-filters-'));
    const file = path.join(dir, 'a.png');
    await writeFile(file, await solidPng());
    return { dir, file };
}

test('the filters of the layer are the four of the house', () => {
    assert.deepEqual([...FILTER_NAMES], ['blur', 'sharpen', 'modulate', 'grayscale']);
});

test('the blur changes the picture and keeps its frame', async () => {
    const { dir, file } = await tempPicture();
    try {
        const bytes = await blurBytes(await import('node:fs/promises').then((fs) => fs.readFile(file)), { radius: 2 });
        assert.ok(bytes, 'the picture is blurred');
        const frame = await decodeRgba(bytes, 'auto');
        assert.equal(frame.width, 40);
        assert.equal(frame.height, 40);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the grey of a picture takes the colour out of it', async () => {
    const { dir, file } = await tempPicture();
    try {
        const { readFile } = await import('node:fs/promises');
        const bytes = await grayscaleBytes(await readFile(file));
        assert.ok(bytes);
        const frame = await decodeRgba(bytes, 'auto');
        // The red of the picture is gone: the channels are equal now.
        const at = 0;
        assert.equal(frame.data[at], frame.data[at + 1]);
        assert.equal(frame.data[at + 1], frame.data[at + 2]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the change of the colours takes the saturation out of it', async () => {
    const { dir, file } = await tempPicture();
    try {
        const { readFile } = await import('node:fs/promises');
        const bytes = await modulateBytes(await readFile(file), { saturation: 0 });
        assert.ok(bytes);
        const frame = await decodeRgba(bytes, 'auto');
        assert.equal(frame.data[0], frame.data[1]);
        assert.equal(frame.data[1], frame.data[2]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the filter of a file is written and the answer says so', async () => {
    const { dir, file } = await tempPicture();
    try {
        const result = await applyFilter({ input: file, filter: 'blur', radius: 1, cwd: dir });
        assert.equal(result.changed, true);
        assert.ok(result.bytes.length > 0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a filter that is not known is a refusal', async () => {
    const { dir, file } = await tempPicture();
    try {
        await assert.rejects(
            applyFilter({ input: file, filter: 'nonsense', cwd: dir }),
            /The filter must be one of/,
        );
        await assert.rejects(
            applyFilter({ input: path.join(dir, 'nothing.png'), filter: 'blur', cwd: dir }),
            /not readable/,
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
