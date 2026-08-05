'use strict';
const assert = require('node:assert/strict');
const constants = require('../lib/constants');
const states = require('../lib/state-definitions');
const diagnostics = require('../lib/diagnostics');

assert.equal(constants.ADAPTER_VERSION, '6.0.2');
assert.ok(states.FIXED_STATE_DEFINITIONS['power.solar']);
assert.ok(states.FIXED_STATE_DEFINITIONS['power.pv4']);
assert.equal(Object.keys(states.moduleStateDefinitions(8)).length, 32);
assert.equal(diagnostics.classifyHealth({ mqtt: { used: true } }), 'OK – MQTT');
assert.equal(diagnostics.classifyHealth({ mqtt: { used: false } }), 'OK – Cloud');
assert.equal(diagnostics.classifyHealth(null, new Error('x')), 'Fehler');
console.log('Selftest OK');

assert.ok(states.FIXED_STATE_DEFINITIONS['info.siteCount']);
