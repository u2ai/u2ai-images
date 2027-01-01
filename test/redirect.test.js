/**
 * @file test/redirect.test.js
 * @module test/redirect
 * @purpose The redirect of a model: the Nano Banana of Google writes a document through the
 *          text route of the API and the Sunburst of OpenAI is its fallback; a failed operation
 *          (a broken network, a sick host) is taken over by the model of the redirect; the
 *          vectorizer asks the next model of the chain when the document of the first one is broken.
 * @depends node:test, node:http, node:fs/promises, node:os, node:path, model/redirect,
 *          model/vector, openai/client, roles/vectorizer, config/validate
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { cloneDefaults, defaults } from '../src/config/defaults.js';
import { validateConfig } from '../src/config/validate.js';
import { MODEL_REDIRECTS, redirectChain, redirectTarget } from '../src/model/redirect.js';
import {
    canDrawDocument,
    vectorModelChain,
    vectorModelFor,
    vectorModelForRequest,
} from '../src/model/vector.js';
import { DEFAULT_VECTOR_MODEL } from '../src/model/profiles.js';
import { createClient } from '../src/openai/client.js';
import { isOperationFailure } from '../src/openai/fallback.js';
import { encodeRgba } from '../src/image/raster.js';
import { vectorizeAsset } from '../src/roles/vectorizer.js';

const NANO = 'google/gemini-nano-banana-3';
const SUNBURST = 'openai/gpt-image-2.6-sunburst';
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const GOOD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect x="2" y="2" width="4" height="4" fill="#e6283c"/></svg>';

/**
 * A mock host that answers every request with the same handler.
 * @param {(req: object, body: string) => { status?: number, json?: object, text?: string, destroy?: boolean }} handler
 * @returns {Promise<{ baseURL: string, requests: object[], close: Function }>}
 */
async function mockHost(handler) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            requests.push({ method: req.method, url: req.url, body });
            let answer;
            try {
                answer = handler(req, body);
            } catch (error) {
                answer = { status: 500, json: { error: { message: error.message } } };
            }
            if (answer.destroy) {
                // The network broke: the socket dies without an answer.
                req.socket.destroy();
                return;
            }
            const status = answer.status ?? 200;
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(answer.text ?? JSON.stringify(answer.json ?? {}));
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

/** The model named in a multipart edit body. */
function modelOf(body) {
    return /name="model"\r\n\r\n([^\r\n]+)/.exec(body)?.[1] ?? null;
}

/** The configuration of a test: one backend, no key needed. */
const configFor = (baseURL, extra = {}) => ({
    baseURL,
    apiKey: 'test-key',
    timeoutMs: 5_000,
    retries: 0,
    limits: { retries: 0 },
    backends: [{ baseURL }],
    imagesBackends: [{ baseURL }],
    image: { sizeHint: 'auto', div16: 'auto', padToMin: 'auto' },
    fallback: { enabled: true, models: {} },
    redirect: { enabled: true, models: {} },
    explicit: { top: [], image: [] },
    ...extra,
});

/** A temp dir and a small transparent logo with a red square in the middle. */
async function logo() {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'ai-image-redirect-'));
    const input = path.join(cwd, 'logo.png');
    const width = 8;
    const height = 8;
    const data = Buffer.alloc(width * height * 4);
    for (let y = 2; y < 6; y++) {
        for (let x = 2; x < 6; x++) {
            const i = (y * width + x) * 4;
            data[i] = 230;
            data[i + 1] = 40;
            data[i + 2] = 60;
            data[i + 3] = 255;
        }
    }
    await writeFile(input, await encodeRgba({ width, height, data }, { format: 'png' }));
    return { cwd, input };
}

test('the house knows which models draw a document', () => {
    assert.equal(canDrawDocument(SUNBURST), true, 'the gpt-image family takes output_format: svg');
    assert.equal(canDrawDocument(NANO), true, 'the Nano Banana draws the document through the text route');
    assert.equal(canDrawDocument('bytedance-seed/seedream-5-5'), false);
    assert.equal(canDrawDocument('sourceful/riverflow-v2.6-pro'), false);
    assert.equal(canDrawDocument('vendor/other-vector'), true, 'a model the house does not know is trusted');
    assert.equal(canDrawDocument(null), false);
});

test('the Nano Banana falls back to the Sunburst of OpenAI when its text route fails', () => {
    assert.equal(MODEL_REDIRECTS['gemini-nano-banana-3'], DEFAULT_VECTOR_MODEL);
    assert.equal(redirectTarget(cloneDefaults(), NANO), SUNBURST);
    assert.equal(redirectTarget(cloneDefaults(), 'gemini-nano-banana-3'), SUNBURST, 'the bare name finds the same redirect');
    assert.equal(redirectTarget(cloneDefaults(), SUNBURST), null);
    assert.deepEqual(redirectChain(cloneDefaults(), NANO), [SUNBURST]);
    // The configuration wins over the map built in; the switch turns every redirect off.
    const config = cloneDefaults();
    config.redirect.models = { 'google/gemini-nano-banana-3': 'vendor/other-doc' };
    assert.equal(redirectTarget(config, NANO), 'vendor/other-doc');
    config.redirect.enabled = false;
    assert.equal(redirectTarget(config, NANO), null);
    assert.deepEqual(redirectChain(config, NANO), []);
});

test('a pinned vector model that cannot draw a document is redirected to the house model', () => {
    const SEEDREAM = 'bytedance-seed/seedream-5-5';
    const config = cloneDefaults();
    config.vectorModel = SEEDREAM;
    assert.equal(vectorModelFor(config), NANO);
    // An explicit model of the request is redirected the same way.
    assert.equal(vectorModelForRequest(cloneDefaults(), SEEDREAM), NANO);
    assert.equal(vectorModelForRequest(cloneDefaults(), NANO), NANO);
    assert.equal(vectorModelForRequest(cloneDefaults(), SUNBURST), SUNBURST);
    assert.equal(vectorModelForRequest(cloneDefaults(), 'vendor/other-vector'), 'vendor/other-vector');
    assert.equal(vectorModelForRequest(cloneDefaults(), null), NANO);
    // The chain of the document: the model of the request, its redirect, the house model.
    assert.deepEqual(vectorModelChain(cloneDefaults(), NANO), [NANO, SUNBURST]);
    assert.deepEqual(vectorModelChain(cloneDefaults(), SEEDREAM), [NANO, SUNBURST]);
    const pinned = cloneDefaults();
    pinned.redirect.models = { [SUNBURST]: 'vendor/other-doc' };
    assert.deepEqual(vectorModelChain(pinned, NANO), [NANO, SUNBURST, 'vendor/other-doc']);
    assert.deepEqual(vectorModelChain(pinned, SUNBURST), [SUNBURST, 'vendor/other-doc', NANO]);
    // A house without the list falls to the built-in vector model.
    assert.equal(vectorModelFor({}), DEFAULT_VECTOR_MODEL);
});

test('the redirect section of the configuration is checked', () => {
    const config = cloneDefaults();
    assert.doesNotThrow(() => validateConfig(config));
    assert.doesNotThrow(() => validateConfig({
        ...config,
        redirect: { enabled: true, models: { [NANO]: SUNBURST } },
    }));
    assert.throws(
        () => validateConfig({ ...config, redirect: { enabled: 'yes', models: {} } }),
        /redirect\.enabled/,
    );
    assert.throws(
        () => validateConfig({ ...config, redirect: { enabled: true, models: { [NANO]: '' } } }),
        /redirect\.models/,
    );
    assert.throws(
        () => validateConfig({ ...config, redirect: { enabled: true, models: 'nope' } }),
        /redirect\.models/,
    );
    assert.throws(
        () => validateConfig({ ...config, redirect: { enabled: true, models: {}, other: 1 } }),
        /redirect\.other/,
    );
    assert.deepEqual(defaults.redirect, { enabled: true, models: {} });
});

test('an operation failure is a failure another model may survive, a refused request is not', () => {
    assert.equal(isOperationFailure({ code: 'NETWORK_ERROR', message: 'socket hang up' }), true);
    assert.equal(isOperationFailure({ status: 500, message: 'boom' }), true);
    assert.equal(isOperationFailure({ status: 503, message: 'unavailable' }), true);
    assert.equal(isOperationFailure({ code: 'INVALID_RESPONSE', message: 'no picture' }), true);
    assert.equal(isOperationFailure({ status: 400, message: 'bad request' }), false);
    assert.equal(isOperationFailure({ status: 422, message: 'refused' }), false);
    assert.equal(isOperationFailure({ status: 402, message: 'insufficient balance' }), false);
    assert.equal(isOperationFailure({ code: 'ABORTED', message: 'cancelled' }), false);
    assert.equal(isOperationFailure({ code: 'ALL_BACKENDS_FAILED', details: { attempts: [
        { backend: 'https://a/v1', kind: 'request', status: 400, message: 'bad request' },
        { backend: 'https://b/v1', kind: 'network', status: null, message: 'socket hang up' },
    ] } }), false, 'a broken request is broken for every model');
    assert.equal(isOperationFailure({ code: 'ALL_BACKENDS_FAILED', details: { attempts: [
        { backend: 'https://a/v1', kind: 'network', status: null, message: 'socket hang up' },
    ] } }), true);
});

test('a vectorization asked of the Nano Banana goes through the SVG task of the images route', async () => {
    const host = await mockHost(() => ({
        json: {
            data: [
                { b64_json: Buffer.from(GOOD_SVG).toString('base64'), media_type: 'image/svg+xml' },
                { b64_json: TINY_PNG, media_type: 'image/png' },
            ],
        },
    }));
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.vectorize({
            model: NANO,
            prompt: 'trace this picture',
            image: { filename: 'logo.png', mime: 'image/png', bytes: Buffer.from(TINY_PNG, 'base64') },
        });
        assert.equal(host.requests.length, 1, 'the Nano Banana is asked once, through its SVG task');
        assert.match(host.requests[0].url, /\/images\/generations$/);
        const body = JSON.parse(host.requests[0].body);
        assert.equal(body.model, NANO);
        assert.equal(body.task, 'svg');
        assert.equal(body.task_type, undefined);
        assert.equal(body.aspect_ratio, '1:1');
        assert.ok(Array.isArray(body.input_references) && body.input_references.length === 1);
        assert.match(JSON.stringify(body.input_references), /image\/png;base64/);
        assert.equal(answer.model, NANO);
        assert.equal(answer.images.length, 1, 'the PNG preview is not kept');
        assert.equal(Buffer.from(answer.images[0].bytes).toString('utf8'), GOOD_SVG);
    } finally {
        client.close();
        await host.close();
    }
});

test('a generation of an SVG with the Nano Banana goes through the SVG task', async () => {
    const host = await mockHost(() => ({
        json: {
            data: [
                { b64_json: Buffer.from(GOOD_SVG).toString('base64'), media_type: 'image/svg+xml' },
                { b64_json: TINY_PNG, media_type: 'image/png' },
            ],
        },
    }));
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.generate({ model: NANO, prompt: 'draw a badge', format: 'svg' });
        assert.equal(host.requests.length, 1);
        assert.match(host.requests[0].url, /\/images\/generations$/);
        const body = JSON.parse(host.requests[0].body);
        assert.equal(body.model, NANO);
        assert.equal(body.task, 'svg');
        assert.equal(answer.model, NANO);
        assert.equal(answer.route, 'images/generations');
        assert.equal(answer.images.length, 1);
        assert.equal(Buffer.from(answer.images[0].bytes).toString('utf8'), GOOD_SVG);
    } finally {
        client.close();
        await host.close();
    }
});

test('a host without the SVG task falls back to the text route', async () => {
    const host = await mockHost((req) => {
        if (req.url.endsWith('/images/generations')) {
            return { status: 400, json: { error: { message: 'Unknown parameter: task' } } };
        }
        return { json: {
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: GOOD_SVG }] }],
        } };
    });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.generate({ model: NANO, prompt: 'draw a badge', format: 'svg' });
        assert.deepEqual(host.requests.map((item) => item.url), ['/v1/images/generations', '/v1/responses']);
        const body = JSON.parse(host.requests[1].body);
        assert.equal(body.model, NANO);
        assert.equal(answer.route, 'responses');
        assert.equal(Buffer.from(answer.images[0].bytes).toString('utf8'), GOOD_SVG);
    } finally {
        client.close();
        await host.close();
    }
});

test('an images answer without an SVG document falls back to the Sunburst', async () => {
    const host = await mockHost((req) => {
        if (req.url.endsWith('/images/generations')) {
            return { json: { data: [{ b64_json: TINY_PNG, media_type: 'image/png' }] } };
        }
        return { json: { data: [{ b64_json: Buffer.from(GOOD_SVG).toString('base64') }] } };
    });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.vectorize({
            model: NANO,
            prompt: 'trace this picture',
            image: { filename: 'logo.png', mime: 'image/png', bytes: Buffer.from(TINY_PNG, 'base64') },
        });
        assert.equal(answer.model, SUNBURST);
        assert.deepEqual(host.requests.map((item) => item.url), ['/v1/images/generations', '/v1/images/edits']);
        assert.match(host.requests[1].body, /name="output_format"\r\n\r\nsvg/);
        assert.match(host.requests[1].body, /name="svg\[model\]"\r\n\r\ngpt-6\.2-sol/);
    } finally {
        client.close();
        await host.close();
    }
});

test('a broken network redirects the generation to the model of the redirect', async () => {
    const host = await mockHost((req, body) => {
        const model = modelOf(body);
        if (model === NANO) return { destroy: true };
        return { json: { data: [{ b64_json: TINY_PNG }] } };
    });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.edit({
            model: NANO,
            prompt: 'make it evening',
            files: [{ filename: 'logo.png', mime: 'image/png', bytes: Buffer.from(TINY_PNG, 'base64') }],
        });
        assert.equal(answer.model, SUNBURST);
        assert.deepEqual(host.requests.map((item) => modelOf(item.body)), [NANO, SUNBURST]);
    } finally {
        client.close();
        await host.close();
    }
});

test('a host that answered 500 redirects the generation to the model of the redirect', async () => {
    const host = await mockHost((req, body) => {
        if (JSON.parse(body).model === NANO) {
            return { status: 500, json: { error: { message: 'internal error' } } };
        }
        return { json: { data: [{ b64_json: TINY_PNG }] } };
    });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.generate({ model: NANO, prompt: 'a lighthouse' });
        assert.equal(answer.model, SUNBURST);
        assert.deepEqual(host.requests.map((item) => JSON.parse(item.body).model), [NANO, SUNBURST]);
    } finally {
        client.close();
        await host.close();
    }
});

test('a refused request is not redirected, and the switch turns the redirect off', async () => {
    const host = await mockHost((req, body) => {
        if (JSON.parse(body).model === NANO) {
            return { status: 400, json: { error: { message: 'bad request' } } };
        }
        return { json: { data: [{ b64_json: TINY_PNG }] } };
    });
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        await assert.rejects(async () => await client.images.generate({ model: NANO, prompt: 'a lighthouse' }));
        assert.equal(host.requests.length, 1, 'the broken request stays broken for every model');
    } finally {
        client.close();
        await host.close();
    }

    const broken = await mockHost((req, body) => {
        if (JSON.parse(body).model === NANO) return { destroy: true };
        return { json: { data: [{ b64_json: TINY_PNG }] } };
    });
    const disabled = await createClient({
        config: configFor(broken.baseURL, { redirect: { enabled: false, models: {} } }),
    });
    try {
        await assert.rejects(
            async () => await disabled.images.generate({ model: NANO, prompt: 'a lighthouse' }),
            /Network error/,
        );
        assert.equal(broken.requests.length, 1, 'with the redirect off the model is not changed');
    } finally {
        disabled.close();
        await broken.close();
    }
});

test('a broken document asks the next model of the chain and writes only the good one', async () => {
    const { cwd, input } = await logo();
    const output = path.join(cwd, 'logo.svg');
    const asked = [];
    // The first model is asked for a document and answers with a broken document; the redirect
    // answers with the document. The configuration points the Sunburst to another vector model.
    const config = cloneDefaults();
    config.redirect.models = { [SUNBURST]: 'vendor/other-doc' };
    const client = {
        images: {
            async vectorize(request) {
                asked.push(request.model);
                if (request.model === SUNBURST) {
                    return { images: [{ bytes: Buffer.from('<svg><g></svg>') }], model: SUNBURST };
                }
                return { images: [{ bytes: Buffer.from(GOOD_SVG) }], model: request.model };
            },
        },
    };
    const result = await vectorizeAsset({ client, config, input, output, cwd, model: SUNBURST });
    assert.equal(result.ok, true);
    assert.equal(result.path, 'logo.svg');
    assert.equal(result.model, 'vendor/other-doc');
    assert.deepEqual(asked, [SUNBURST, 'vendor/other-doc']);
    assert.match(await readFile(output, 'utf8'), /^<svg/);
    assert.ok(result.notes.some((note) => /broken/.test(note) && /vendor\/other-doc/.test(note)));
});

test('a network failure of the vectorization asks the next model of the chain', async () => {
    const { cwd, input } = await logo();
    const output = path.join(cwd, 'logo.svg');
    const asked = [];
    const config = cloneDefaults();
    config.redirect.models = { [SUNBURST]: 'vendor/other-doc' };
    const client = {
        images: {
            async vectorize(request) {
                asked.push(request.model);
                if (request.model === SUNBURST) {
                    const error = new Error('Network error: socket hang up');
                    error.code = 'NETWORK_ERROR';
                    throw error;
                }
                return { images: [{ bytes: Buffer.from(GOOD_SVG) }], model: request.model };
            },
        },
    };
    const result = await vectorizeAsset({ client, config, input, output, cwd, model: SUNBURST });
    assert.equal(result.ok, true);
    assert.equal(result.model, 'vendor/other-doc');
    assert.deepEqual(asked, [SUNBURST, 'vendor/other-doc']);
    assert.match(await readFile(output, 'utf8'), /^<svg/);
});

test('a run whose every model fails leaves the previous document in place', async () => {
    const { cwd, input } = await logo();
    const output = path.join(cwd, 'logo.svg');
    await writeFile(output, 'keep the previous document');
    const asked = [];
    const client = {
        images: {
            async vectorize(request) {
                asked.push(request.model);
                const error = new Error('Network error: socket hang up');
                error.code = 'NETWORK_ERROR';
                throw error;
            },
        },
    };
    await assert.rejects(
        () => vectorizeAsset({ client, input, output, cwd, model: NANO }),
        /Network error/,
    );
    assert.deepEqual(asked, [NANO, DEFAULT_VECTOR_MODEL], 'the Nano Banana is asked, then the Sunburst');
    assert.equal(await readFile(output, 'utf8'), 'keep the previous document');
});

test('the vectorizer notes the redirect of a model that cannot draw a document', async () => {
    const { cwd, input } = await logo();
    const output = path.join(cwd, 'logo.svg');
    const asked = [];
    const client = {
        images: {
            async vectorize(request) {
                asked.push(request.model);
                return { images: [{ bytes: Buffer.from(GOOD_SVG) }], model: request.model };
            },
        },
    };
    const SEEDREAM = 'bytedance-seed/seedream-5-5';
    const result = await vectorizeAsset({ client, config: cloneDefaults(), input, output, cwd, model: SEEDREAM });
    assert.equal(result.ok, true);
    assert.deepEqual(asked, [NANO]);
    assert.equal(result.model, NANO);
    assert.ok(result.notes.some((note) => note.includes(SEEDREAM) && note.includes(NANO)));
});
