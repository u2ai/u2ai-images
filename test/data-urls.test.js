/**
 * @file test/data-urls.test.js
 * @module test/data-urls
 * @purpose The data URLs of the images: they are cut out of the text and put into the request
 *          as what they are — a picture, a document, a file.
 *
 *   The house of the images had no such layer: a data URL in the text went into the
 *   request as a wall of base64. Now the rule of the house is one, and the images speak
 *   it too.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildResponsesBody } from '@u2ai/shared/openai-responses';

/** A small PNG as a data URL. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A vector document as a data URL: SVG — это XML, а не картинка. */
const SVG = `data:image/svg+xml;base64,${Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="blue"/></svg>',
    'utf8',
).toString('base64')}`;

test('the data URL of a picture goes into the request as a picture', () => {
    const body = buildResponsesBody({ model: 'test', input: `The picture: ${PNG}` });
    const content = body.input[0].content;
    const text = content.filter((part) => part.type === 'input_text').map((part) => part.text).join('');
    assert.ok(!text.includes('base64'));
    const image = content.find((part) => part.type === 'input_image');
    assert.ok(image, 'the picture must be attached');
    assert.match(image.image_url, /^data:image\/png;base64,/);
});

test('the SVG goes into the request as a document', () => {
    const body = buildResponsesBody({ model: 'test', input: `The picture: ${SVG}` });
    const content = body.input[0].content;
    const text = content.filter((part) => part.type === 'input_text').map((part) => part.text).join('\n');
    assert.match(text, /<svg/);
    assert.ok(!text.includes('base64'));
});

test('the font in base64 is replaced by a short note', () => {
    const font = `data:font/woff2;base64,${Buffer.from('FAKEFONT'.repeat(100), 'utf8').toString('base64')}`;
    const body = buildResponsesBody({ model: 'test', input: `The rule: ${font}` });
    const content = body.input[0].content;
    const text = content.filter((part) => part.type === 'input_text').map((part) => part.text).join('\n');
    assert.match(text, /inline font\/woff2 omitted/);
    assert.ok(!text.includes('base64,'));
});

test('the same picture comes back once', () => {
    const body = buildResponsesBody({
        model: 'test',
        input: [
            { role: 'user', content: [{ type: 'input_text', text: `one: ${PNG}` }] },
            { type: 'function_call_output', call_id: 'c1', output: `two: ${PNG}` },
        ],
    });
    const images = body.input.flatMap((item) => (Array.isArray(item.content)
        ? item.content.filter((part) => part.type === 'input_image')
        : []));
    assert.equal(images.length, 1);
});
