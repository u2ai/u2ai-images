/**
 * @file src/roles/contracts.js
 * @module roles/contracts
 * @purpose The roles of the images as contracts: the instructions and the schema of the answer.
 *
 *   The images system has no text models of its own: the text work is the work of the
 *   sub-agent. But the images system **has** the roles — the planner, the corrector, the
 *   editor of a vector document, the drawer, the decorator, the editor of a prompt, the
 *   namer of the tags — and the roles are the house's knowledge about the pictures.
 *
 *   A **contract** is that knowledge in the shape the sub-agent understands: the
 *   instructions the model speaks and the schema of the answer it gives. The role of the
 *   spec is then the *executor*, and the contract lives in the namespace of the images.
 *
 *   So the roles leave the package: another system of the house may hand them to the same
 *   sub-agent, and the model will speak the voice of the images — the rules of the picture
 *   processor, the rules of the vector document, the rules of the decoration.
 *
 * @depends roles/planner, roles/corrector, roles/svg-editor, roles/svg-drawer,
 *          roles/decorator, roles/prompt-editor, agent/schemas, assets/autotags
 * @usedBy src/index.js, agent/subagent
 * @exports IMAGE_ROLES, IMAGE_ROLE_NAMES, roleContract, roleContracts, imageNamespace
 * @ai.tags roles, contracts, images
 * @ai.hint keep
 */

import { PLANNER_INSTRUCTIONS } from './planner.js';
import { CORRECTOR_INSTRUCTIONS } from './corrector.js';
import { SVG_EDITOR_INSTRUCTIONS } from './svg-editor.js';
import { SVG_DRAWER_INSTRUCTIONS } from './svg-drawer.js';
import { DECORATOR_INSTRUCTIONS, DECORATION_SCHEMA } from './decorator.js';
import { PROMPT_EDITOR_INSTRUCTIONS, PROMPT_EDITOR_SCHEMA } from './prompt-editor.js';
import { TAGGER_INSTRUCTIONS, ASSET_TAGS_SCHEMA } from '@u2ai/shared/assets-autotags';
import { VISION_INSTRUCTIONS } from '@u2ai/shared/vision';
import {
    CODE_REPAIR_INSTRUCTIONS,
    SALVAGER_INSTRUCTIONS,
    VIEWER_INSTRUCTIONS,
} from './text-instructions.js';
import {
    PLANNER_SCHEMA,
    CORRECTOR_SCHEMA,
    SVG_EDITOR_SCHEMA,
    SVG_DRAWER_SCHEMA,
} from '../agent/schemas.js';

/**
 * The name of the namespace of the images.
 *
 * The name is the address of the system: a sub-agent that inherits the role `planner`
 * from the images speaks the voice of the images, and the name says whose voice it is.
 */
export const IMAGES_NAMESPACE = 'images';

/**
 * The roles of the images, as contracts.
 *
 * Every role names its instructions and the schema of its answer. The `schemaName` is the
 * name of the tool of the answer in the channel of the tool, and the name of the rule of
 * the text in the channel of the format.
 *
 * The roles that answer with **text** and not with an object carry `schema: null`: the
 * parser of the answer is the house's, and the answer is read as it comes. A role with a
 * schema answers with an object, and the object is checked before it is used.
 *
 * @type {Readonly<Record<string, Readonly<{ instructions: string, schema: object|null,
 *   schemaName: string }>>>}
 * @exports
 */
export const IMAGE_ROLES = Object.freeze({
    planner: Object.freeze({
        instructions: `${PLANNER_INSTRUCTIONS}\n\n${VISION_INSTRUCTIONS}`,
        schema: PLANNER_SCHEMA,
        schemaName: 'strategy',
    }),
    corrector: Object.freeze({
        instructions: CORRECTOR_INSTRUCTIONS,
        schema: CORRECTOR_SCHEMA,
        schemaName: 'verdict',
    }),
    svgEditor: Object.freeze({
        instructions: SVG_EDITOR_INSTRUCTIONS,
        schema: SVG_EDITOR_SCHEMA,
        schemaName: 'edits',
    }),
    svgDrawer: Object.freeze({
        instructions: SVG_DRAWER_INSTRUCTIONS,
        schema: SVG_DRAWER_SCHEMA,
        schemaName: 'document',
    }),
    decorator: Object.freeze({
        instructions: DECORATOR_INSTRUCTIONS,
        schema: DECORATION_SCHEMA,
        schemaName: 'decoration',
    }),
    promptEditor: Object.freeze({
        instructions: PROMPT_EDITOR_INSTRUCTIONS,
        schema: PROMPT_EDITOR_SCHEMA,
        schemaName: 'brief',
    }),
    assetTagger: Object.freeze({
        instructions: TAGGER_INSTRUCTIONS,
        schema: ASSET_TAGS_SCHEMA,
        schemaName: 'tags',
    }),
    // The three roles that answer with **text** and not with an object: the description of a
    // picture, the repair of a program and the salvage script of an answer of the API. They
    // have no schema — the house reads their text as it comes — but they have instructions,
    // and the instructions are what the sub-agent speaks.
    viewer: Object.freeze({
        instructions: VIEWER_INSTRUCTIONS,
        schema: null,
        schemaName: 'description',
    }),
    codeRepairer: Object.freeze({
        instructions: CODE_REPAIR_INSTRUCTIONS,
        schema: null,
        schemaName: 'program',
    }),
    salvager: Object.freeze({
        instructions: SALVAGER_INSTRUCTIONS,
        schema: null,
        schemaName: 'script',
    }),
});

/** The names of the roles of the images. @exports */
export const IMAGE_ROLE_NAMES = Object.freeze(Object.keys(IMAGE_ROLES));

/**
 * The contract of one role of the images.
 *
 * @param {string} name the name of the role
 * @returns {{ instructions: string, schema: object|null, schemaName: string }|null}
 *   null when the house does not know the role.
 * @exports
 * @ai.hint pure
 */
export function roleContract(name) {
    const key = String(name ?? '').trim();
    const role = IMAGE_ROLES[key];
    if (!role) return null;
    return { instructions: role.instructions, schema: role.schema, schemaName: role.schemaName };
}

/**
 * All the contracts of the images, in the shape of a namespace.
 *
 * @returns {Record<string, { instructions: string, schema: object|null, schemaName: string }>}
 * @exports
 * @ai.hint pure
 */
export function roleContracts() {
    const out = {};
    for (const [name, role] of Object.entries(IMAGE_ROLES)) {
        out[name] = { instructions: role.instructions, schema: role.schema, schemaName: role.schemaName };
    }
    return out;
}

/**
 * The namespace of the images: what the system brings to the sub-agent.
 *
 * The namespace carries the roles (the contracts), the tools (the specifications of the
 * tools of the images), the facilities (the calls of the pictures for Code Mode) and the
 * data (the texts the images share).
 *
 * The `roles` of the caller **replace** the contracts of the house: a role that answers
 * with a schema of its own is the one that is spoken.
 *
 * @param {{ tools?: object, facilities?: string[], data?: object, roles?: object }} [parts]
 *   `tools` is the map of the specifications of the tools: the description, the schema of
 *   the arguments and whether the tool writes.
 * @returns {object} the namespace of the images
 * @exports
 * @ai.hint pure
 */
export function imageNamespace({ tools = {}, facilities = [], data = {}, roles = null } = {}) {
    return {
        roles: roles && typeof roles === 'object' ? { ...roleContracts(), ...roles } : roleContracts(),
        tools: tools && typeof tools === 'object' ? tools : {},
        facilities: Array.isArray(facilities) ? facilities.filter(Boolean) : [],
        data: data && typeof data === 'object' ? data : {},
    };
}
