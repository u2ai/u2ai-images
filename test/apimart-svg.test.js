/**
 * @file test/apimart-svg.test.js
 * @module test/apimart-svg
 * @purpose Tests of the native SVG task of Gemini Nano Banana 3 at APIMart: the official
 *          `task: "svg"`, the Ext `svg_layering`, the ordered SVG + preview answer, and the
 *          embedded raster layers of a layered SVG.
 * @depends node:test, node:http, node:assert, openai/client, roles/vectorizer
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';

import { createClient } from '../src/openai/client.js';
import { checkDocument } from '../src/roles/vectorizer.js';

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const GOOD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">'
    + '<g id="background"><rect width="8" height="8" fill="#eee"/></g>'
    + '<g id="mark"><rect x="2" y="2" width="4" height="4" fill="#c33"/></g></svg>';

/**
 * A mock APIMart host: submit/poll JSON plus the SVG and PNG files of the task result.
 * @param {{ ext?: boolean }} options
 * @returns {Promise<{ baseURL: string, requests: object[], close: Function }>}
 */
async function mockApimartSvg({ ext = false } = {}) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            requests.push({ method: req.method, url: req.url, body });
            const host = `http://${req.headers.host}`;
            if (req.url === '/v1/images/generations') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: 'task_svg_1' }] }));
                return;
            }
            if (req.url === '/v1/tasks/task_svg_1') {
                const row = ext
                    ? {
                        url: [`${host}/poster.svg`, `${host}/poster.png`],
                        svg_url: `${host}/poster.svg`,
                        preview_url: `${host}/poster.png`,
                    }
                    : { url: [`${host}/poster.svg`, `${host}/poster.png`] };
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    code: 200,
                    data: { status: 'completed', result: { images: [row] } },
                }));
                return;
            }
            if (req.url === '/poster.svg') {
                res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
                res.end(GOOD_SVG);
                return;
            }
            if (req.url === '/poster.png') {
                res.writeHead(200, { 'Content-Type': 'image/png' });
                res.end(Buffer.from(TINY_PNG, 'base64'));
                return;
            }
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'not found' } }));
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        baseURL: `http://127.0.0.1:${port}/v1`,
        requests,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

/** The configuration of a test: APIMart is the only host of the picture pool. */
const configFor = (baseURL, extra = {}) => ({
    baseURL,
    apiKey: 'test-key',
    timeoutMs: 5_000,
    retries: 0,
    limits: { retries: 0 },
    backends: [{ baseURL, apiKey: 'test-key' }],
    imagesBackends: [{ baseURL, apiKey: 'test-key', protocol: 'apimart' }],
    image: { sizeHint: 'auto', div16: 'auto', padToMin: 'auto' },
    fallback: { enabled: true, models: {} },
    explicit: { top: [], image: [] },
    ...extra,
});

test('the official Nano Banana 3 SVG generation goes through the APIMart task and keeps the SVG', async () => {
    const host = await mockApimartSvg({ ext: false });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.generate({
            model: 'google/gemini-nano-banana-3',
            prompt: 'draw a badge',
            format: 'svg',
            size: '1024x1024',
        });
        assert.equal(answer.route, 'apimart');
        assert.equal(answer.model, 'google/gemini-nano-banana-3');
        assert.equal(answer.payloads.length, 1, 'the PNG preview is not kept');
        assert.equal(Buffer.from(answer.payloads[0], 'base64').toString('utf8'), GOOD_SVG);
        const submit = host.requests.find((item) => item.url === '/v1/images/generations');
        const body = JSON.parse(submit.body);
        assert.equal(body.model, 'gemini-nano-banana-3');
        assert.equal(body.task, 'svg');
        assert.equal(body.size, '1:1');
        assert.equal(body.n, 1);
        assert.equal(body.generation_type, undefined);
        assert.equal(body.background, undefined);
        assert.equal(body.mask_url, undefined);
        assert.equal(body.output_format, undefined);
        assert.ok(host.requests.some((item) => item.url === '/v1/tasks/task_svg_1'));
        assert.ok(host.requests.some((item) => item.url === '/poster.svg'));
        assert.equal(host.requests.some((item) => item.url === '/poster.png'), false, 'the preview is not downloaded');
    } finally {
        client.close();
        await host.close();
    }
});

test('the Ext model vectorizes through svg_layering with the source image and keeps the layered SVG', async () => {
    const host = await mockApimartSvg({ ext: true });
    const config = configFor(host.baseURL, {
        purpose: { models: { generate: ['google/gemini-nano-banana-3-ext'] } },
    });
    const client = await createClient({ config });
    try {
        const source = await sharp({
            create: { width: 16, height: 9, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
        }).png().toBuffer();
        const answer = await client.images.vectorize({
            model: 'google/gemini-nano-banana-3-ext',
            prompt: 'trace this picture into editable layers',
            image: { filename: 'poster.png', mime: 'image/png', bytes: source },
        });
        assert.equal(answer.route, 'apimart');
        assert.equal(answer.model, 'google/gemini-nano-banana-3-ext');
        assert.equal(answer.payloads.length, 1);
        assert.equal(Buffer.from(answer.payloads[0], 'base64').toString('utf8'), GOOD_SVG);
        const submit = host.requests.find((item) => item.url === '/v1/images/generations');
        const body = JSON.parse(submit.body);
        assert.equal(body.model, 'gemini-nano-banana-3-ext');
        assert.equal(body.generation_type, 'svg_layering');
        assert.equal('task' in body, false, 'task svg is a 400 for the Ext model');
        assert.equal(body.aspect_ratio, '16:9');
        assert.equal('size' in body, false);
        assert.equal(body.background, undefined);
        assert.equal(body.media_resolution, undefined);
        assert.ok(Array.isArray(body.image_urls) && body.image_urls.length === 1);
        assert.match(body.image_urls[0], /^data:image\/png;base64,/);
    } finally {
        client.close();
        await host.close();
    }
});

test('a layered SVG with inline raster layers is allowed for Nano Banana 3 only', async () => {
    const layered = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">`
        + `<image href="data:image/png;base64,${TINY_PNG}" width="8" height="8"/></svg>`;
    const rejected = await checkDocument({ bytes: Buffer.from(layered) });
    assert.equal(rejected.ok, false);
    assert.match(rejected.reason, /embedded image/);
    const allowed = await checkDocument({ bytes: Buffer.from(layered), allowEmbeddedRaster: true });
    assert.equal(allowed.ok, true);
    const external = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="8" height="8">'
        + '<image href="https://example.com/a.png" width="8" height="8"/></svg>';
    const refused = await checkDocument({ bytes: Buffer.from(external), allowEmbeddedRaster: true });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /external/);
});
