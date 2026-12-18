import { createDeviceTemplateContext, renderTemplate } from "../discovery-templates";
import { HomieHaDiscoveryBridge } from "../HomieHaDiscoveryBridge";
import { buildCleanupMessages, resolveDiscoveryOptions } from "../ha-discovery";

it("leaves unknown fields intact, including names inherited from Object", () => {
  const pattern = "{deviceId}/{majorVersion}/{future}/{constructor}/{toString}";
  expect(renderTemplate(pattern, { deviceId: "kitchen", majorVersion: 5 })).toBe(
    "kitchen/5/{future}/{constructor}/{toString}",
  );
});

it.each([
  ["homie", 3, "homie"],
  ["building/homie", 4, "building_homie"],
  ["building/5", 4, "building_5"],
] as const)(
  "removes just the acknowledged legacy topic under %s",
  (legacyRoot, majorVersion, slug) => {
    const options = {
      legacyRoot,
      autoApply: false,
      overrides: { deviceDefaults: { objectId: "house_{majorVersion}_{rootSlug}_{deviceId}" } },
    };
    const bridge = new HomieHaDiscoveryBridge(options);
    const baseTopic = legacyRoot + "/legacy";
    const device = { baseTopic, deviceId: "legacy", majorVersion };
    const topic = `homeassistant/device/house_${majorVersion}_${slug}_legacy/config`;
    expect(createDeviceTemplateContext(device).root).toBe(legacyRoot);
    const messages = publishLegacy(bridge, baseTopic, majorVersion);
    expect(messages[0]?.topic).toBe(topic);
    const cleanup = buildCleanupMessages(device, resolveDiscoveryOptions(options));
    expect(cleanup[0]?.topic).toBe(topic);
    bridge.discard(baseTopic, [topic, "another/device/config"]);
    expect(bridge.removeDevice(baseTopic, "legacy")).toEqual([cleanup[0]]);
  },
);

function publishLegacy(bridge: HomieHaDiscoveryBridge, base: string, version: number) {
  const send = (suffix: string, payload: string) =>
    bridge.ingest({ topic: base + "/" + suffix, payload }).messages;
  send("$nodes", "relay");
  send("relay/$properties", "power");
  send("relay/power/$datatype", "boolean");
  return send("$homie", `${version}.0.0`);
}

it("cleans previous destinations and can roll back a partial change of Homie version", () => {
  const base = "homie/legacy";
  const bridge = new HomieHaDiscoveryBridge({
    autoApply: false,
    overrides: { deviceDefaults: { objectId: "house_{majorVersion}_{deviceId}" } },
  });
  const original = publishLegacy(bridge, base, 3);
  bridge.commit(base);
  const update = () => bridge.ingest({ topic: base + "/$homie", payload: "4.0.0" }).messages;
  const next = update();
  const remove = ({ topic }: { topic: string }) => ({ topic, payload: "", retain: true, qos: 1 });
  expect(next.slice(0, 2)).toEqual(original.map(remove));
  expect(next[2].topic).toBe("homeassistant/device/house_4_legacy/config");
  bridge.discard(
    base,
    next.slice(0, 3).map((message) => message.topic),
  );
  expect(bridge.reseed()).toEqual([remove(next[2]), ...original]);
  expect(update()).toEqual(next);
  bridge.commit(base);
  expect(bridge.reset()).toEqual(next.slice(2).map(remove));
});

it("does not interpret a token inside a name received from MQTT", () => {
  const bridge = new HomieHaDiscoveryBridge({
    includeAttributeDiagnostics: false,
    overrides: { devices: { kitchen: { properties: { "relay/state": { name: "{nodeName}" } } } } },
  });
  const messages = bridge.ingest({
    topic: "homie/5/kitchen/$description",
    payload: JSON.stringify({
      homie: "5.0",
      version: 1,
      nodes: {
        relay: { name: "Relay {deviceId}", properties: { state: { datatype: "boolean" } } },
      },
    }),
  }).messages;
  expect(messages[0]?.payload).toMatchObject({
    components: { homie_homie_5_kitchen_relay_state: { name: "Relay {deviceId}" } },
  });
});

it.each([
  ["homie/5", "lamp"],
  ["homie/6", "lamp"],
  ["homie", "5"],
])("honors the explicit Homie 4 root %s and device %s through removal", (legacyRoot, id) => {
  const bridge = new HomieHaDiscoveryBridge({ legacyRoot, enabledVersions: [4] });
  const base = legacyRoot + "/" + id;
  const published = publishLegacy(bridge, base, 4);
  expect(published.length).toBeGreaterThan(0);
  const removed = bridge.ingest({ topic: base + "/$state", payload: "" });
  expect(removed.warnings).toEqual([]);
  expect(removed.messages).toEqual(published.map((message) => ({ ...message, payload: "" })));
  expect(bridge.reseed()).toEqual([]);
});
