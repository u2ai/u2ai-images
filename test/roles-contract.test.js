/**
 * @file test/roles-contract.test.js
 * @module test/roles-contract
 * @purpose The roles of the images are contracts: the instructions and the schema of the answer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    IMAGE_ROLES,
    IMAGE_ROLE_NAMES,
    IMAGES_NAMESPACE,
    roleContract,
    roleContracts,
    imageNamespace,
} from '../src/roles/contracts.js';
import { DECORATION_SCHEMA, DECORATION_KINDS } from '../src/roles/decorator.js';

test('every role of the images has instructions and a name of the answer', () => {
    assert.ok(IMAGE_ROLE_NAMES.length > 0);
    for (const name of IMAGE_ROLE_NAMES) {
        const role = IMAGE_ROLES[name];
        assert.equal(typeof role.instructions, 'string');
        assert.ok(role.instructions.trim().length > 20, `the role ${name} has no instructions`);
        assert.equal(typeof role.schemaName, 'string');
        assert.ok(role.schemaName.trim().length > 0);
        // A role answers with an object or with text — and the role says which.
        assert.ok(role.schema === null || typeof role.schema === 'object');
    }
});

test('the schemas of the roles are strict', () => {
    // The strictness of the house: every field is required, and nothing else is allowed.
    for (const name of IMAGE_ROLE_NAMES) {
        const schema = IMAGE_ROLES[name].schema;
        // A role that answers with text has no schema: there is nothing to structure.
        if (!schema) continue;
        const keys = Object.keys(schema.properties ?? {});
        for (const key of keys) {
            assert.ok(schema.required.includes(key), `the role ${name}: the field ${key} is not required`);
        }
        assert.equal(schema.additionalProperties, false, `the role ${name} allows extra fields`);
    }
});

test('the contract of a role is found by its name', () => {
    const contract = roleContract('planner');
    assert.equal(typeof contract.instructions, 'string');
    assert.equal(contract.schemaName, 'strategy');
    assert.equal(roleContract('no_such_role'), null);
});

test('the decorator has a schema of its answer', () => {
    const schema = DECORATION_SCHEMA;
    assert.deepEqual(schema.properties.kind.enum, [...DECORATION_KINDS]);
    assert.deepEqual(schema.required, ['kind', 'name', 'content', 'snippet', 'notes']);
    assert.equal(schema.additionalProperties, false);
});

test('the namespace of the images has the shape the house expects', () => {
    const space = imageNamespace({
        tools: {
            generate_image: { description: 'Make a picture.', parameters: { type: 'object' }, write: false },
        },
        facilities: ['images.generate'],
        data: { purposeMap: 'the purposes' },
    });
    assert.deepEqual(Object.keys(space.roles).sort(), [...IMAGE_ROLE_NAMES].sort());
    assert.equal(space.tools.generate_image.description, 'Make a picture.');
    assert.deepEqual(space.facilities, ['images.generate']);
    assert.equal(space.data.purposeMap, 'the purposes');
    // A namespace without anything is a namespace.
    const empty = imageNamespace();
    assert.equal(Object.keys(empty.roles).length, IMAGE_ROLE_NAMES.length);
    assert.deepEqual(empty.tools, {});
    assert.deepEqual(empty.facilities, []);
});

test('the contracts of every role are there at once', () => {
    const contracts = roleContracts();
    assert.equal(Object.keys(contracts).length, IMAGE_ROLE_NAMES.length);
    for (const name of IMAGE_ROLE_NAMES) {
        assert.equal(contracts[name].instructions, IMAGE_ROLES[name].instructions);
    }
});
