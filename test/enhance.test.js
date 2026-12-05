/**
 * @file test/enhance.test.js
 * @module test/enhance
 * @purpose The enlargement of a picture with a model: the geometry of the run (the minimal
 *          pixels, the padding, the frame of the model, the crop of the answer) and the run
 *          itself (the request, the answer and the file that comes out).
 * @depends node:test, node:fs/promises, node:os, node:path, image/enhance, image/raster
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    DEFAULT_ENHANCE_SCALE,
    DEFAULT_MIN_SIDE,
    DEFAULT_PAD_MULTIPLE,
    ENHANCE_SCALES,
    bringAnswerToFrame,
    enhancePicture,
    prepareEnhanceInput,
    upscaleGeometry,
    upscaleGeometryFor,
} from '../src/image/enhance.js';
import { decodeRgba, encodeRgba, rasterInfo } from '../src/image/raster.js';
import { TOOL_SPECS, TOOL_NAMES, configKeyFor, toolEnabled, toolSpecs } from '../src/agent/tool-specs.js';
import { IMAGE_TOOLS } from '../src/agent/worker.js';
import { defaults } from '../src/config/defaults.js';
import { COMMANDS, commandNames } from '../src/help.js';

/** A temporary directory that cleans itself up. */
async function tempDir() {
    return await mkdtemp(path.join(os.tmpdir(), 'ai-image-enhance-'));
}

/**
 * A picture of a solid color with a given frame.
 * @param {number} width
 * @param {number} height
 * @param {{ r: number, g: number, b: number, a: number }} [color]
 * @returns {Promise<Buffer>}
 */
async function solidPng(width, height, color = { r: 200, g: 30, b: 40, a: 255 }) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = color.r;
        data[i + 1] = color.g;
        data[i + 2] = color.b;
        data[i + 3] = color.a;
    }
    return await encodeRgba({ width, height, data }, { format: 'png' });
}

test('the geometry of the run follows the four steps of the pipeline', () => {
    // The example of the ladder: 40x100, x4, a floor of 64 and a grid of 16.
    const geometry = upscaleGeometry({ width: 40, height: 100 }, {
        scale: 4,
        minPixels: 64,
        padMultiple: 16,
    });
    // 1. The minimal pixels: the smaller side is below the floor, so the picture is enlarged
    //    locally first — the factor of the smaller side, and both sides grow by it.
    assert.equal(geometry.preScale, 1.6);
    assert.deepEqual(geometry.baseRaw, { width: 64, height: 160 });
    // 2. The padding: 64 and 160 are both multiples of 16, so nothing is added.
    assert.deepEqual(geometry.pad, { width: 0, height: 0 });
    assert.deepEqual(geometry.input, { width: 64, height: 160 });
    // 3. The model is asked for the frame times the factor.
    assert.deepEqual(geometry.rawOutput, { width: 256, height: 640 });
    // 4. The answer is cut back to the scaled base.
    assert.deepEqual(geometry.output, { width: 256, height: 640 });
    // The strict frame: exactly the factor of the source.
    assert.deepEqual(geometry.strict, { width: 160, height: 400 });
});

test('the padding puts the frame on the grid of the model', () => {
    const geometry = upscaleGeometry({ width: 65, height: 160 }, {
        scale: 4,
        minPixels: 64,
        padMultiple: 16,
    });
    // The width is not a multiple of 16: fifteen pixels are added.
    assert.deepEqual(geometry.baseRaw, { width: 65, height: 160 });
    assert.deepEqual(geometry.pad, { width: 15, height: 0 });
    assert.deepEqual(geometry.input, { width: 80, height: 160 });
    assert.deepEqual(geometry.rawOutput, { width: 320, height: 640 });
    // The crop of the answer is the scaled base and not the raw answer of the model.
    assert.deepEqual(geometry.output, { width: 320, height: 640 });
    assert.equal(geometry.input.width % DEFAULT_PAD_MULTIPLE, 0);
    assert.equal(geometry.input.height % DEFAULT_PAD_MULTIPLE, 0);
});

test('a source that clears the floor is not enlarged locally', () => {
    const geometry = upscaleGeometry({ width: 512, height: 512 }, {
        scale: 2,
        minPixels: 64,
        padMultiple: 16,
    });
    assert.equal(geometry.preScale, 1);
    assert.deepEqual(geometry.baseRaw, { width: 512, height: 512 });
    assert.deepEqual(geometry.base, { width: 512, height: 512 });
    assert.deepEqual(geometry.output, { width: 1024, height: 1024 });
    assert.equal(geometry.prerendered, false);
});

test('the floor of the model lifts the source, and the answer is bigger than the source asked for', () => {
    // The seedream refuses a frame below 960x960, so a small source is lifted to that floor
    // before the model sees it.
    const geometry = upscaleGeometryFor({ width: 100, height: 100 }, {
        model: 'bytedance-seed/seedream-5-5',
        scale: 2,
    });
    assert.equal(geometry.areaFloor, 921_600);
    assert.ok(geometry.preScale > 1, 'the source is enlarged locally');
    assert.equal(geometry.base.width % 16, 0);
    assert.ok(geometry.base.width * geometry.base.height >= 921_600);
    // The result is bigger than the strict x2 of the source — the floor of the model lifted it.
    assert.deepEqual(geometry.strict, { width: 200, height: 200 });
    assert.ok(geometry.output.width > 200);
});

test('a factor that does not fit the model is reported with the biggest that fits', () => {
    const geometry = upscaleGeometryFor({ width: 2000, height: 2000 }, {
        model: 'openai/gpt-image-2.6-sunburst',
        scale: 4,
    });
    assert.equal(geometry.fits, false);
    assert.match(geometry.reason, /longest side/);
    assert.equal(geometry.maxScale, 1);
});

test('the picture the model is given is the source on the grid', async () => {
    const geometry = upscaleGeometry({ width: 65, height: 160 }, {
        scale: 4,
        minPixels: 64,
        padMultiple: 16,
    });
    const source = await decodeRgba(await solidPng(65, 160));
    const prepared = await prepareEnhanceInput(source, geometry);
    assert.equal(prepared.width, 80);
    assert.equal(prepared.height, 160);
    // The content is scaled onto the grid, not padded with an empty margin.
    const at = (x, y) => (y * prepared.width + x) * 4;
    assert.equal(prepared.data[at(0, 0) + 3], 255, 'the picture covers the frame');
    assert.equal(prepared.data[at(79, 159) + 3], 255, 'the corner of the grid is picture too');
});

test('the answer is brought to the frame of the result', async () => {
    const geometry = upscaleGeometry({ width: 100, height: 100 }, {
        scale: 2,
        minPixels: 64,
        padMultiple: 16,
    });
    // The model answered in a frame of its own.
    const answer = await decodeRgba(await solidPng(2048, 2048));
    const brought = await bringAnswerToFrame(answer, geometry);
    assert.equal(brought.width, geometry.output.width);
    assert.equal(brought.height, geometry.output.height);
});

test('the run asks the model for the bigger frame and writes the bigger picture', async () => {
    const dir = await tempDir();
    const input = path.join(dir, 'a.png');
    await writeFile(input, await solidPng(100, 100));
    const asked = [];
    const client = {
        images: {
            async edit(params) {
                asked.push(params);
                // The model answers in the frame it was asked for.
                const frame = await decodeRgba(await solidPng(
                    Number(params.size.split('x')[0]),
                    Number(params.size.split('x')[1]),
                ));
                return {
                    model: params.model ?? 'test-model',
                    payloads: [frame ? (await encodeRgba(frame, { format: 'png' })).toString('base64') : ''],
                };
            },
        },
    };
    const output = path.join(dir, 'big.png');
    const result = await enhancePicture({
        client,
        input,
        output,
        scale: 2,
        model: 'sourceful/riverflow-v2.6-pro',
        cwd: dir,
    });
    assert.equal(asked.length, 1);
    // The request names the frame of the picture times the factor.
    assert.equal(asked[0].size, `${result.geometry.rawOutput.width}x${result.geometry.rawOutput.height}`);
    assert.equal(asked[0].purpose, 'upscale');
    // The file that comes out is the bigger picture.
    const info = await rasterInfo(output, { cwd: dir });
    assert.equal(info.width, result.geometry.output.width);
    assert.equal(info.height, result.geometry.output.height);
    assert.ok(await readFile(output));
});

test('the strict frame is exactly the factor of the source', async () => {
    const dir = await tempDir();
    const input = path.join(dir, 'a.png');
    await writeFile(input, await solidPng(100, 100));
    const client = {
        images: {
            async edit(params) {
                const [width, height] = params.size.split('x').map(Number);
                return {
                    model: 'test-model',
                    payloads: [(await solidPng(width, height)).toString('base64')],
                };
            },
        },
    };
    const output = path.join(dir, 'strict.png');
    const result = await enhancePicture({
        client,
        input,
        output,
        scale: 2,
        model: 'sourceful/riverflow-v2.6-pro',
        strict: true,
        cwd: dir,
    });
    // The floor of the riverflow is small, so the strict frame is the plain x2 here.
    assert.equal(result.width, 200);
    assert.equal(result.height, 200);
});

test('a factor that does not fit the model is refused before the request', async () => {
    const dir = await tempDir();
    const input = path.join(dir, 'a.png');
    await writeFile(input, await solidPng(2000, 2000));
    let asked = 0;
    const client = {
        images: {
            async edit() {
                asked += 1;
                return { payloads: [] };
            },
        },
    };
    await assert.rejects(
        async () => await enhancePicture({
            client,
            input,
            output: path.join(dir, 'big.png'),
            scale: 4,
            model: 'openai/gpt-image-2.6-sunburst',
            cwd: dir,
        }),
        /longest side/,
    );
    assert.equal(asked, 0, 'nothing is paid for a frame the model refuses');
});

test('the model that answers without a picture is an honest failure', async () => {
    const dir = await tempDir();
    const input = path.join(dir, 'a.png');
    await writeFile(input, await solidPng(100, 100));
    const client = {
        images: {
            async edit() {
                return { model: 'test-model', payloads: [] };
            },
        },
    };
    await assert.rejects(
        async () => await enhancePicture({
            client,
            input,
            output: path.join(dir, 'big.png'),
            scale: 2,
            model: 'sourceful/riverflow-v2.6-pro',
            cwd: dir,
        }),
        /without a picture/,
    );
});

test('the defaults of the house are the ones of the ladder', () => {
    assert.equal(DEFAULT_ENHANCE_SCALE, 2);
    assert.equal(DEFAULT_MIN_SIDE, 64);
    assert.equal(DEFAULT_PAD_MULTIPLE, 16);
    assert.deepEqual([...ENHANCE_SCALES], [2, 3, 4]);
});

test('the command of the enlargement is in the table of the CLI', () => {
    assert.ok(commandNames().includes('enhance'));
    const command = COMMANDS.find((item) => item.name === 'enhance');
    assert.match(command.summary, /detail/i);
});

test('the catalogue names the tool of the enlargement', () => {
    assert.ok(TOOL_SPECS.enhance_image, 'the tool is in the catalogue');
    assert.ok(TOOL_NAMES.includes('enhance_image'));
    assert.equal(configKeyFor('enhance_image'), 'image_enhance');
    // The switch is known to the config, so the validator does not call it unknown.
    assert.ok('image_enhance' in defaults.tools);
    assert.equal(toolEnabled({}, 'enhance_image'), true);
    assert.equal(toolEnabled({ image_enhance: false }, 'enhance_image'), false);
    const off = toolSpecs({ image_enhance: false }).map((spec) => spec.name);
    assert.ok(!off.includes('enhance_image'));
    // The worker of the images system may call it.
    assert.ok(IMAGE_TOOLS.includes('enhance_image'));
});

test('the tool of the enlargement takes the picture and the factor', () => {
    const spec = TOOL_SPECS.enhance_image;
    assert.deepEqual(spec.required, ['input']);
    assert.equal(spec.parameters.properties.input.type, 'string');
    assert.equal(spec.parameters.properties.scale.type, 'integer');
    assert.equal(spec.parameters.additionalProperties, false);
});
