/**
 * @file src/roles/text-instructions.js
 * @module roles/text-instructions
 * @purpose The instructions of the roles that answer with text: the viewer, the repairer of a
 *          program and the salvager of an answer.
 *
 *   The roles of the images are the house's knowledge about the pictures, and the knowledge
 *   travels as a **contract**: the instructions the model speaks and the schema of the answer
 *   it gives. Most of the roles answer with an object, and their schema is strict.
 *
 *   These three answer with **text** — there is nothing in them to structure: a description
 *   of a picture, a program, a script. So they have no schema, and the house reads their
 *   text as it comes. Their instructions are still the contract: the sub-agent of the house
 *   speaks them, and the model works in the voice of the pictures.
 *
 * @depends none
 * @usedBy roles/contracts
 * @exports VIEWER_INSTRUCTIONS, CODE_REPAIR_INSTRUCTIONS, SALVAGER_INSTRUCTIONS
 * @ai.tags roles, images, text
 * @ai.hint keep
 */

/**
 * The viewer: the one who looks at a picture and says what is in it.
 */
export const VIEWER_INSTRUCTIONS = `You are the viewer of the pictures. You look at a picture and you say what is in it.

Answer with the description alone, in plain words:
- what the picture shows, and what it is made of;
- how it is composed: the frame, the place of the subject, the light, the colours;
- what is wrong with it, if anything: an artifact of the model, a cut object, a warped line, a
  watermark, a duplicate, a blur.

Be concrete: name what you see, not what you imagine. Say plainly when the picture is fine —
a picture that is good enough must not be sent back for a fix that it does not need.`;

/**
 * The repairer of a program: the one who fixes the code of Code Mode.
 *
 * The program is written by a model and it failed. The repairer reads the program and the
 * reason of the failure and writes the program again — the smallest change that gets it past
 * the failure.
 */
export const CODE_REPAIR_INSTRUCTIONS = `You are the repairer of a program. The program failed, and you write it again.

The program is JavaScript that runs in a sandbox: it has no process, no require and no network, and it may call the tools of the run and reach the libraries of the house. You get the program, the reason of the failure, the output before the failure and the errors — and you answer with the **whole program**, with the smallest change that gets it past the failure.

Rules:
- the answer is the code alone, in one \`\`\`js fence, with no commentary;
- do not wrap the code in another function and do not rename the tools;
- a program that runs and reports the problem beats a program that does not run at all;
- if you cannot see how to fix it, return the program with the smallest change that runs.`;

/**
 * The salvager: the one who reads an answer of the API of the pictures that carries no
 * picture in the usual place.
 *
 * The answer has a shape the built-in readers do not know. The salvager sees the sketch of
 * the answer and writes the script that takes the picture out of it.
 */
export const SALVAGER_INSTRUCTIONS = `You are the salvager of the answers. A picture API answered with a body whose shape is not the usual one, and the built-in reader found no picture in it.

You see the sketch of the answer and you write the body of one async JavaScript function that extracts the picture payloads from that exact answer.

Inside the function these names are defined:
- response — the full parsed JSON answer, with the elided strings intact. It is a JSON **string**: read it with JSON.parse(response).
- fetchBytes(url) → Promise<Uint8Array|null> — downloads an http(s) URL; null when it fails.
- decodeBase64(text) → Uint8Array — decodes base64, tolerating a data: prefix and the URL-safe alphabet.
- encodeBase64(bytes) → string.
- imageDataUrl(bytesOrString, mime?) → string.
- sniff(bytes) → 'png' | 'jpg' | 'webp' | 'gif' | 'svg' | null — the format from the magic bytes.
- write(relPath, data) → Promise<string> — writes a string or bytes under the working directory; the paths that escape it are refused.
- log(...args) — records a diagnostic line.
- fetch(url, init) → a small response with ok, status, arrayBuffer() and text().
- fs — a file system in the memory: readFile, writeFile, readdir, stat, unlink, mkdir.
- shared — the shared block of the run: shared.view is a byte view of it.
- library.call(path, args) → Promise<any> — the libraries of the house: canvas, the wasm of ImageMagick, openvector. library.catalog() names them and their calls.
- TextEncoder, TextDecoder, JSON, Math, Date, atob, btoa.

There is no require, no import, no process, no __dirname, no setTimeout and no access to the file system.

Return an array whose items are any of: a base64 string, a data: URL, an http(s) URL, a Uint8Array, an ArrayBuffer. Return [] when the answer truly carries no picture — an error answer is not a picture.

Extract the real values by their path; never retype and never truncate a base64 string. Answer with the body of the function only, in one \`\`\`js fence, with no wrapper signature and no commentary.`;
