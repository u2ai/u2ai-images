/**
 * @file test/compose.test.js
 * @module test/compose
 * @purpose Tests of the local compositor: blend modes, side-by-side layouts, fitting, anchoring,
 *          canvas extension and the `compose` command.
 * @depends node:test, node:assert, node:fs/promises, image/compose, image/blend, commands/compose
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';

import { blendFrame, normalizeBlendMode, BLEND_MODES } from '../src/image/blend.js';
import { composeImages } from '../src/image/compose.js';
import { encodeRgba, decodeRgba } from '../src/image/raster.js';
import { run as runCompose } from '../src/commands/compose.js';

const solid = (width, height, [r, g, b, a = 255]) => {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        data[i * 4] = r;
        data[i * 4 + 1] = g;
        data[i * 4 + 2] = b;
        data[i * 4 + 3] = a;
    }
    return { width, height, data };
};

const pixel = (frame, x, y) => {
    const at = (y * frame.width + x) * 4;
    return Array.from(frame.data.subarray(at, at + 4));
};

const fakeRenderer = () => {
    const json = [];
    const lines = [];
    return {
        json,
        lines,
        renderer: {
            line(kind, text) { lines.push(`${kind}: ${text}`); },
            json(payload) { json.push(payload); },
            event() {},
            files() {},
            plan() {},
        },
    };
};

test('the blend modes of the compositor normalize and compute the common formulas', () => {
    assert.ok(BLEND_MODES.includes('normal'));
    assert.equal(normalizeBlendMode('source-over'), 'normal');
    assert.equal(normalizeBlendMode('plus'), 'add');
    assert.equal(normalizeBlendMode('minus'), 'subtract');
    assert.equal(normalizeBlendMode('nope'), null);

    const red = solid(1, 1, [200, 0, 0, 255]);
    const blue = solid(1, 1, [0, 0, 200, 255]);
    const run = (mode, opacity = 1) => {
        const canvas = { width: 1, height: 1, data: Buffer.from(red.data) };
        blendFrame(canvas, blue, { mode, opacity });
        return pixel(canvas, 0, 0);
    };
    assert.deepEqual(run('normal'), [0, 0, 200, 255]);
    assert.deepEqual(run('multiply'), [0, 0, 0, 255]);
    assert.deepEqual(run('screen'), [200, 0, 200, 255]);
    assert.deepEqual(run('add'), [200, 0, 200, 255]);
    assert.deepEqual(run('darken'), [0, 0, 0, 255]);
    assert.deepEqual(run('lighten'), [200, 0, 200, 255]);
    assert.deepEqual(run('difference'), [200, 0, 200, 255]);
    assert.deepEqual(run('average'), [100, 0, 100, 255]);
    assert.deepEqual(run('subtract'), [200, 0, 0, 255]);
    // Half opacity of the source over an opaque destination.
    const half = run('normal', 0.5);
    assert.deepEqual(half, [100, 0, 100, 255]);
    // A transparent destination keeps the source colour and alpha.
    const empty = { width: 1, height: 1, data: Buffer.alloc(4) };
    blendFrame(empty, blue, { mode: 'multiply' });
    assert.deepEqual(pixel(empty, 0, 0), [0, 0, 200, 255]);
});

test('compose blends overlays with modes, opacity, anchors and extend', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-compose-'));
    try {
        const basePath = path.join(dir, 'base.png');
        const topPath = path.join(dir, 'top.png');
        await writeFile(basePath, await encodeRgba(solid(4, 4, [200, 0, 0, 255])));
        await writeFile(topPath, await encodeRgba(solid(2, 2, [0, 0, 200, 255])));

        const result = await composeImages({
            files: ['base.png', 'top.png'],
            output: 'blend.png',
            layout: 'blend',
            blend: 'screen',
            cwd: dir,
        });
        assert.equal(result.layout, 'blend');
        assert.equal(result.width, 4);
        assert.equal(result.height, 4);
        const blended = await decodeRgba(await readFile(path.join(dir, 'blend.png')));
        // The 2x2 overlay is centered at (1,1): screen(red, blue) = magenta.
        assert.deepEqual(pixel(blended, 0, 0), [200, 0, 0, 255]);
        assert.deepEqual(pixel(blended, 1, 1), [200, 0, 200, 255]);
        assert.deepEqual(pixel(blended, 3, 3), [200, 0, 0, 255]);

        // Extend grows the canvas to the bounds of a larger overlay and keeps the base.
        const bigPath = path.join(dir, 'big.png');
        await writeFile(bigPath, await encodeRgba(solid(6, 6, [0, 200, 0, 255])));
        const extended = await composeImages({
            files: ['base.png', 'big.png'],
            output: 'extended.png',
            layout: 'blend',
            extend: true,
            cwd: dir,
        });
        assert.equal(extended.width, 6);
        assert.equal(extended.height, 6);
        const big = await decodeRgba(await readFile(path.join(dir, 'extended.png')));
        assert.deepEqual(pixel(big, 0, 0), [0, 200, 0, 255]);

        // Size with extend false keeps the canvas and clips the overflow.
        const clipped = await composeImages({
            files: ['base.png', 'big.png'],
            output: 'clipped.png',
            layout: 'blend',
            size: '4x4',
            anchor: 'center',
            cwd: dir,
        });
        assert.equal(clipped.width, 4);
        assert.equal(clipped.height, 4);

        // A top-left anchor places the overlay at the origin and opacity softens it.
        const topLeft = await composeImages({
            files: ['base.png', 'top.png'],
            output: 'topleft.png',
            layout: 'blend',
            anchor: 'top-left',
            opacity: '50',
            cwd: dir,
        });
        assert.equal(topLeft.width, 4);
        const tl = await decodeRgba(await readFile(path.join(dir, 'topleft.png')));
        assert.deepEqual(pixel(tl, 0, 0), [100, 0, 100, 255]);
        assert.deepEqual(pixel(tl, 2, 2), [200, 0, 0, 255]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('compose joins pictures in a row, a column and a grid with gap, colour and fit', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-compose-layout-'));
    try {
        await writeFile(path.join(dir, 'a.png'), await encodeRgba(solid(4, 4, [200, 0, 0, 255])));
        await writeFile(path.join(dir, 'b.png'), await encodeRgba(solid(2, 2, [0, 0, 200, 255])));
        await writeFile(path.join(dir, 'c.png'), await encodeRgba(solid(2, 1, [0, 200, 0, 255])));

        const row = await composeImages({
            files: ['a.png', 'b.png'],
            output: 'row.png',
            layout: 'row',
            gap: 2,
            color: '#ffffff',
            cwd: dir,
        });
        assert.equal(row.width, 10);
        assert.equal(row.height, 4);
        const rowFrame = await decodeRgba(await readFile(path.join(dir, 'row.png')));
        assert.deepEqual(pixel(rowFrame, 0, 0), [200, 0, 0, 255]);
        assert.deepEqual(pixel(rowFrame, 4, 0), [255, 255, 255, 255], 'the gap is the background colour');
        // The 2x2 picture is centered in its 4x4 cell at (7, 1).
        assert.deepEqual(pixel(rowFrame, 7, 1), [0, 0, 200, 255]);
        assert.deepEqual(pixel(rowFrame, 6, 1), [255, 255, 255, 255]);
        assert.deepEqual(pixel(rowFrame, 5, 1), [255, 255, 255, 255]);

        const column = await composeImages({
            files: ['a.png', 'b.png'],
            output: 'column.png',
            layout: 'column',
            cwd: dir,
        });
        assert.equal(column.width, 4);
        assert.equal(column.height, 8);
        const colFrame = await decodeRgba(await readFile(path.join(dir, 'column.png')));
        assert.deepEqual(pixel(colFrame, 1, 5), [0, 0, 200, 255]);

        const grid = await composeImages({
            files: ['a.png', 'b.png', 'c.png'],
            output: 'grid.png',
            layout: 'grid',
            cols: 2,
            gap: 1,
            fit: 'contain',
            width: 4,
            height: 4,
            cwd: dir,
        });
        assert.equal(grid.width, 4 * 2 + 1);
        assert.equal(grid.height, 4 * 2 + 1);
        const gridFrame = await decodeRgba(await readFile(path.join(dir, 'grid.png')));
        // The 2x1 picture is scaled to 4x2 and centered vertically in its 4x4 cell.
        assert.deepEqual(pixel(gridFrame, 1, 6), [0, 200, 0, 255]);
        assert.equal(pixel(gridFrame, 1, 5)[3], 0);

        // fill stretches a picture to the cell frame.
        const filled = await composeImages({
            files: ['a.png', 'b.png'],
            output: 'filled.png',
            layout: 'row',
            fit: 'fill',
            width: 4,
            height: 2,
            cwd: dir,
        });
        assert.equal(filled.width, 8);
        assert.equal(filled.height, 2);
        const filledFrame = await decodeRgba(await readFile(path.join(dir, 'filled.png')));
        assert.deepEqual(pixel(filledFrame, 7, 1), [0, 0, 200, 255]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the compose command writes the picture and reports the layout', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-compose-cli-'));
    try {
        await writeFile(path.join(dir, 'a.png'), await encodeRgba(solid(2, 2, [10, 20, 30, 255])));
        await writeFile(path.join(dir, 'b.png'), await encodeRgba(solid(2, 2, [40, 50, 60, 255])));
        const { renderer, json } = fakeRenderer();
        const code = await runCompose({
            options: {
                positionals: ['a.png', 'b.png'],
                out: 'joined.png',
                layout: 'row',
                gap: '4',
                color: 'white',
                json: true,
                dryRun: false,
            },
            renderer,
            config: {},
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.equal(json[0].command, 'compose');
        assert.equal(json[0].layout, 'row');
        assert.equal(json[0].width, 8);
        assert.equal(json[0].height, 2);
        assert.ok(await readFile(path.join(dir, 'joined.png')));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
