/**
 * @file test/media-tool-image-size.test.js
 * @module test/media-tool-image-size
 * @purpose Tests of the tool `image_size`: the catalogue, the switch and the answer.
 * @depends node:test, node:assert, agent/tool-specs, agent/worker, config/defaults
 * @ai.tags test, media, tools
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { TOOL_SPECS, TOOL_NAMES, toolSpecs, toolEnabled, configKeyFor } from '../src/agent/tool-specs.js';
import { IMAGE_TOOLS } from '../src/agent/worker.js';
import { defaults } from '../src/config/defaults.js';

test('the catalogue names the tool image_size', () => {
    assert.ok(TOOL_SPECS.image_size, 'the tool is in the catalogue');
    assert.ok(TOOL_NAMES.includes('image_size'));
    assert.equal(configKeyFor('image_size'), 'image_size');
});

test('the tool takes the paths of the pictures', () => {
    const spec = TOOL_SPECS.image_size;
    assert.deepEqual(spec.required, ['paths']);
    assert.equal(spec.parameters.type, 'object');
    assert.equal(spec.parameters.properties.paths.type, 'array');
    assert.equal(spec.parameters.properties.paths.items.type, 'string');
    assert.equal(spec.parameters.additionalProperties, false);
});

test('the description says where the size comes from', () => {
    const description = TOOL_SPECS.image_size.description;
    assert.match(description, /header/i);
    assert.match(description, /viewBox/);
    assert.match(description, /frames/i);
});

test('the switch of the tool turns it off', () => {
    assert.equal(toolEnabled({}, 'image_size'), true);
    assert.equal(toolEnabled({ image_size: false }, 'image_size'), false);
    assert.equal(toolEnabled({ image_size: true }, 'image_size'), true);
    // The switch is known to the config, so the validator does not call it unknown.
    assert.ok('image_size' in defaults.tools);
});

test('the tool is off in the catalogue when the switch is off', () => {
    const on = toolSpecs({}).map((spec) => spec.name);
    const off = toolSpecs({ image_size: false }).map((spec) => spec.name);
    assert.ok(on.includes('image_size'));
    assert.ok(!off.includes('image_size'));
});

test('the worker of the images system may call the tool', () => {
    assert.ok(IMAGE_TOOLS.includes('image_size'));
});
