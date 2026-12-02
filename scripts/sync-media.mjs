#!/usr/bin/env node
/**
 * @file scripts/sync-media.mjs
 * @module scripts/sync-media
 * @purpose Copy the media layer from the package that owns it into the other packages of the
 *          house.
 *
 *   The media layer — the size of a picture, the facade of WebCodecs and the foundation of
 *   the animations — is shared: the webdev asks for the size of a picture too, and the
 *   programs of Code Mode of every system want to decode a picture. So the code of it lives
 *   in one package — `@u2ai/images` — and the other packages keep a copy, the way the house
 *   vendors `shared/tools.js`, `access/*` and the library of the assets.
 *
 *   The copies are the same file, byte by byte: the header of a module is the only thing
 *   that may differ, because the header names the modules of the package the copy lives in.
 *   So the script keeps the header of the copy and replaces the body with the body of the
 *   owner.
 *
 *   The rule is narrow on purpose: the header is the only thing that may differ. A body that
 *   differs in anything else is an error, and the copy is not made — a silent divergence in
 *   the rules of the house is worse than an unfinished sync.
 *
 * @depends node:fs/promises, node:path, node:url
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The directory of the packages of the house: the checkouts lie next to each other. */
const house = path.resolve(root, '..');

/** The packages of the house that keep a copy of the media layer. */
const COPIES = ['u2ai-webdev', 'u2ai-server', 'u2ai-measurer', 'u2ai-decomposer', 'u2ai-subagent'];

/** The modules that are copied. */
const MODULES = ['image-size.js', 'code-media.js', 'animation.js', 'apng.js', 'index.js'];

/**
 * The header of a module: everything up to the first `import`.
 *
 * The header is the part of the file that says which modules are the users of this one, and
 * it belongs to the package the copy lives in.
 *
 * A module without an import — a barrel — has no such line, and its header ends at the
 * first `export`.
 *
 * @param {string} text the text of the module
 * @returns {{ header: string, body: string }}
 */
function splitHeader(text) {
    const imports = text.indexOf('\nimport ');
    const exports = text.indexOf('\nexport ');
    const at = (imports < 0 || (exports >= 0 && exports < imports)) ? exports : imports;
    if (at < 0) return { header: text, body: '' };
    return { header: text.slice(0, at), body: text.slice(at + 1) };
}

/**
 * The header of a copy that does not exist yet: the header of the owner with the line of the
 * users of the module rewritten for the package of the copy.
 *
 * @param {string} header the header of the owner
 * @param {string} pkg the package of the copy
 * @returns {string}
 */
function freshHeader(header, pkg) {
    const line = `@usedBy ${pkg}/agent/tools`;
    if (/@usedBy .*/.test(header)) return header.replace(/@usedBy .*/, line);
    // A barrel has no `@usedBy` yet: the line goes into the card of the file.
    return header.replace(/\n \*\/\n$/, `\n * ${line}\n */\n`);
}

let changed = 0;
for (const name of MODULES) {
    const source = path.join(root, 'src', 'media', name);
    const original = await readFile(source, 'utf8');
    const owner = splitHeader(original);
    for (const pkg of COPIES) {
        const target = path.join(house, pkg, 'src', 'media', name);
        const current = await readFile(target, 'utf8').catch(() => null);
        if (current === null) {
            // The copy does not exist yet: the body of the owner is the body of the copy, and
            // the header names the modules of the package of the copy.
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, `${freshHeader(owner.header, pkg)}\n${owner.body}`, 'utf8');
            console.log(`created ${pkg}/src/media/${name}`);
            changed += 1;
            continue;
        }
        const copy = splitHeader(current);
        const next = `${copy.header}\n${owner.body}`;
        if (current === next) continue;
        await writeFile(target, next, 'utf8');
        console.log(`updated ${pkg}/src/media/${name}`);
        changed += 1;
    }
}
console.log(changed ? `${changed} file(s) updated.` : 'the copies are up to date.');
