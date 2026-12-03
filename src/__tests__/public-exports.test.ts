import * as core from "../index";
import * as mqtt from "../mqtt";

it("exposes the public discovery and MQTT APIs", () => {
  expect(core).toMatchObject({
    HomieHaDiscoveryBridge: expect.any(Function),
    buildCleanupMessages: expect.any(Function),
    buildDiscoveryMessages: expect.any(Function),
    getDeviceObjectId: expect.any(Function),
    parseHomieV5Description: expect.any(Function),
    LegacyHomieCollector: expect.any(Function),
    validateDiscoveryOverrides: expect.any(Function),
    parseHomieTopic: expect.any(Function),
  });
  expect(mqtt).toMatchObject({
    HomieHaDiscoveryMqttBridge: expect.any(Function),
    toEnabledVersions: expect.any(Function),
    buildHomieMqttSubscriptions: expect.any(Function),
    getEnabledHomieVersions: expect.any(Function),
  });
});
