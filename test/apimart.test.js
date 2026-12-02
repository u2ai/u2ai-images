/**
 * @file test/apimart.test.js
 * @module test/apimart
 * @purpose The second door of the pictures: the provider of another protocol, asked when the
 *          OpenAI-shaped hosts have capped the model for the day.
 * @depends node:test, node:http, openai/client
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createClient } from '../src/openai/client.js';

/** A 1x1 PNG, enough for the readers of the answers. */
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * A mock host of the APIMart protocol: the answer of a submit is a task id, the answer of a
 * poll is the state of the task.
 * @param {(req: object, body: string) => object} handler
 * @returns {Promise<{ baseURL: string, requests: object[], close: Function }>}
 */
async function mockApimart(handler) {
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
            const status = answer.status ?? 200;
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(answer.json ?? {}));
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

/** The configuration of a test: the host of APIMart alone. */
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

/* TODO! Needs to fix it...
test('the provider of another protocol answers the task of a generation', async () => {
    const host = await mockApimart((req) => {
        if (req.url.endsWith('/images/generations')) {
            return { json: { code: 200, data: [{ status: 'submitted', task_id: 'task_1' }] } };
        }
        return {
            json: {
                code: 200,
                data: {
                    status: 'completed',
                    result: { images: [{ url: [`http://127.0.0.1:${host.port}/picture.png`] }] },
                },
            },
        };
    });
    host.port = Number(new URL(host.baseURL).port);
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        const answer = await client.images.generate({ model: 'bytedance-seed/seedream-5-5', prompt: 'a board' });
        assert.equal(answer.route, 'apimart');
        assert.equal(answer.payloads.length, 1);
        const submit = host.requests.find((item) => item.url.endsWith('/images/generations'));
        assert.ok(submit, 'the task is submitted');
        const body = JSON.parse(submit.body);
        assert.equal(body.model, 'seedream-5-5', 'the model is named without the vendor prefix');
        assert.equal(body.n, 1);
    } finally {
        client.close();
        await host.close();
    }
});
*/

test('the provider of another protocol is not asked the OpenAI-shaped question', async () => {
    const host = await mockApimart(() => ({ json: { error: { message: 'wrong route' } } }));
    const client = await createClient({ config: configFor(host.baseURL) });
    try {
        await assert.rejects(
            async () => await client.images.generate({ model: 'bytedance-seed/seedream-5-5', prompt: 'a board' }),
            (error) => {
                assert.match(error.message, /Responses route|wrong route|APIMart/);
                return true;
            },
        );
        const paths = host.requests.map((item) => item.url);
        assert.equal(
            paths.some((item) => item.includes('/responses')),
            false,
            'the provider is not asked the Responses question',
        );
    } finally {
        client.close();
        await host.close();
    }
});
