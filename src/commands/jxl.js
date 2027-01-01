/**
 * @file src/commands/jxl.js
 * @module commands/jxl
 * @purpose `ai-image jxl`: encode, decode, inspect, pack and extract the layers of JPEG XL
 *          (ISO/IEC 18181) pictures.
 *
 *   The decode side can print a PNG data URL or base64 straight to the output, so a model
 *   can see the picture without a temporary file on the disk. `layers` extracts the layers of
 *   a packed layered file; `pack` builds one from a base and overlay pictures.
 *
 * @depends node:path, node:fs/promises, image/raster, shared/media-jxl, commands/common
 * @exports run
 * @ai.tags cli, jxl, jpeg-xl, encode, decode, layers
 * @ai.hint keep
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodeRgba, encodeRgba } from '../image/raster.js';
import {
    isJxlBytes,
    jxlDecodePng,
    jxlEncode,
    jxlExtractLayers,
    jxlInfo,
    jxlPackLayers,
} from '@u2ai/shared/media-jxl';
import {
    engineOf,
    numberOption,
    reportResult,
    usageError,
} from './common.js';

/**
 * A readable file-name part: Latin letters, digits and dashes.
 * @param {unknown} name
 * @param {string} fallback
 * @returns {string}
 * @ai.hint pure
 */
function slug(name, fallback) {
    const clean = String(name ?? '')
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
        .slice(0, 40);
    return clean || fallback;
}

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const engine = engineOf({ options, config });
    const action = String(options.positionals[0] ?? '').trim().toLowerCase();
    const file = options.positionals[1] ?? null;
    if (!['encode', 'decode', 'info', 'layers', 'extract', 'pack'].includes(action)) {
        throw usageError('Use `ai-image jxl encode|decode|info|layers|pack <file>`.');
    }
    if (action === 'pack') {
        const files = options.positionals.slice(1).filter(Boolean);
        if (files.length < 2) {
            throw usageError('Pack a base and at least one layer: `ai-image jxl pack base.png layer.png [--out layered.jxl]`.');
        }
        const frames = [];
        for (const item of files) {
            const abs = path.resolve(cwd, item);
            const bytes = await readFile(abs).catch(() => null);
            if (!bytes) throw usageError(`The picture ${item} is not readable.`);
            frames.push({ file: item, abs, frame: await decodeRgba(bytes, engine) });
        }
        const base = frames[0];
        const width = base.frame.width;
        const height = base.frame.height;
        const layers = frames.slice(1).map((entry, index) => ({
            width: entry.frame.width,
            height: entry.frame.height,
            data: entry.frame.data,
            x: 0,
            y: 0,
            name: slug(path.parse(entry.file).name, `layer-${index + 1}`),
        }));
        const metadata = {
            version: 1,
            kind: 'u2ai-layers-jxl',
            width,
            height,
            base: path.basename(base.abs),
            layers: layers.map((layer, index) => ({
                name: layer.name,
                path: `${String(index + 1).padStart(2, '0')}-${layer.name}.png`,
                box: { x: 0, y: 0, width: layer.width, height: layer.height },
                z: index + 1,
            })),
        };
        const packed = await jxlPackLayers({
            width,
            height,
            base: base.frame,
            layers,
            metadata,
            embedLayers: true,
        });
        const output = options.out
            ? path.resolve(cwd, options.out)
            : path.join(path.dirname(base.abs), `${path.parse(base.abs).name}-layers.jxl`);
        await mkdir(path.dirname(output), { recursive: true });
        await writeFile(output, packed);
        const rel = path.relative(cwd, output).split(path.sep).join('/');
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'pack',
            files: files,
            width,
            height,
            layers: layers.length,
            bytes: packed.length,
            output: rel,
            text: `packed ${layers.length + 1} layer(s) into ${width}x${height} JPEG XL → ${rel}`,
        });
    }

    if (!file) {
        throw usageError('Use `ai-image jxl encode|decode|info|layers <file>`.');
    }
    const abs = path.resolve(cwd, file);
    const bytes = await readFile(abs).catch(() => null);
    if (!bytes) throw usageError(`The picture ${file} is not readable.`);

    if (action === 'info') {
        if (!isJxlBytes(bytes)) throw usageError(`The file ${file} is not a JPEG XL picture.`);
        const info = await jxlInfo(bytes);
        const text = [
            `${path.relative(cwd, abs).split(path.sep).join('/')}`,
            `${info.width}x${info.height} jxl`,
            `${bytes.length} bytes`,
            `alpha: ${info.hasAlpha ? 'yes' : 'no'}`,
            info.frames > 0 ? `animation: ${info.frames} frames, ${info.duration} ms` : '',
        ].filter(Boolean).join(' · ');
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'info',
            file,
            width: info.width,
            height: info.height,
            bytes: bytes.length,
            alpha: info.hasAlpha,
            frames: info.frames,
            delays: info.delays,
            loop: info.loop,
            duration: info.duration,
            text,
        });
    }

    if (action === 'layers' || action === 'extract') {
        if (!isJxlBytes(bytes)) throw usageError(`The file ${file} is not a JPEG XL picture.`);
        const extracted = await jxlExtractLayers(bytes);
        const format = String(options.format ?? 'png').trim().toLowerCase() === 'jxl' ? 'jxl' : 'png';
        const outputDir = options.out
            ? path.resolve(cwd, options.out)
            : path.join(path.dirname(abs), `${path.parse(abs).name}-layers`);
        await mkdir(outputDir, { recursive: true });
        const written = [];
        const writeFrame = async (frame, name) => {
            const target = path.join(outputDir, name);
            const encoded = await encodeRgba(frame, { format }, engine);
            await writeFile(target, encoded);
            const rel = path.relative(cwd, target).split(path.sep).join('/');
            written.push(rel);
            return rel;
        };
        const layers = [];
        if (extracted.source === 'embedded') {
            if (extracted.base) {
                const target = `00-base.${format}`;
                const rel = await writeFrame(extracted.base, target);
                layers.push({
                    name: extracted.base.name,
                    role: 'base',
                    path: rel,
                    x: extracted.base.x,
                    y: extracted.base.y,
                    width: extracted.base.width,
                    height: extracted.base.height,
                    blend: extracted.base.blend,
                });
            }
            for (const [index, layer] of extracted.layers.entries()) {
                const target = `${String(index + 1).padStart(2, '0')}-${slug(layer.name, `layer-${index + 1}`)}.${format}`;
                const rel = await writeFrame(layer, target);
                layers.push({
                    name: layer.name,
                    role: layer.role,
                    path: rel,
                    x: layer.x,
                    y: layer.y,
                    width: layer.width,
                    height: layer.height,
                    blend: layer.blend,
                });
            }
            return reportResult({ options, renderer }, {
                command: 'jxl',
                action: 'layers',
                file,
                width: extracted.width,
                height: extracted.height,
                source: 'embedded',
                layers,
                files: written,
                text: `extracted ${extracted.layers.length} layer(s) and the base → ${path.relative(cwd, outputDir).split(path.sep).join('/')}`,
            });
        }
        // The file has no embedded layer data: use the manifest files next to it when they are
        // there (a decomposer delivery), otherwise write the composite frame.
        const metadata = extracted.metadata ?? {};
        let manifestUsed = false;
        if (metadata.kind === 'u2ai-layers-jxl' && extracted.composite) {
            const baseRel = typeof metadata.base === 'string' ? metadata.base : null;
            const layerEntries = Array.isArray(metadata.layers) ? metadata.layers : [];
            const basePath = baseRel ? path.resolve(path.dirname(abs), baseRel) : null;
            const baseBytes = basePath ? await readFile(basePath).catch(() => null) : null;
            const layerBytes = [];
            for (const entry of layerEntries) {
                if (typeof entry?.path !== 'string') continue;
                const layerPath = path.resolve(path.dirname(abs), entry.path);
                const bytesOfLayer = await readFile(layerPath).catch(() => null);
                if (!bytesOfLayer) continue;
                layerBytes.push({ entry, bytes: bytesOfLayer });
            }
            if (baseBytes && layerBytes.length === layerEntries.length) {
                manifestUsed = true;
                const baseFrame = await decodeRgba(baseBytes, engine);
                const baseTarget = `00-base.${format}`;
                const baseOut = await writeFrame(baseFrame, baseTarget);
                layers.push({
                    name: 'base',
                    role: 'base',
                    path: baseOut,
                    x: 0,
                    y: 0,
                    width: baseFrame.width,
                    height: baseFrame.height,
                    blend: 'replace',
                });
                for (const [index, item] of layerBytes.entries()) {
                    const frame = await decodeRgba(item.bytes, engine);
                    const target = `${String(index + 1).padStart(2, '0')}-${slug(item.entry.name, `layer-${index + 1}`)}.${format}`;
                    const rel = await writeFrame(frame, target);
                    const box = item.entry.box ?? null;
                    layers.push({
                        name: String(item.entry.name ?? `layer-${index + 1}`),
                        role: 'layer',
                        path: rel,
                        x: Number.isFinite(Number(box?.x)) ? Number(box.x) : 0,
                        y: Number.isFinite(Number(box?.y)) ? Number(box.y) : 0,
                        width: frame.width,
                        height: frame.height,
                        blend: String(item.entry.blend ?? 'blend'),
                    });
                }
            }
        }
        if (!manifestUsed) {
            const target = `composite.${format}`;
            const rel = await writeFrame(extracted.composite, target);
            layers.push({
                name: 'composite',
                role: 'composite',
                path: rel,
                x: 0,
                y: 0,
                width: extracted.width,
                height: extracted.height,
                blend: 'replace',
            });
            renderer.line?.('warn', 'The JPEG XL has no embedded layer data: the composite frame is written instead.');
            return reportResult({ options, renderer }, {
                command: 'jxl',
                action: 'layers',
                file,
                width: extracted.width,
                height: extracted.height,
                source: 'composite',
                layers,
                files: written,
                text: `no embedded layer data; wrote the composite frame → ${path.relative(cwd, outputDir).split(path.sep).join('/')}`,
            });
        }
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'layers',
            file,
            width: extracted.width,
            height: extracted.height,
            source: 'manifest',
            layers,
            files: written,
            text: `extracted ${layers.length - 1} layer(s) and the base from the manifest → ${path.relative(cwd, outputDir).split(path.sep).join('/')}`,
        });
    }

    if (action === 'decode') {
        if (!isJxlBytes(bytes)) throw usageError(`The file ${file} is not a JPEG XL picture.`);
        const mode = String(options.as ?? '').trim().toLowerCase();
        if (mode === 'url' || mode === 'base64' || mode === 'bytes') {
            const decoded = await jxlDecodePng(bytes);
            if (mode === 'url') renderer.line('info', decoded.dataUrl);
            else if (mode === 'base64') renderer.line('info', decoded.base64);
            else renderer.line('info', `image/png ${decoded.png.length} bytes (from image/jxl ${bytes.length} bytes)`);
            return 0;
        }
        const output = options.out
            ? path.resolve(cwd, options.out)
            : path.join(path.dirname(abs), `${path.parse(abs).name}.png`);
        const decoded = await jxlDecodePng(bytes);
        await mkdir(path.dirname(output), { recursive: true });
        await writeFile(output, decoded.png);
        const rel = path.relative(cwd, output).split(path.sep).join('/');
        return reportResult({ options, renderer }, {
            command: 'jxl',
            action: 'decode',
            file,
            width: decoded.width,
            height: decoded.height,
            files: [rel],
            text: `the JPEG XL is decoded: ${decoded.width}x${decoded.height} → ${rel}`,
        });
    }

    // encode
    const frame = await decodeRgba(bytes, engine);
    const compression = numberOption(options.compression, '--compression', { min: 1, max: 100 }) ?? 92;
    const lossless = options.lossless === true || compression >= 100;
    const encoded = await jxlEncode(frame, { lossless, quality: compression });
    const output = options.out
        ? path.resolve(cwd, options.out)
        : path.join(path.dirname(abs), `${path.parse(abs).name}.jxl`);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, encoded);
    const rel = path.relative(cwd, output).split(path.sep).join('/');
    return reportResult({ options, renderer }, {
        command: 'jxl',
        action: 'encode',
        file,
        width: frame.width,
        height: frame.height,
        lossless,
        bytes: encoded.length,
        files: [rel],
        text: `the picture is encoded as JPEG XL (${lossless ? 'lossless' : `quality ${compression}`}): ${frame.width}x${frame.height} → ${rel}`,
    });
}
