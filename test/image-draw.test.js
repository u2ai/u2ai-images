/**
 * @file test/image-draw.test.js
 * @purpose Tests of the local drawing: the shapes and the text of a decorative layer, without
 *          a model.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, image/draw, image/raster
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';

import { DRAW_SHAPES, drawPicture, drawPictureBytes } from '../src/image/draw.js';
import { decodeRgba } from '../src/image/raster.js';

/**
 * A directory of its own.
 * @returns {Promise<{ dir: string }>}
 */
async function tempDir() {
    return { dir: await mkdtemp(path.join(os.tmpdir(), 'ai-image-draw-')) };
}

test('the shapes of the layer are the five of the house', () => {
    assert.deepEqual([...DRAW_SHAPES], ['rect', 'circle', 'ellipse', 'line', 'text']);
});

test('the drawing makes a picture of the frame that was asked for', async () => {
    const { dir } = await tempDir();
    try {
        const drawn = await drawPictureBytes({
            width: 120,
            height: 60,
            background: '#ffffff',
            shapes: [
                { kind: 'rect', x: 0, y: 0, width: 120, height: 60, fill: '#2f6f4f' },
                { kind: 'rect', x: 10, y: 10, width: 40, height: 20, fill: '#ffffff' },
            ],
        });
        assert.ok(drawn, 'the picture is drawn');
        assert.equal(drawn.width, 120);
        assert.equal(drawn.height, 60);
        const frame = await decodeRgba(drawn.png, 'auto');
        assert.equal(frame.width, 120);
        // The green of the rectangle is there.
        assert.ok(frame.data[0] < 100, 'the background of the shape is green');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the drawing is written to the disk', async () => {
    const { dir } = await tempDir();
    try {
        const result = await drawPicture({
            drawing: { width: 40, height: 40, background: '#000000', shapes: [] },
            output: 'assets/layer.png',
            cwd: dir,
        });
        assert.equal(result.rel, 'assets/layer.png');
        assert.equal(result.width, 40);
        const bytes = await readFile(path.join(dir, 'assets', 'layer.png'));
        assert.ok(bytes.length > 0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
