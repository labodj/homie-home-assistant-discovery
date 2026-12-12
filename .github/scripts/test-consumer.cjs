// Run on stdin from the isolated installation of the tested tarball.
const assert = require("node:assert/strict");
const input = {
  topic: "homie/5/panel/$description",
  payload: JSON.stringify({
    homie: "5.0",
    version: 1,
    name: "Panel",
    nodes: { relay: { properties: { state: { datatype: "boolean", settable: true } } } },
  }),
  retain: true,
};
const {
  HomieHaDiscoveryBridge,
  buildHomieMqttSubscriptions,
} = require("homie-home-assistant-discovery");
assert.deepEqual(buildHomieMqttSubscriptions(), { "homie/#": { qos: 1 } });
assert.equal(
  require("homie-home-assistant-discovery/mqtt").buildHomieMqttSubscriptions,
  buildHomieMqttSubscriptions,
);
const result = new HomieHaDiscoveryBridge().ingest(input);
assert.equal(result.messages.length, 2);
assert.match(result.messages[0].topic, /^homeassistant\/device\/.+\/config$/);
assert.equal(result.validationErrors, undefined);
assert.equal(
  Object.keys(require.cache).some((path) => path.includes("/node_modules/mqtt/")),
  false,
);
