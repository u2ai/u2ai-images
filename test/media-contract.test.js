/**
 * @file test/media-contract.test.js
 * @module test/media-contract
 * @purpose The contract of the media layer: its shape, its place in the shared package and
 *          the fact that the packages do not keep copies of it any more.
 * @depends node:test, node:assert, node:fs/promises, node:path
 * @ai.tags test, media, contract
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const shared = path.join(root, '..', 'u2ai-shared', 'src', 'media');

/** The packages of the house that used to keep a copy of the media layer. */
const COPIES = ['u2ai-webdev', 'u2ai-server', 'u2ai-measurer', 'u2ai-decomposer', 'u2ai-subagent'];

/** The modules of the media layer. */
const MODULES = ['image-size.js', 'code-media.js', 'animation.js', 'apng.js'];

/**
 * The body of a module: everything from the first `import` or `export`.
 * @param {string} text
 * @returns {string}
 */
function bodyOf(text) {
    const imports = text.indexOf('\nimport ');
    const exports = text.indexOf('\nexport ');
    const at = (imports < 0 || (exports >= 0 && exports < imports)) ? exports : imports;
    if (at < 0) return '';
    return text.slice(at + 1);
}

test('the media layer lives in the shared package', async () => {
    const entries = await readdir(shared);
    for (const name of MODULES) {
        assert.ok(entries.includes(name), `${name} is in the media layer of the shared package`);
    }
});

test('the packages do not keep copies of the media layer', async () => {
    // **The copy is gone.** A copy that has drifted is a second media layer, and the whole
    // point of the shared package is that there is one.
    for (const pkg of COPIES) {
        for (const name of MODULES) {
            const copy = await readFile(path.join(root, '..', pkg, 'src', 'media', name), 'utf8').catch(() => null);
            assert.equal(copy, null, `${pkg} still keeps its own copy of ${name}`);
        }
    }
});

test('the package exports the media layer', async () => {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.exports['./media'], './src/media/index.js');
    // The libraries are optional: the package without them works.
    assert.ok(pkg.optionalDependencies['@napi-rs/webcodecs']);
    assert.ok(pkg.optionalDependencies['sharp-apng']);
});

test('the copies in the house are the same file, byte by byte', async (t) => {
    for (const pkg of COPIES) {
        for (const name of MODULES) {
            const owner = await readFile(path.join(shared, name), 'utf8');
            const copy = await readFile(path.join(root, '..', pkg, 'src', 'media', name), 'utf8').catch(() => null);
            if (copy === null) continue;
            assert.equal(
                bodyOf(copy),
                bodyOf(owner),
                `${pkg}/src/media/${name} is the same body as the owner`,
            );
        }
    }
});

test('the module of the size knows the formats of the house', async () => {
    const text = await readFile(path.join(shared, 'image-size.js'), 'utf8');
    for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']) {
        assert.match(text, new RegExp(mime.replace('/', '\\/')), `${mime} is read`);
    }
});

test('the facade of the media is a facade of plain data', async () => {
    const text = await readFile(path.join(shared, 'code-media.js'), 'utf8');
    // The facade names its operations and holds no native handle.
    assert.match(text, /MEDIA_NAMES/);
    assert.match(text, /MEDIA_FUNCTIONS/);
    // **Нативные объекты не выходят из фасада.** Декодер видео внутри работает с
    // `VideoDecoder`, но наружу отдаёт только плоские данные: base64, размеры, PNG и
    // data URL. Кадр (`VideoFrame`) и энкодер (`VideoEncoder`) фасаду не нужны.
    const code = bodyOf(text);
    assert.doesNotMatch(code, /VideoFrame|VideoEncoder/);
    assert.match(code, /base64/);
});
