/**
 * @file test/limits.test.js
 * @module test/limits
 * @purpose The limits of a host: a gateway that caps one model for the day, a refusal that
 *          hides its status in the body of a 200 answer, and the key of a host that the
 *          operator names on the command line.
 * @depends node:test, openai/rotation, openai/fallback, openai/errors, openai/backend-key,
 *          openai/apimart
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { FAILURE, classifyFailure, createBackendPool } from '../src/openai/rotation.js';
import { isModelLimited, isModelUnknown, isRouteUnsupported } from '../src/openai/fallback.js';
import { bodyStatus } from '@u2ai/shared/openai-errors';
import { keyEnvFor, keyForBackend } from '../src/openai/backend-key.js';
import { apimartBody, apimartModel, apimartRatio, apimartRatiosOf, apimartSize, apimartTiersOf, isApimartHost } from '../src/openai/apimart.js';

test('a gateway that caps one model is its own kind of refusal', () => {
    const failure = classifyFailure({
        status: 200,
        apiCode: '402',
        message: 'Spend cap exceeded (daily limit). Try again later or contact support.',
    });
    assert.equal(failure.kind, FAILURE.MODEL_LIMIT);
});

test('a lack of money is not a limit of one model', () => {
    assert.equal(classifyFailure({ status: 402, message: 'Insufficient balance' }).kind, FAILURE.NO_CREDIT);
    assert.equal(
        classifyFailure({ status: 200, message: 'Insufficient balance to run this request.' }).kind,
        FAILURE.NO_CREDIT,
        'the words of the money win over the words of the limit',
    );
});

test('the pool remembers the models a host has capped and asks another model there', () => {
    const pool = createBackendPool({ backends: [{ baseURL: 'https://a/v1' }] });
    const backend = pool.all()[0];
    pool.note({
        backend,
        model: 'vendor/capped',
        error: { status: 200, message: 'Spend cap exceeded (daily limit).' },
    });
    assert.deepEqual(pool.candidates({ model: 'vendor/capped' }), [], 'the capped model is not asked again');
    assert.equal(pool.candidates({ model: 'vendor/other' }).length, 1, 'another model is still asked');
});

test('a capped model asks for the next model and not for the fallback route', () => {
    const error = {
        status: 200,
        message: 'Spend cap exceeded (daily limit). Try again later or contact support.',
    };
    assert.equal(isModelLimited(error), true);
    assert.equal(isRouteUnsupported(error), false, 'the route works — the answer of the fallback would hide the reason');
    assert.equal(isModelUnknown(error), false);
});

test('the status a gateway hides in the body of a 200 answer is read', () => {
    assert.equal(bodyStatus({ error: { code: 402, message: 'Spend cap exceeded' } }), 402);
    assert.equal(bodyStatus({ error: { status: 429, message: 'too many' } }), 429);
    assert.equal(bodyStatus({ code: 500, message: 'boom' }), 500);
    assert.equal(bodyStatus({ error: { message: 'no code here' } }), null);
    assert.equal(bodyStatus({ data: [{ b64_json: 'x' }] }), null);
});

test('the key of a host is found by the name the address suggests', () => {
    assert.equal(keyEnvFor('https://api.apimart.ai/v1'), 'APIMART_API_KEY');
    assert.equal(keyEnvFor('https://routerai.ru/api/v1'), 'ROUTERAI_API_KEY');
    assert.equal(keyEnvFor('https://api.proxyapi.ru/v1'), 'PROXYAPI_API_KEY');
});

test('the key of a host comes from the flag, then the variable, then the configuration', () => {
    const config = {
        imagesBackends: [{ baseURL: 'https://gateway.example/v1', env: 'GATEWAY_KEY' }],
    };
    const env = { GATEWAY_KEY: 'sk-from-env', OTHER_KEY: 'sk-other' };
    assert.equal(
        keyForBackend({ baseURL: 'https://gateway.example/v1', apiKey: 'sk-explicit', config, env }),
        'sk-explicit',
        'the key of the operator wins',
    );
    assert.equal(
        keyForBackend({ baseURL: 'https://gateway.example/v1', keyEnv: 'OTHER_KEY', config, env }),
        'sk-other',
        'the named variable comes next',
    );
    assert.equal(
        keyForBackend({ baseURL: 'https://gateway.example/v1', config, env }),
        'sk-from-env',
        'the promise of the configuration is the third door',
    );
    assert.equal(
        keyForBackend({ baseURL: 'https://unknown.example/v1', config, env }),
        null,
        'nothing is invented',
    );
});

test('the address of APIMart is recognized', () => {
    assert.equal(isApimartHost('https://api.apimart.ai/v1'), true);
    assert.equal(isApimartHost('https://routerai.ru/api/v1'), false);
    assert.equal(isApimartHost(null), false);
});

test('the model of APIMart is named without the vendor prefix', () => {
    assert.equal(apimartModel('bytedance-seed/seedream-5-5'), 'seedream-5-5');
    assert.equal(apimartModel('seedream-5-5'), 'seedream-5-5');
    assert.equal(apimartModel('google/gemini-nano-banana-3'), 'gemini-nano-banana-3');
    assert.equal(apimartModel('openai/gpt-image-2.6-sunburst'), null);
});

test('Nano Banana 3 has a wider menu at APIMart than the rest of it', () => {
    // The shapes of the family: the banners and the tapes are on the menu.
    assert.ok(apimartRatiosOf('google/gemini-nano-banana-3').includes('1:8'));
    assert.ok(apimartRatiosOf('google/gemini-nano-banana-3').includes('8:1'));
    assert.equal(apimartRatiosOf('bytedance-seed/seedream-5-5').includes('1:8'), false);
    // The tiers of the family: from a thousand pixels to eight thousand.
    assert.deepEqual([...apimartTiersOf('google/gemini-nano-banana-3')], ['1K', '2K', '4K', '8K']);
    assert.deepEqual([...apimartTiersOf('bytedance-seed/seedream-5-5')], ['1K', '1.5K', '2K']);
    // The frame of the request: the shape is asked as a shape, the tier as a tier.
    assert.deepEqual(
        apimartSize({ size: '16:9', resolution: '4K', model: 'google/gemini-nano-banana-3' }),
        { size: '16:9', resolution: '4K' },
    );
    // A pixel frame: the vendor builds the pixels itself, so the frame goes as the shape
    // it stands for, with the tier of the frame — otherwise the answer of a cut-out is
    // smaller than the picture it cuts.
    assert.deepEqual(
        apimartSize({ size: '1920x1080', model: 'google/gemini-nano-banana-3' }),
        { size: '16:9', resolution: '2K' },
    );
    // The rest of APIMart takes the pixel frame as it is.
    assert.deepEqual(
        apimartSize({ size: '1920x1080', model: 'seedream-5-5' }),
        { size: '1920x1080', resolution: null },
    );
    // The references: the family takes fourteen, the rest of APIMart takes ten.
    const body = apimartBody({ model: 'gemini-nano-banana-3', prompt: 'a cat', images: Array.from({ length: 20 }, () => 'data:image/png;base64,AA') });
    assert.equal(body.image_urls.length, 14);
    assert.equal(apimartBody({ model: 'seedream-5-5', prompt: 'a cat', images: Array.from({ length: 20 }, () => 'data:image/png;base64,AA') }).image_urls.length, 10);
});

test('the frame of APIMart is a shape plus a tier, or an exact frame', () => {
    assert.deepEqual(apimartSize({ size: '1024x1024' }), { size: '1024x1024', resolution: null });
    // The frame of the source wins over the shape of the menu: the proportions survive.
    assert.deepEqual(apimartSize({ size: 'auto', frame: { width: 1600, height: 900 } }), {
        size: '1280x720',
        resolution: null,
    });
    // Without a source the shape of the menu answers, with the tier beside it.
    assert.deepEqual(apimartSize({ size: '16:9' }), { size: '16:9', resolution: '1K' });
});

test('the frame of APIMart keeps the shape of the source when it can', () => {
    // The source is 515x511: the answer keeps its proportions, so nothing is stretched later.
    const sized = apimartSize({ frame: { width: 515, height: 511 } });
    assert.equal(sized.resolution, null, 'an exact frame carries no tier');
    const [width, height] = sized.size.split('x').map(Number);
    assert.equal(width % 16, 0);
    assert.equal(height % 16, 0);
    assert.ok(Math.abs(width / height - 515 / 511) < 0.02, 'the proportions of the source survive');
    assert.ok(width * height >= 921_600, 'the frame is over the floor of the provider');
});

test('the shape of APIMart is the closest of its own menu', () => {
    assert.equal(apimartRatio({ width: 1024, height: 1024 }), '1:1');
    assert.equal(apimartRatio({ width: 1600, height: 900 }), '16:9');
});

test('the body of APIMart carries the references and the transparency', () => {
    const body = apimartBody({
        model: 'seedream-5-5',
        prompt: 'draw the corners',
        images: ['data:image/png;base64,AAA'],
        size: '1K',
        background: 'transparent',
    });
    assert.equal(body.model, 'seedream-5-5');
    assert.equal(body.image_urls.length, 1);
    assert.equal(body.background, 'transparent');
    assert.equal(body.output_format, 'png', 'the transparency needs a PNG');
    assert.equal(body.n, 1);
});
