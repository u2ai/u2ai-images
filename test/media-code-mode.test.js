/**
 * @file test/media-code-mode.test.js
 * @module test/media-code-mode
 * @purpose The media of the house is reachable from the program of Code Mode.
 * @depends node:test, node:assert, shared/code-mode, media/code-media
 * @ai.tags test, media, code-mode
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { runCodeModeWorker } from '@u2ai/shared/code-mode';
import { mediaInfo } from '@u2ai/shared/media-code';

/**
 * A PNG of the given size, made by sharp.
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Buffer>}
 */
async function pngOf(width, height) {
    const { default: sharp } = await import('sharp');
    const data = Buffer.alloc(width * height * 4, 200);
    return await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

test('the program reaches the media of the host', async () => {
    const png = await pngOf(8, 4);
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const answer = await library.call('media.info', [{
                    media: '${png.toString('base64')}',
                }]);
                return {
                    mime: answer.mime,
                    width: answer.width,
                    height: answer.height,
                };
            `,
            tools: [],
            facilities: ['media.info'],
        },
        onCall: async () => 'ok',
        onFacility: async (path, args) => {
            if (path !== 'media.info') throw new Error(`There is no facility named ${path}.`);
            return await mediaInfo(args ?? {});
        },
    });
    assert.equal(report.ok, true);
    assert.equal(report.value.mime, 'image/png');
    assert.equal(report.value.width, 8);
    assert.equal(report.value.height, 4);
});

test('the catalogue of the program names the media', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const catalog = await library.catalog();
                const entry = catalog.find((item) => item.name === 'media.info');
                return { found: Boolean(entry), facility: Boolean(entry?.facility) };
            `,
            tools: [],
            facilities: ['media.info'],
            facilityDescriptions: {
                'media.info': { summary: 'Tell what a media file is.', arguments: {} },
            },
        },
        onCall: async () => 'ok',
        onFacility: async (path, args) => {
            if (path !== 'media.info') throw new Error(`There is no facility named ${path}.`);
            return await mediaInfo(args ?? {});
        },
    });
    assert.equal(report.ok, true);
    assert.equal(report.value.found, true);
    assert.equal(report.value.facility, true);
});

test('a facility the host does not have is refused', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                let caught = null;
                try {
                    await library.call('media.nothing', [{}]);
                } catch (error) {
                    caught = error.message;
                }
                return { caught };
            `,
            tools: [],
            facilities: ['media.info'],
        },
        onCall: async () => 'ok',
        onFacility: async (path, args) => {
            if (path !== 'media.info') throw new Error(`There is no facility named ${path}.`);
            return await mediaInfo(args ?? {});
        },
    });
    assert.equal(report.ok, true);
    assert.match(report.value.caught, /no facility|not available|no operation/i);
});
