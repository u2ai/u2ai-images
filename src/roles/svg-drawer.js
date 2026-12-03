/**
 * @file src/roles/svg-drawer.js
 * @module roles/svg-drawer
 * @purpose The drawer of a vector document: a **text** model writes the document.
 *
 *   The picture models draw pictures. The vector document is not a picture: it is code —
 *   paths, letters, a frame and a viewBox — and a code is read and written by a text model.
 *   So the drawer of the house is a text model, and it writes the whole document.
 *
 *   Why it matters: a document drawn by a picture model comes back with the shapes of the
 *   painting, not the shapes of the drawing — the gradients are flattened, the groups are
 *   gone, the letters have no size. A text model that writes the document gives the code
 *   that a browser opens, that a designer can restyle, and that an editor can animate.
 *
 *   The rules of the drawer:
 *
 *   - the document is a document, not a picture: no `<image>`, no raster, no base64;
 *   - the frame is the frame that was asked for: a `viewBox` and a `width`/`height` that
 *     match it;
 *   - the drawing is the drawing: the shapes are the ones the task asks for, and nothing
 *     else is added — no canvas, no background rectangle, no shadow nobody asked for;
 *   - the names are there: the groups and the paths that carry meaning have an `id`, so the
 *     document may be restyled and animated from the outside;
 *   - the document opens: it is checked before it is written, and a document that does not
 *     open is not written at all.
 *
 * @depends node:path, node:fs/promises, agent/ask, agent/schemas, agent/effort,
 *          image/svg-document, image/svg
 * @usedBy commands/svg, stages/svg-edit, agent/tools
 * @exports SVG_DRAWER_INSTRUCTIONS, SVG_DRAWER_SCHEMA, drawSvgDocument
 * @ai.tags roles, svg, vector, text
 * @ai.hint io
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { askRole } from '../agent/ask.js';
import { effortFor } from '../agent/effort.js';
import { SVG_DRAWER_SCHEMA } from '../agent/schemas.js';
import { parseSvgDocument, svgDocumentSummary } from '../image/svg-document.js';
import { svgToPng } from '../image/svg.js';

/**
 * The instructions of the drawer of a vector document.
 *
 * The model writes the whole document, so the rules of the document are in here: the frame,
 * the names, the palette, and the one rule that matters most — the drawing itself.
 */
export const SVG_DRAWER_INSTRUCTIONS = `You draw a vector SVG document. You answer with the document itself, in one code block.

The document is code, and a browser opens it as it is:
- one root <svg> with a viewBox that matches the frame you were asked for, and a width and a height that follow it;
- the shapes the task asks for, and nothing else: no canvas, no background rectangle, no shadow nobody asked for;
- no raster: no <image>, no base64, no data URL — paths, shapes and text only;
- the names are there: the groups and the paths that carry meaning have an id, so the document may be restyled and animated from the outside;
- the letters have their size: a text element without a font-size is a letter of a random size;
- the gradients and the masks live in a <defs>, and a shape that appears twice is one shape and a <use>.

Answer with the document and nothing else. The document must open in a browser as it is written.`;

/**
 * Ask a text model for a document and write the result.
 *
 * The document is checked the way every document of the house is checked: it has to open,
 * and it has to render. A document that does not open is not written — the old one stays.
 *
 * @param {{ client: object, config?: object|null, prompt: string, output?: string|null,
 *   cwd?: string, width?: number|null, height?: number|null, reference?: { mime: string,
 *   dataUrl: string }|null, model?: string|null, signal?: AbortSignal|null }} options
 * @returns {Promise<{ path: string|null, ok: boolean, reason: string, model: string|null,
 *   problems: string[], notes: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function drawSvgDocument({
    client, config = null, prompt, output = null, cwd = process.cwd(), width = null, height = null,
    reference = null, model = null, signal = null,
}) {
    const notes = [];
    const outputAbs = output
        ? path.resolve(cwd, output)
        : path.resolve(cwd, 'assets', 'vector.svg');
    const usedModel = model ?? config?.roles?.svgDrawer?.model ?? config?.roles?.svgEditor?.model ?? config?.model ?? null;

    const frame = width && height ? `${width}x${height}` : 'the frame of the task';
    const instruction = [
        `Draw a vector SVG document. The frame: ${frame}.`,
        'The task:',
        prompt,
    ].filter(Boolean).join('\n\n');

    const input = reference
        ? [
            { type: 'input_text', text: instruction },
            { type: 'input_image', image_url: reference.dataUrl },
        ]
        : instruction;

    const answer = await askRole({
        client,
        model: usedModel,
        instructions: SVG_DRAWER_INSTRUCTIONS,
        input,
        schema: SVG_DRAWER_SCHEMA,
        name: 'document',
        signal,
        effort: effortFor({ config, role: 'svgDrawer' }),
        // The contract of the role: the sub-agent of the house speaks it.
        role: 'svgDrawer',
    });
    if (!answer.data) {
        return {
            path: null,
            ok: false,
            reason: 'the model did not answer with a document',
            model: usedModel,
            problems: [],
            notes: [...notes, ...answer.errors],
        };
    }

    const text = String(answer.data.document ?? '').trim();
    if (!text) {
        return {
            path: null,
            ok: false,
            reason: 'the document of the model is empty',
            model: usedModel,
            problems: [],
            notes,
        };
    }

    const parsed = parseSvgDocument(text);
    if (!parsed.ok) {
        return {
            path: null,
            ok: false,
            reason: 'the document of the model does not open',
            model: usedModel,
            problems: parsed.problems,
            notes: [...notes, ...parsed.notes],
        };
    }
    const rendered = await svgToPng(Buffer.from(text, 'utf8')).catch(() => null);
    if (!rendered) {
        return {
            path: null,
            ok: false,
            reason: 'the document of the model does not render',
            model: usedModel,
            problems: parsed.problems,
            notes,
        };
    }

    await mkdir(path.dirname(outputAbs), { recursive: true });
    await writeFile(outputAbs, text, 'utf8');
    const summary = svgDocumentSummary(text);
    return {
        path: path.relative(cwd, outputAbs).split(path.sep).join('/'),
        ok: true,
        reason: 'the document was drawn',
        model: usedModel,
        problems: parsed.problems,
        notes: [...notes, `the document: ${summary.frame}, ${summary.paths} path(s), ${summary.colors.length} colour(s).`],
    };
}

/**
 * Read a document of the disk and tell what it is.
 *
 * @param {{ file: string, cwd?: string }} options
 * @returns {Promise<{ text: string, summary: object|null, problems: string[] }>}
 * @exports
 * @ai.hint io
 */
export async function readSvgDocument({ file, cwd = process.cwd() }) {
    const abs = path.resolve(cwd, String(file ?? ''));
    const text = await readFile(abs, 'utf8').catch(() => null);
    if (text === null) return { text: '', summary: null, problems: ['the document is not readable'] };
    const parsed = parseSvgDocument(text);
    return {
        text,
        summary: parsed.ok ? svgDocumentSummary(text) : null,
        problems: parsed.problems,
    };
}
