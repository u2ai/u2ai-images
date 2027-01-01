/**
 * @file test/jxl-layers.test.js
 * @module test/jxl-layers
 * @purpose Tests of packing and extracting the layers of a JPEG XL file: the embedded layer
 *          frames, the composite fallback and the `jxl pack` / `jxl layers` commands.
 * @depends node:test, node:assert, node:fs/promises, shared/media-jxl, image/raster, commands/jxl
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';

import { jxlPackLayers, jxlExtractLayers } from '@u2ai/shared/media-jxl';
import { decodeRgba, encodeRgba } from '../src/image/raster.js';
import { run as runJxl } from '../src/commands/jxl.js';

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
        },
    };
};

test('a packed JPEG XL embeds its layers and extracts them exactly', async () => {
    const base = solid(6, 4, [200, 40, 10, 255]);
    const layer = {
        ...solid(2, 2, [10, 20, 200, 128]),
        x: 3,
        y: 1,
        blend: 'blend',
        name: 'badge',
    };
    const metadata = { version: 1, kind: 'u2ai-layers-jxl', width: 6, height: 4, layers: [{ name: 'badge' }] };
    const packed = await jxlPackLayers({
        width: 6,
        height: 4,
        base,
        layers: [layer],
        metadata,
        embedLayers: true,
    });
    const extracted = await jxlExtractLayers(packed);
    assert.equal(extracted.source, 'embedded');
    assert.equal(extracted.width, 6);
    assert.equal(extracted.height, 4);
    assert.equal(extracted.base.width, 6);
    assert.equal(extracted.base.height, 4);
    assert.deepEqual(pixel(extracted.base, 0, 0), [200, 40, 10, 255]);
    assert.equal(extracted.layers.length, 1);
    assert.equal(extracted.layers[0].name, 'badge');
    assert.equal(extracted.layers[0].x, 3);
    assert.equal(extracted.layers[0].y, 1);
    assert.equal(extracted.layers[0].blend, 'blend');
    assert.equal(extracted.layers[0].width, 2);
    assert.equal(extracted.layers[0].height, 2);
    assert.deepEqual(pixel(extracted.layers[0], 0, 0), [10, 20, 200, 128]);
    assert.equal(extracted.metadata.kind, 'u2ai-layers-jxl');
});

test('a layered JPEG XL without embedded layer data falls back to its composite', async () => {
    const base = solid(4, 4, [30, 60, 90, 255]);
    const packed = await jxlPackLayers({
        width: 4,
        height: 4,
        base,
        layers: [{ ...solid(2, 2, [200, 0, 0, 255]), x: 0, y: 0, name: 'patch' }],
        embedLayers: false,
    });
    const extracted = await jxlExtractLayers(packed);
    assert.equal(extracted.source, 'composite');
    assert.equal(extracted.layers.length, 0);
    assert.equal(extracted.composite.width, 4);
    assert.equal(extracted.composite.height, 4);
    // The composite has the patch in its corner and the base elsewhere.
    assert.deepEqual(pixel(extracted.composite, 0, 0), [200, 0, 0, 255]);
    assert.deepEqual(pixel(extracted.composite, 3, 3), [30, 60, 90, 255]);
});

test('the jxl command packs pictures and extracts them back', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-layers-'));
    try {
        const base = solid(6, 4, [200, 40, 10, 255]);
        const top = solid(2, 2, [10, 20, 200, 255]);
        await writeFile(path.join(dir, 'base.png'), await encodeRgba(base));
        await writeFile(path.join(dir, 'top.png'), await encodeRgba(top));

        const packRenderer = fakeRenderer();
        const packCode = await runJxl({
            options: {
                positionals: ['pack', 'base.png', 'top.png'],
                out: 'layered.jxl',
                json: true,
                dryRun: false,
            },
            renderer: packRenderer.renderer,
            config: {},
            cwd: dir,
        });
        assert.equal(packCode, 0);
        assert.equal(packRenderer.json[0].action, 'pack');
        assert.equal(packRenderer.json[0].layers, 1);
        assert.ok(await readFile(path.join(dir, 'layered.jxl')));

        const layersRenderer = fakeRenderer();
        const layersCode = await runJxl({
            options: {
                positionals: ['layers', 'layered.jxl'],
                out: 'out',
                json: true,
                dryRun: false,
            },
            renderer: layersRenderer.renderer,
            config: {},
            cwd: dir,
        });
        assert.equal(layersCode, 0);
        assert.equal(layersRenderer.json[0].action, 'layers');
        assert.equal(layersRenderer.json[0].source, 'embedded');
        const files = (await readdir(path.join(dir, 'out'))).sort();
        assert.deepEqual(files, ['00-base.png', '01-top.png']);
        const outBase = await decodeRgba(await readFile(path.join(dir, 'out', '00-base.png')));
        const outTop = await decodeRgba(await readFile(path.join(dir, 'out', '01-top.png')));
        assert.deepEqual(pixel(outBase, 0, 0), [200, 40, 10, 255]);
        assert.deepEqual(pixel(outTop, 0, 0), [10, 20, 200, 255]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the jxl layers command uses the manifest files of a decomposer delivery when they are there', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-manifest-'));
    try {
        const base = solid(4, 4, [30, 60, 90, 255]);
        const layer = solid(2, 2, [200, 0, 0, 255]);
        await writeFile(path.join(dir, 'flat.jxl'), await jxlPackLayers({
            width: 4,
            height: 4,
            base,
            layers: [{ ...layer, x: 1, y: 1, name: 'patch' }],
            embedLayers: false,
            metadata: {
                version: 1,
                kind: 'u2ai-layers-jxl',
                width: 4,
                height: 4,
                base: 'layers/00-base.png',
                layers: [{
                    name: 'patch',
                    path: 'layers/01-patch.png',
                    box: { x: 1, y: 1, width: 2, height: 2 },
                    blend: 'replace',
                }],
            },
        }));
        await mkdir(path.join(dir, 'layers'), { recursive: true });
        await writeFile(path.join(dir, 'layers', '00-base.png'), await encodeRgba(base));
        await writeFile(path.join(dir, 'layers', '01-patch.png'), await encodeRgba(layer));
        const { renderer, json } = fakeRenderer();
        const code = await runJxl({
            options: {
                positionals: ['layers', 'flat.jxl'],
                out: 'out',
                json: true,
                dryRun: false,
            },
            renderer,
            config: {},
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.equal(json[0].source, 'manifest');
        assert.deepEqual((await readdir(path.join(dir, 'out'))).sort(), ['00-base.png', '01-patch.png']);
        const outPatch = await decodeRgba(await readFile(path.join(dir, 'out', '01-patch.png')));
        assert.deepEqual(pixel(outPatch, 0, 0), [200, 0, 0, 255]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the jxl layers command warns and writes the composite when no layer data is embedded', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-image-jxl-fallback-'));
    try {
        const packed = await jxlPackLayers({
            width: 4,
            height: 4,
            base: solid(4, 4, [30, 60, 90, 255]),
            embedLayers: false,
        });
        await writeFile(path.join(dir, 'flat.jxl'), packed);
        const { renderer, json, lines } = fakeRenderer();
        const code = await runJxl({
            options: {
                positionals: ['layers', 'flat.jxl'],
                out: 'out',
                json: true,
                dryRun: false,
            },
            renderer,
            config: {},
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.equal(json[0].source, 'composite');
        assert.ok(lines.some((line) => line.startsWith('warn:')));
        const files = await readdir(path.join(dir, 'out'));
        assert.deepEqual(files, ['composite.png']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
