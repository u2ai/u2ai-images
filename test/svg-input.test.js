/**
 * @file test/svg-input.test.js
 * @purpose Tests of the vector document on the input and of the drawer: a text model writes the
 *          document, and an SVG that goes into a model is drawn locally.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, roles/svg-drawer, image/svg,
 *          commands/edit
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';

import { SVG_DRAWER_INSTRUCTIONS, drawSvgDocument } from '../src/roles/svg-drawer.js';
import { svgToPng } from '../src/image/svg.js';

/** A document that opens. */
const DOCUMENT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">'
    + '<rect x="8" y="8" width="48" height="48" rx="8" fill="#2f6f4f"/></svg>';

/**
 * A client that answers with the document it is given.
 * @param {string} text
 * @returns {object}
 */
function fakeClient(text) {
    return {
        responses: {
            async create() {
                return { output_text: text };
            },
            text(answer) {
                return answer.output_text;
            },
        },
    };
}

/**
 * A directory of its own.
 * @returns {Promise<{ dir: string }>}
 */
async function tempDir() {
    return { dir: await mkdtemp(path.join(os.tmpdir(), 'ai-svg-input-')) };
}

test('the instructions of the drawer ask for a document and not for a picture', () => {
    assert.match(SVG_DRAWER_INSTRUCTIONS, /viewBox/);
    assert.match(SVG_DRAWER_INSTRUCTIONS, /no raster/i);
    assert.match(SVG_DRAWER_INSTRUCTIONS, /font-size/);
});

test('a text model draws the document, and it is written whole', async () => {
    const { dir } = await tempDir();
    try {
        const result = await drawSvgDocument({
            client: fakeClient(JSON.stringify({ document: DOCUMENT, notes: [] })),
            config: { model: 'a-model' },
            prompt: 'a green badge',
            output: 'assets/badge.svg',
            cwd: dir,
            width: 64,
            height: 64,
        });
        assert.equal(result.ok, true);
        assert.equal(result.path, 'assets/badge.svg');
        const written = await readFile(path.join(dir, 'assets', 'badge.svg'), 'utf8');
        assert.match(written, /<svg/);
        assert.match(written, /viewBox="0 0 64 64"/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a document that does not open is not written', async () => {
    const { dir } = await tempDir();
    try {
        const result = await drawSvgDocument({
            client: fakeClient(JSON.stringify({ document: 'this is not a document', notes: [] })),
            config: { model: 'a-model' },
            prompt: 'a green badge',
            output: 'assets/badge.svg',
            cwd: dir,
        });
        assert.equal(result.ok, false);
        assert.match(result.reason, /does not open/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a model that answers with prose is not a document', async () => {
    const { dir } = await tempDir();
    try {
        const result = await drawSvgDocument({
            client: fakeClient('I would draw a green badge.'),
            config: { model: 'a-model' },
            prompt: 'a green badge',
            output: 'assets/badge.svg',
            cwd: dir,
        });
        assert.equal(result.ok, false);
        assert.match(result.reason, /did not answer/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the SVG of the input is drawn locally, without a model', async () => {
    const { dir } = await tempDir();
    try {
        await writeFile(path.join(dir, 'badge.svg'), DOCUMENT, 'utf8');
        const drawn = await svgToPng(Buffer.from(DOCUMENT, 'utf8'));
        assert.ok(drawn, 'the document is drawn');
        assert.equal(drawn.width, 64);
        assert.equal(drawn.height, 64);
        // The PNG of the document carries the pixels of it.
        assert.ok(drawn.png.length > 0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
