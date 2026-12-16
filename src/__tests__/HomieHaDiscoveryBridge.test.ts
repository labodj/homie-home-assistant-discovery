import { HomieHaDiscoveryBridge } from "../HomieHaDiscoveryBridge";
import { LegacyHomieCollector } from "../legacy-collector";
import * as homieV5 from "../homie-v5";

const buildDescription = (
  properties: Record<string, unknown>,
  extras: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    homie: "5.0",
    version: 1,
    name: "Kitchen Controller",
    ...extras,
    nodes: {
      relay: {
        name: "Relay",
        properties,
      },
    },
  });

describe("HomieHaDiscoveryBridge", () => {
  it("generates Home Assistant device discovery from a Homie v5 description", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });

    expect(result.warnings).toEqual([]);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/homie_homie_5_kitchen/config",
        retain: true,
      }),
    );
    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        availability_topic: "homie/5/kitchen/$state",
        components: expect.objectContaining({
          homie_homie_5_kitchen_relay_state: expect.objectContaining({
            platform: "switch",
            unique_id: "homie_homie_5_kitchen_relay_state",
            default_entity_id: "switch.homie_homie_5_kitchen_relay_state",
            command_topic: "homie/5/kitchen/relay/state/set",
            state_topic: "homie/5/kitchen/relay/state",
          }),
        }),
      }),
    );
    const firstPayload = result.messages[0]?.payload as {
      components: Record<string, Record<string, unknown>>;
    };
    expect(firstPayload.components.homie_homie_5_kitchen_relay_state).not.toHaveProperty(
      "object_id",
    );
  });

  it("deduplicates component keys and Home Assistant entity identities together", () => {
    const buildComponents = (nodes: Record<string, unknown>) => {
      const result = new HomieHaDiscoveryBridge().ingest({
        topic: "homie/5/collision/$description",
        payload: JSON.stringify({ homie: "5.0", version: 1, nodes }),
        retain: true,
      });
      return (
        result.messages[0]?.payload as {
          components: Record<
            string,
            { unique_id: string; default_entity_id: string; state_topic: string }
          >;
        }
      ).components;
    };
    const nodes = {
      "a-b": { properties: { c: { datatype: "boolean" } } },
      a: { properties: { "b-c": { datatype: "boolean" } } },
    };
    const components = buildComponents(nodes);

    expect(components).toEqual(
      expect.objectContaining({
        homie_homie_5_collision_a_b_c: expect.objectContaining({
          unique_id: "homie_homie_5_collision_a_b_c",
          default_entity_id: "binary_sensor.homie_homie_5_collision_a_b_c",
          state_topic: "homie/5/collision/a-b/c",
        }),
        homie_homie_5_collision_a_b_c_2: expect.objectContaining({
          unique_id: "homie_homie_5_collision_a_b_c_2",
          default_entity_id: "binary_sensor.homie_homie_5_collision_a_b_c_2",
          state_topic: "homie/5/collision/a/b-c",
        }),
      }),
    );
    expect(buildComponents({ a: nodes.a, "a-b": nodes["a-b"] })).toEqual(components);
  });

  it("reserves the standalone Homie state sensor identity", () => {
    const result = new HomieHaDiscoveryBridge().ingest({
      topic: "homie/5/collision/$description",
      payload: JSON.stringify({
        homie: "5.0",
        version: 1,
        nodes: { homie: { properties: { state: { datatype: "string" } } } },
      }),
      retain: true,
    });
    const devicePayload = result.messages[0]?.payload as {
      components: Record<string, { unique_id: string }>;
    };
    const statePayload = result.messages[1]?.payload as { unique_id: string };

    expect(devicePayload.components).toHaveProperty("homie_homie_5_collision_homie_state_2");
    expect(devicePayload.components.homie_homie_5_collision_homie_state_2?.unique_id).toBe(
      "homie_homie_5_collision_homie_state_2",
    );
    expect(statePayload.unique_id).toBe("homie_homie_5_collision_homie_state");
  });

  it("infers common Home Assistant boolean platforms from Homie v5 semantic metadata", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({
      topic: "homie/5/room/$description",
      payload: JSON.stringify({
        homie: "5.0",
        version: 1,
        name: "Room Controller",
        nodes: {
          ceiling: {
            name: "Ceiling Light",
            type: "light",
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
          ventilation: {
            name: "Ventilation Fan",
            type: "fan",
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
          relay: {
            name: "Aux Relay",
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
        },
      }),
      retain: true,
    });

    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_5_room_ceiling_state: expect.objectContaining({
            platform: "light",
            name: "Ceiling Light",
            default_entity_id: "light.homie_homie_5_room_ceiling_state",
          }),
          homie_homie_5_room_ventilation_state: expect.objectContaining({
            platform: "fan",
            name: "Ventilation Fan",
            default_entity_id: "fan.homie_homie_5_room_ventilation_state",
          }),
          homie_homie_5_room_relay_state: expect.objectContaining({
            platform: "switch",
            name: "Aux Relay",
            default_entity_id: "switch.homie_homie_5_room_relay_state",
          }),
        }),
      }),
    );
  });

  it("allows conservative boolean mapping when automatic semantics are not wanted", () => {
    const bridge = new HomieHaDiscoveryBridge({ defaultCommandableBooleanPlatform: "switch" });
    const result = bridge.ingest({
      topic: "homie/5/room/$description",
      payload: JSON.stringify({
        homie: "5.0",
        version: 1,
        nodes: {
          ceiling: {
            name: "Ceiling Light",
            type: "light",
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
        },
      }),
      retain: true,
    });

    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_5_room_ceiling_state: expect.objectContaining({
            platform: "switch",
            default_entity_id: "switch.homie_homie_5_room_ceiling_state",
          }),
        }),
      }),
    );
  });

  it("rejects invalid commandable boolean platform options", () => {
    expect(
      () =>
        new HomieHaDiscoveryBridge({
          defaultCommandableBooleanPlatform: "sensor" as "auto",
        }),
    ).toThrow("Default commandable boolean platform must be auto, switch, light or fan");
  });

  it("can preserve LSH-style Home Assistant device and entity identities", () => {
    const bridge = new HomieHaDiscoveryBridge({
      idPrefix: "lsh",
      overrides: {
        deviceDefaults: {
          objectId: "lsh_{deviceId}",
          identifiers: ["LSH_{deviceId}"],
          manufacturer: "Jacopo Labardi",
          model: "Labo Smart Home",
        },
        namedNodeState: {
          exclusive: true,
          platform: "light",
          objectId: "lsh_{deviceId}_{nodeId}",
          defaultEntityId: "{platform}.{objectId}",
        },
        devices: {
          c1: {
            name: "c1",
            nodeNames: {
              "1": "Esterno ingresso",
              "2": {
                name: "Ventola",
                platform: "fan",
              },
            },
          },
        },
      },
    });

    const result = bridge.ingest({
      topic: "homie/5/c1/$description",
      payload: JSON.stringify({
        homie: "5.0",
        version: 1,
        name: "c1",
        nodes: {
          "1": {
            name: "Output 1",
            properties: {
              state: {
                datatype: "boolean",
                settable: true,
              },
            },
          },
          "2": {
            name: "Output 2",
            properties: {
              state: {
                datatype: "boolean",
                settable: true,
              },
            },
          },
          "99": {
            name: "Unconfigured Output",
            properties: {
              state: {
                datatype: "boolean",
                settable: true,
              },
            },
          },
        },
      }),
      retain: true,
    });

    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/lsh_c1/config",
      }),
    );
    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        device: expect.objectContaining({
          identifiers: ["LSH_c1"],
          manufacturer: "Jacopo Labardi",
          model: "Labo Smart Home",
          name: "c1",
        }),
        components: expect.objectContaining({
          lsh_c1_1: expect.objectContaining({
            platform: "light",
            name: "Esterno ingresso",
            unique_id: "lsh_c1_1",
            default_entity_id: "light.lsh_c1_1",
            state_topic: "homie/5/c1/1/state",
            command_topic: "homie/5/c1/1/state/set",
          }),
          lsh_c1_2: expect.objectContaining({
            platform: "fan",
            name: "Ventola",
            unique_id: "lsh_c1_2",
            default_entity_id: "fan.lsh_c1_2",
            state_topic: "homie/5/c1/2/state",
            command_topic: "homie/5/c1/2/state/set",
          }),
        }),
      }),
    );
    expect((result.messages[0]?.payload as Record<string, unknown>).components).not.toHaveProperty(
      "lsh_c1_99_state",
    );
    expect(result.messages[1]).toEqual(
      expect.objectContaining({
        topic: "homeassistant/sensor/lsh_c1_homie_state/config",
        payload: expect.objectContaining({
          default_entity_id: "sensor.lsh_c1_homie_state",
        }),
      }),
    );
  });

  it("keeps override precedence predictable from simple shortcuts to exact exceptions", () => {
    const bridge = new HomieHaDiscoveryBridge({
      overrides: {
        deviceDefaults: {
          objectId: "fleet_{deviceId}",
          identifiers: ["fleet:{baseTopic}", "{rootSlug}:{deviceId}"],
          viaDevice: "gateway:{rootSlug}",
        },
        namedNodeState: {
          platform: "light",
          objectId: "fleet_{deviceId}_{nodeId}",
          ha: {
            availability: [{ topic: "{baseTopic}/$state" }],
          },
        },
        rules: [
          {
            match: {
              propertyId: "state",
              datatype: "boolean",
              settable: true,
              configuredNode: true,
            },
            icon: "mdi:lightbulb",
          },
          {
            match: { nodeId: "pump", propertyId: "state" },
            platform: "fan",
            icon: "mdi:fan",
          },
        ],
        devices: {
          "homie/5/utility": {
            name: "Utility Controller",
            nodeNames: {
              lamp: "Utility Lamp",
              pump: "Circulation Pump",
              override: {
                name: "Manual Override",
                platform: "switch",
                icon: "mdi:toggle-switch",
              },
            },
          },
        },
      },
    });

    const result = bridge.ingest({
      topic: "homie/5/utility/$description",
      payload: JSON.stringify({
        homie: "5.0",
        version: 1,
        nodes: {
          lamp: {
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
          pump: {
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
          override: {
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
          spare: {
            properties: {
              state: { datatype: "boolean", settable: true },
            },
          },
        },
      }),
      retain: true,
    });

    expect(result.messages[0]).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/fleet_utility/config",
      }),
    );
    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        device: expect.objectContaining({
          identifiers: ["fleet:homie/5/utility", "homie:utility"],
          name: "Utility Controller",
          via_device: "gateway:homie",
        }),
        components: expect.objectContaining({
          fleet_utility_lamp: expect.objectContaining({
            platform: "light",
            name: "Utility Lamp",
            icon: "mdi:lightbulb",
            availability: [{ topic: "homie/5/utility/$state" }],
          }),
          fleet_utility_pump: expect.objectContaining({
            platform: "fan",
            name: "Circulation Pump",
            icon: "mdi:fan",
          }),
          fleet_utility_override: expect.objectContaining({
            platform: "switch",
            name: "Manual Override",
            icon: "mdi:toggle-switch",
          }),
          fleet_utility_spare_state: expect.objectContaining({
            platform: "switch",
            name: "Spare State",
          }),
        }),
      }),
    );
  });

  it("supports multi-segment Homie v5 domains", () => {
    const bridge = new HomieHaDiscoveryBridge({
      homieDomain: "building/homie",
    });
    const result = bridge.ingest({
      topic: "building/homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
    });

    expect(result.messages[0]).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/homie_building_homie_5_kitchen/config",
      }),
    );
    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        availability_topic: "building/homie/5/kitchen/$state",
      }),
    );
  });

  it("adds extension-agnostic diagnostics from observed v5 attribute topics", () => {
    const bridge = new HomieHaDiscoveryBridge({
      overrides: {
        devices: {
          "homie/5/kitchen": {
            objectId: "acme_kitchen",
          },
        },
      },
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$implementation/ota/enabled",
      payload: "true",
      retain: true,
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$implementation/config",
      payload: JSON.stringify({ mqtt: { effective_base_topic: "homie" } }),
      retain: true,
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$mac",
      payload: "AA:BB:CC:DD:EE:FF",
      retain: true,
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$fw/version",
      payload: "1.2.3",
      retain: true,
    });
    const result = bridge.ingest({
      topic: "homie/5/kitchen/$stats/mqttinbounddropped",
      payload: "3",
      retain: true,
    });
    const payload = result.messages[0]?.payload;

    expect(payload).toEqual(
      expect.objectContaining({
        device: expect.objectContaining({
          connections: [["mac", "AA:BB:CC:DD:EE:FF"]],
          sw_version: "1.2.3",
        }),
        components: expect.objectContaining({
          acme_kitchen_ota_enabled: expect.objectContaining({
            platform: "binary_sensor",
            entity_category: "diagnostic",
            state_topic: "homie/5/kitchen/$implementation/ota/enabled",
            payload_on: "true",
            payload_off: "false",
          }),
          acme_kitchen_implementation_config: expect.objectContaining({
            platform: "sensor",
            entity_category: "diagnostic",
            state_topic: "homie/5/kitchen/$implementation/config",
            value_template: "{{ 'configured' }}",
            json_attributes_topic: "homie/5/kitchen/$implementation/config",
          }),
          acme_kitchen_mqtt_inbound_dropped: expect.objectContaining({
            platform: "sensor",
            state_topic: "homie/5/kitchen/$stats/mqttinbounddropped",
            state_class: "total_increasing",
          }),
          acme_kitchen_homie_description_version: expect.objectContaining({
            platform: "sensor",
            entity_category: "diagnostic",
            state_topic: "homie/5/kitchen/$description",
            value_template: "{{ value_json.version }}",
          }),
          acme_kitchen_homie_extensions: expect.objectContaining({
            platform: "sensor",
            entity_category: "diagnostic",
            state_topic: "homie/5/kitchen/$description",
            value_template: "{{ value_json.extensions | default([]) | join(',') }}",
          }),
        }),
      }),
    );
  });

  it("keeps OTA status textual across numeric codes, progress and errors", () => {
    const bridge = new HomieHaDiscoveryBridge({ includeAttributeDiagnostics: true });
    const topic = "homie/5/kitchen/$implementation/ota/status";
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({ state: { datatype: "boolean" } }),
      retain: true,
    });

    const result = bridge.ingest({ topic, payload: "200", retain: true });
    const discovery = result.messages[0]?.payload as {
      components: Record<string, Record<string, unknown>>;
    };
    const status = Object.values(discovery.components).find((c) => c.state_topic === topic);
    expect(status).toMatchObject({ platform: "sensor", entity_category: "diagnostic" });
    expect(status).not.toHaveProperty("state_class");

    for (const payload of ["206 120/600", "400 INVALID", "200"]) {
      expect(bridge.ingest({ topic, payload, retain: true }).messages).toEqual([]);
    }
  });

  it("does not expose implementation command topics as diagnostics", () => {
    const bridge = new HomieHaDiscoveryBridge({
      overrides: {
        devices: {
          "homie/5/kitchen": { objectId: "acme_kitchen" },
        },
      },
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: { datatype: "boolean", settable: true },
      }),
      retain: true,
    });

    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$implementation/ota/firmware/75af074a6b613c57bfbe4b20c7196366",
        payload: "firmware bytes",
        retain: false,
      }).messages,
    ).toEqual([]);
    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$implementation/reset",
        payload: "true",
        retain: false,
      }).messages,
    ).toEqual([]);

    const result = bridge.ingest({
      topic: "homie/5/kitchen/$stats/mqttinbounddropped",
      payload: "1",
      retain: true,
    });
    const deviceDiscovery = result.messages.find((message) =>
      message.topic.startsWith("homeassistant/device/"),
    );
    const devicePayload = deviceDiscovery?.payload as Record<string, unknown> | undefined;
    const components = devicePayload?.components as Record<string, unknown>;

    expect(components).toHaveProperty("acme_kitchen_mqtt_inbound_dropped");
    expect(components).not.toHaveProperty(
      "acme_kitchen_implementation_ota_firmware_75af074a6b613c57bfbe4b20c7196366",
    );
    expect(components).not.toHaveProperty("acme_kitchen_implementation_reset");
  });

  it("lets overrides refine observed v5 attribute diagnostics", () => {
    const bridge = new HomieHaDiscoveryBridge({
      overrides: {
        devices: {
          "homie/5/kitchen": {
            objectId: "acme_kitchen",
            properties: {
              "diagnostics/stats-mqtt-inbound-dropped": {
                name: "{deviceIdUpper} MQTT Dropped Messages",
                objectId: "acme_kitchen_mqtt_dropped",
                icon: "mdi:counter",
                unit: "messages",
                stateClass: "total_increasing",
                suggestedDisplayPrecision: 0,
                ha: {
                  availability: [
                    {
                      topic: "homie/5/kitchen/$state",
                      payload_available: "ready",
                      payload_not_available: "lost",
                    },
                  ],
                },
              },
            },
          },
        },
      },
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });
    const result = bridge.ingest({
      topic: "homie/5/kitchen/$stats/mqttinbounddropped",
      payload: "3",
      retain: true,
    });

    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          acme_kitchen_mqtt_dropped: expect.objectContaining({
            platform: "sensor",
            name: "KITCHEN MQTT Dropped Messages",
            icon: "mdi:counter",
            unit_of_measurement: "messages",
            state_class: "total_increasing",
            suggested_display_precision: 0,
            availability: [
              {
                topic: "homie/5/kitchen/$state",
                payload_available: "ready",
                payload_not_available: "lost",
              },
            ],
          }),
        }),
      }),
    );
  });

  it("queues observed v5 attributes until the description is available", () => {
    const bridge = new HomieHaDiscoveryBridge();

    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$implementation/ota/enabled",
        payload: "false",
        retain: true,
      }).messages,
    ).toEqual([]);

    const result = bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });
    const payload = result.messages[0]?.payload;

    expect(payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_5_kitchen_ota_enabled: expect.objectContaining({
            platform: "binary_sensor",
            state_topic: "homie/5/kitchen/$implementation/ota/enabled",
          }),
        }),
      }),
    );
  });

  it("ignores v5 attribute diagnostics when disabled", () => {
    const bridge = new HomieHaDiscoveryBridge({ includeAttributeDiagnostics: false });
    bridge.ingest({
      topic: "homie/5/kitchen/$implementation/ota/enabled",
      payload: "true",
      retain: true,
    });
    const result = bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });

    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.not.objectContaining({
          homie_homie_5_kitchen_ota_enabled: expect.anything(),
        }),
      }),
    );
  });

  it("does not expose operational Homie v5 attributes as diagnostics", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const descriptionResult = bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });

    expect(descriptionResult.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.not.objectContaining({
          homie_homie_5_kitchen_description: expect.anything(),
        }),
      }),
    );
    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$log/warn",
        payload: "battery low",
        retain: false,
      }).messages,
    ).toEqual([]);
    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$alert/battery",
        payload: "Battery low",
        retain: true,
      }).messages,
    ).toEqual([]);
    expect(
      bridge.ingest({
        topic: "homie/5/kitchen/$stats",
        payload: "signal,uptime",
        retain: true,
      }).messages,
    ).toEqual([]);
  });

  it("retries discarded diagnostics while ignoring same-type telemetry after commit", () => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const base = "homie/5/kitchen";
    bridge.ingest({
      topic: base + "/$description",
      payload: buildDescription({ state: { datatype: "boolean" } }),
    });
    bridge.commit(base);
    const topic = base + "/$stats/test";
    const send = (payload: string) => bridge.ingest({ topic, payload }).messages;
    expect(send("100").length).toBeGreaterThan(0);
    expect(bridge.discard(base)).toBe(1);
    expect(send("101").length).toBeGreaterThan(0);
    bridge.commit(base);
    expect(send("102")).toEqual([]);
    expect(send("false").length).toBeGreaterThan(0);
    bridge.commit(base);
    expect(send("").length).toBeGreaterThan(0);
    bridge.discard(base);
    expect(send("").length).toBeGreaterThan(0);
    bridge.commit(base);
    expect(send("")).toEqual([]);
  });

  it("replays only the committed messages after a diagnostic changes platform", () => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const topic = "homie/5/kitchen/$stats/test";
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({ state: { datatype: "boolean" } }),
    });
    bridge.ingest({ topic, payload: "1" });
    bridge.commit();
    const previous = bridge.reseed();
    const { messages } = bridge.ingest({ topic, payload: "true" });
    expect(messages).toHaveLength(3);
    expect(bridge.reseed()).toStrictEqual(previous);
    bridge.commit();
    // Skip the platform removal. Replay the final device and state sensor with their delivery flags.
    expect(bridge.reseed()).toStrictEqual(messages.slice(1));
  });

  it("removes observed v5 attribute diagnostics when retained attributes are deleted", () => {
    const bridge = new HomieHaDiscoveryBridge();
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });
    bridge.ingest({
      topic: "homie/5/kitchen/$stats/signal",
      payload: "-42",
      retain: true,
    });

    const result = bridge.ingest({
      topic: "homie/5/kitchen/$stats/signal",
      payload: "",
      retain: true,
    });

    expect(result.messages[0]?.payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_5_kitchen_signal_strength: { platform: "sensor" },
        }),
      }),
    );
    expect(result.messages[1]?.payload).toEqual(
      expect.objectContaining({
        components: expect.not.objectContaining({
          homie_homie_5_kitchen_signal_strength: expect.anything(),
        }),
      }),
    );
  });

  it("only skips repeated v5 descriptions after the batch is confirmed", () => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const base = "homie/5/kitchen";
    const input = {
      topic: base + "/$description",
      payload: buildDescription({ state: { datatype: "boolean", settable: true } }),
      retain: true,
    };
    const parse = jest.spyOn(homieV5, "parseHomieV5Description");
    try {
      const first = bridge.ingest(input).messages;
      expect(first).toHaveLength(2);
      expect(bridge.discard(base)).toBe(1);
      expect(bridge.ingest(input).messages).toEqual(first);
      expect(bridge.commit(base)).toBe(1);
      parse.mockClear();
      for (let i = 0; i < 100; i++) expect(bridge.ingest(input).messages).toHaveLength(0);
      expect(parse).not.toHaveBeenCalled();
      expect(bridge.reseed()).toEqual(first);
      expect(bridge.ingest({ ...input, payload: "" }).messages).toHaveLength(2);
      bridge.discard(base);
      expect(bridge.ingest(input).messages).toEqual(first);
    } finally {
      parse.mockRestore();
    }
  });

  it("emits cleanup messages when a published device is removed", () => {
    const bridge = new HomieHaDiscoveryBridge();
    bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });

    const result = bridge.ingest({
      topic: "homie/5/kitchen/$state",
      payload: "",
      retain: true,
    });

    expect(result.messages).toEqual([
      expect.objectContaining({
        topic: "homeassistant/device/homie_homie_5_kitchen/config",
        payload: "",
      }),
      expect.objectContaining({
        topic: "homeassistant/sensor/homie_homie_5_kitchen_homie_state/config",
        payload: "",
      }),
    ]);
  });

  it("ignores Homie v5 topics with invalid device ids", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({
      topic: "homie/5/Kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });

    expect(result.messages).toEqual([]);
    expect(result.warnings).toEqual(["Ignored Homie device 'Kitchen' because id is invalid."]);
  });

  it("does not reinterpret future Homie major topics as legacy metadata", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({
      topic: "homie/6/kitchen/$description",
      payload: JSON.stringify({
        homie: "6.0",
        nodes: {},
      }),
      retain: true,
    });

    expect(result.messages).toEqual([]);
    expect(result.warnings).toEqual([
      "Ignored Homie topic 'homie/6/kitchen/$description' because Homie major version 6 is not supported.",
    ]);
  });

  it("still accepts legacy Homie devices with numeric ids", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const messages = [
      ["homie/6/$homie", "4.0.0"],
      ["homie/6/$nodes", "sensor"],
      ["homie/6/sensor/$properties", "temperature"],
      ["homie/6/sensor/temperature/$datatype", "float"],
    ] as const;

    const results = messages.map(([topic, payload]) => bridge.ingest({ topic, payload }));

    expect(results.flatMap((result) => result.messages)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          topic: "homeassistant/device/homie_homie_6/config",
        }),
      ]),
    );
  });

  it("collects legacy Homie v4 topic metadata", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const messages = [
      ["homie/legacy/$homie", "4.0.0"],
      ["homie/legacy/$name", "Legacy Device"],
      ["homie/legacy/$nodes", "relay"],
      ["homie/legacy/relay/$name", "Relay"],
      ["homie/legacy/relay/$properties", "power"],
      ["homie/legacy/relay/power/$datatype", "boolean"],
      ["homie/legacy/relay/power/$settable", "true"],
    ] as const;

    const results = messages.map(([topic, payload]) => bridge.ingest({ topic, payload }));
    const discoveryMessages = results.flatMap((result) => result.messages);

    expect(discoveryMessages.at(-2)).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/homie_homie_legacy/config",
      }),
    );
  });

  it("ignores legacy Homie topics with invalid device ids", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({ topic: "homie/bad_device/$homie", payload: "4.0.0" });

    expect(result.messages).toEqual([]);
    expect(result.warnings).toEqual(["Ignored Homie device 'bad_device' because id is invalid."]);
  });

  it("warns for invalid legacy Homie property list entries", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const result = bridge.ingest({
      topic: "homie/legacy/relay/$properties",
      payload: "power,bad_property",
    });

    expect(result.messages).toEqual([]);
    expect(result.warnings).toEqual([
      "Ignored invalid legacy Homie property list entry 'bad_property' for 'legacy/relay'.",
    ]);
  });

  it("restores a legacy device when the missing attribute returns", () => {
    const bridge = new HomieHaDiscoveryBridge();
    for (const [suffix, payload] of [
      ["$homie", "4.0.0"],
      ["$nodes", "relay"],
      ["relay/$properties", "power"],
      ["relay/power/$datatype", "boolean"],
    ]) {
      bridge.ingest({ topic: "homie/legacy/" + suffix, payload });
    }
    const topic = "homie/legacy/relay/power/$datatype";
    expect(bridge.ingest({ topic, payload: "" }).messages).toContainEqual(
      expect.objectContaining({ payload: "" }),
    );
    expect(bridge.ingest({ topic, payload: "boolean" }).messages).toContainEqual(
      expect.objectContaining({ payload: expect.any(Object) }),
    );
  });

  it.each(["3.0.1", "4.0.0"])(
    "keeps deleted %s topology absent until metadata returns",
    (version) => {
      const bridge = new HomieHaDiscoveryBridge();
      const collector = new LegacyHomieCollector();
      const send = (suffix: string, payload: string) => {
        const { device } = collector.update("homie/legacy", "legacy", suffix.split("/"), payload);
        const { messages } = bridge.ingest({ topic: "homie/legacy/" + suffix, payload });
        return { device, messages };
      };
      send("relay/power/$datatype", "boolean");
      send("relay/$properties", "power");
      send("$nodes", "relay");
      expect(send("$homie", version).messages).toHaveLength(2);
      for (const deletion of ["relay/$properties", "$nodes"]) {
        send("relay/power/$name", "Power");
        expect(send(deletion, "").messages).toHaveLength(2);
        for (const suffix of ["relay/power/$name", "relay/power/$unit", "relay/power/$format"]) {
          expect(send(suffix, "")).toEqual({ device: undefined, messages: [] });
        }
        expect(send("relay/power/$settable", "invalid").messages).toEqual([]);
        for (const suffix of ["relay/power", "relay/power/set", "relay/power/$unknown"]) {
          expect(send(suffix, "true")).toEqual({ device: undefined, messages: [] });
        }
        expect(bridge.reseed()).toEqual([]);
        expect(send("relay/power/$datatype", "boolean").messages).toHaveLength(2);
      }
    },
  );

  it("retries discarded legacy discovery on values or metadata, never on a set command", () => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const send = (suffix: string, payload: string) =>
      bridge.ingest({ topic: "homie/legacy/" + suffix, payload }).messages;
    send("$homie", "4.0.0");
    expect(send("relay/power/$datatype", "boolean")).toHaveLength(2);
    expect(bridge.discard()).toBe(1);
    expect(send("relay/power/set", "true")).toEqual([]);
    expect(send("relay/power", "true")).toHaveLength(2);
    expect(bridge.discard()).toBe(1);
    expect(send("relay/power/$datatype", "boolean")).toHaveLength(2);
    expect(bridge.commit()).toBe(1);
    expect(send("relay/power", "false")).toEqual([]);
  });

  it("cancels uncommitted discovery when a model becomes incomplete", () => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const send = (suffix: string, payload: string) =>
      bridge.ingest({ topic: "homie/legacy/" + suffix, payload });
    for (const [suffix, payload] of [
      ["$homie", "4.0.0"],
      ["$nodes", "relay"],
      ["relay/$properties", "power"],
    ])
      send(suffix, payload);
    expect(send("relay/power/$datatype", "boolean").messages.length).toBeGreaterThan(0);
    expect(send("relay/power/$datatype", "").messages).toEqual([]);
    expect(bridge.commit()).toBe(0);
    expect(bridge.reseed()).toEqual([]);
    expect(send("relay/power/$datatype", "boolean").messages.length).toBeGreaterThan(0);
  });

  it("clears collected legacy Homie metadata on reset", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const messages = [
      ["homie/legacy/$homie", "4.0.0"],
      ["homie/legacy/$name", "Legacy Device"],
      ["homie/legacy/$nodes", "relay"],
      ["homie/legacy/relay/$properties", "power"],
      ["homie/legacy/relay/power/$datatype", "boolean"],
    ] as const;

    messages.forEach(([topic, payload]) => bridge.ingest({ topic, payload }));

    expect(bridge.reset()).toHaveLength(2);
    expect(
      bridge.ingest({
        topic: "homie/legacy/relay/power/$unit",
        payload: "%",
      }).messages,
    ).toEqual([]);
  });

  it("does not publish discovery for disabled Homie versions", () => {
    const bridge = new HomieHaDiscoveryBridge({
      enabledVersions: [4, 5],
    });
    const messages = [
      ["homie/legacy/$homie", "3.0.1"],
      ["homie/legacy/$nodes", "relay"],
      ["homie/legacy/relay/$properties", "power"],
      ["homie/legacy/relay/power/$datatype", "boolean"],
      ["homie/legacy/relay/power/$settable", "true"],
    ] as const;

    const results = messages.map(([topic, payload]) => bridge.ingest({ topic, payload }));

    expect(results.flatMap((result) => result.messages)).toEqual([]);
  });

  it("supports multi-segment legacy Homie roots", () => {
    const bridge = new HomieHaDiscoveryBridge({
      legacyRoot: "building/homie",
    });
    const messages = [
      ["building/homie/legacy/$homie", "4.0.0"],
      ["building/homie/legacy/$name", "Legacy Device"],
      ["building/homie/legacy/$nodes", "relay"],
      ["building/homie/legacy/relay/$name", "Relay"],
      ["building/homie/legacy/relay/$properties", "power"],
      ["building/homie/legacy/relay/power/$datatype", "boolean"],
      ["building/homie/legacy/relay/power/$settable", "true"],
    ] as const;

    const result = messages.map(([topic, payload]) => bridge.ingest({ topic, payload })).at(-1);

    expect(result?.messages.at(-2)).toEqual(
      expect.objectContaining({
        topic: "homeassistant/device/homie_building_homie_legacy/config",
      }),
    );
  });

  it("expands legacy Homie array nodes into stable Home Assistant components", () => {
    const bridge = new HomieHaDiscoveryBridge();
    const messages = [
      ["homie/car/$homie", "3.0.1"],
      ["homie/car/$name", "Car"],
      ["homie/car/$nodes", "lights[]"],
      ["homie/car/lights/$name", "Lights"],
      ["homie/car/lights/$array", "0-1"],
      ["homie/car/lights/$properties", "power"],
      ["homie/car/lights/power/$datatype", "boolean"],
      ["homie/car/lights/power/$settable", "true"],
      ["homie/car/lights_0/$name", "Back lights"],
      ["homie/car/lights_1/$name", "Front lights"],
    ] as const;

    const result = messages.map(([topic, payload]) => bridge.ingest({ topic, payload })).at(-1);
    const payload = result?.messages.at(-2)?.payload;

    expect(payload).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_car_lights_0_power: expect.objectContaining({
            name: "Back lights Power",
            state_topic: "homie/car/lights_0/power",
            command_topic: "homie/car/lights_0/power/set",
          }),
          homie_homie_car_lights_1_power: expect.objectContaining({
            name: "Front lights Power",
            state_topic: "homie/car/lights_1/power",
            command_topic: "homie/car/lights_1/power/set",
          }),
        }),
      }),
    );
  });

  it("applies device and property discovery overrides", () => {
    const bridge = new HomieHaDiscoveryBridge({
      overrides: {
        devices: {
          "homie/5/kitchen": {
            name: "Kitchen Board",
            objectId: "acme_kitchen",
            manufacturer: "Acme",
            model: "Bridge",
            identifiers: ["acme-kitchen"],
            properties: {
              "relay/state": {
                platform: "light",
                name: "Ceiling",
                objectId: "acme_kitchen_1",
                defaultEntityId: "light.legacy_ceiling",
                icon: "mdi:ceiling-light",
                payloadOn: "ON",
                payloadOff: "OFF",
              },
            },
          },
        },
      },
    });

    const result = bridge.ingest({
      topic: "homie/5/kitchen/$description",
      payload: buildDescription({
        state: {
          datatype: "boolean",
          settable: true,
        },
      }),
      retain: true,
    });
    const payload = result.messages[0]?.payload;

    expect(payload).toEqual(
      expect.objectContaining({
        device: expect.objectContaining({
          name: "Kitchen Board",
          manufacturer: "Acme",
          model: "Bridge",
          identifiers: ["acme-kitchen"],
        }),
        components: expect.objectContaining({
          acme_kitchen_1: expect.objectContaining({
            platform: "light",
            name: "Ceiling",
            unique_id: "acme_kitchen_1",
            default_entity_id: "light.legacy_ceiling",
            icon: "mdi:ceiling-light",
            payload_on: "ON",
            payload_off: "OFF",
          }),
        }),
      }),
    );
    expect(result.messages[0]?.topic).toBe("homeassistant/device/acme_kitchen/config");
  });
});

it.each([1, 2])("undoes new components after %i messages of a replacement reach MQTT", (sent) => {
  const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
  const base = "homie/5/kitchen";
  const send = (name: string) =>
    bridge.ingest({
      topic: base + "/$description",
      payload: buildDescription({ [name]: { datatype: "boolean", settable: true } }),
    }).messages;
  const original = send("state");
  bridge.commit(base);
  const replacement = send("temporary");
  expect(replacement).toHaveLength(3);
  bridge.discard(
    base,
    replacement.slice(0, sent).map((message) => message.topic),
  );
  for (const recovery of [bridge.reseed(), send("state")]) {
    expect(recovery).toHaveLength(3);
    expect(recovery[0]?.payload).toMatchObject({
      components: { homie_homie_5_kitchen_relay_temporary: { platform: "switch" } },
    });
    expect(recovery.slice(1)).toEqual(original);
  }
  bridge.commit(base);
  expect(bridge.reseed()).toEqual(original);
  expect(send("state")).toEqual([]);
});

it("removes a first partial component when the next valid description is different", () => {
  const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
  const base = "homie/5/hall";
  const topic = base + "/$description";
  const first = bridge.ingest({
    topic,
    payload: buildDescription({ initial: { datatype: "boolean" } }),
  }).messages;
  bridge.discard(base, [first[0].topic, "unrelated/topic"]);
  const retry = bridge.ingest({
    topic,
    payload: buildDescription({ current: { datatype: "boolean" } }),
  }).messages;
  expect(retry).toHaveLength(3);
  expect(retry[0]?.payload).toMatchObject({
    components: { homie_homie_5_hall_relay_initial: { platform: "binary_sensor" } },
  });
  bridge.discard(
    base,
    retry.map((message) => message.topic),
  );
  expect(bridge.reset().map((message) => message.topic)).toEqual(
    first.map((message) => message.topic),
  );
});

it("lets a fresh description supersede a discarded withdrawal even when identical", () => {
  const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
  const base = "homie/5/kitchen";
  const input = {
    topic: base + "/$description",
    payload: buildDescription({ state: { datatype: "boolean" } }),
  };
  const original = bridge.ingest(input).messages;
  bridge.commit(base);
  expect(bridge.ingest({ ...input, payload: "" }).messages).toHaveLength(2);
  bridge.discard(base);
  expect(bridge.reseed()).toEqual([]);
  expect(bridge.ingest(input).messages).toEqual(original);
  // The replacement itself can fail after only one retained topic was restored.
  bridge.discard(base);
  expect(bridge.ingest(input).messages).toEqual(original);
  bridge.commit(base);
  expect(bridge.retryCleanups()).toEqual([]);
  expect(bridge.reseed()).toEqual(original);
});

it("keeps historical object IDs distinct from extended v5 device, node and property IDs", () => {
  const bridge = new HomieHaDiscoveryBridge({ includeAttributeDiagnostics: false });
  const payload = JSON.stringify({
    homie: "5.0",
    version: 1,
    nodes: {
      "a-b": { properties: { c: { datatype: "boolean" }, "-c": { datatype: "boolean" } } },
      "a--b": { properties: { c: { datatype: "boolean" } } },
    },
  });
  const publication = (device: string) =>
    bridge.ingest({ topic: "homie/5/" + device + "/$description", payload });
  const old = publication("hall");
  expect(old.messages[0]?.topic).toBe("homeassistant/device/homie_homie_5_hall/config");
  const config = old.messages[0]?.payload as {
    components: Record<string, { unique_id: string; state_topic: string }>;
  };
  expect(config.components.homie_homie_5_hall_a_b_c).toBeDefined();
  const values = Object.values(config.components).filter((value) =>
    value.state_topic?.includes("/a-"),
  );
  expect(new Set(values.map((value) => value.unique_id)).size).toBe(3);
  const extended = ["-hall", "hall-", "a--b", "a-b", "--", "-", "hex-2d"].map(publication);
  const discoveryTopics = new Set<string>();
  const defaults = new Set<string>();
  for (const result of [old, ...extended]) {
    expect(result.messages).toHaveLength(2);
    const [device, state] = result.messages;
    discoveryTopics.add(device.topic);
    const { components } = device.payload as typeof config;
    for (const entry of [...Object.values(components), state.payload]) {
      const { default_entity_id: id } = entry as { default_entity_id: string };
      expect(id).toMatch(/^[a-z_]+\.[a-z0-9]+(?:_[a-z0-9]+)*$/);
      expect(defaults.has(id)).toBe(false);
      defaults.add(id);
    }
  }
  expect(discoveryTopics.size).toBe(extended.length + 1);
  expect(defaults.has("binary_sensor.homie_homie_5_hall_a_b_c")).toBe(true);
  expect(bridge.ingest({ topic: "homie/-hall/$homie", payload: "4.0" }).warnings).toHaveLength(1);
  expect(bridge.ingest({ topic: "homie/5/-hall/$state", payload: "" }).messages[0]?.topic).toBe(
    extended[0]?.messages[0]?.topic,
  );
});

it.each(["3.0.1", "4.0.0"])(
  "keeps consecutive internal hyphens in %s MQTT topics, including array nodes",
  (version) => {
    const bridge = new HomieHaDiscoveryBridge();
    const base = "homie/front--hall";
    const send = (suffix: string, payload: string) =>
      bridge.ingest({ topic: base + "/" + suffix, payload });
    send("$homie", version);
    send("$nodes", "side--light[]");
    send("side--light/$array", "0-0");
    send("side--light/$properties", "is--on");
    send("side--light/is--on/$datatype", "boolean");
    const result = send("side--light_0/$name", "Entrance");
    const { components } = result.messages[0].payload as {
      components: Record<string, { default_entity_id: string; state_topic: string }>;
    };
    expect(Object.values(components)).toContainEqual(
      expect.objectContaining({
        state_topic: base + "/side--light_0/is--on",
        default_entity_id: expect.stringMatching(
          /^binary_sensor\.encoded_[a-z0-9]+(?:_[a-z0-9]+)*$/,
        ),
      }),
    );
    expect(bridge.ingest({ topic: "homie/hall-/$homie", payload: version }).warnings).toHaveLength(
      1,
    );
  },
);

it.each(["3.0.1", "4.0.0"])(
  "skips unchanged %s telemetry while allowing a discarded batch to retry",
  (version) => {
    const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
    const send = (suffix: string, payload: string) =>
      bridge.ingest({ topic: "homie/unit/" + suffix, payload }).messages;
    send("$homie", version);
    send("relay/power/$datatype", "boolean");
    send("$stats/uptime", "1");
    send("$name", "Panel");
    send("relay/$name", "Relay");
    send("relay/power/$name", "Power");
    send("relay/power/$settable", "false");
    bridge.commit();
    const collector = jest.spyOn(LegacyHomieCollector.prototype, "update");
    try {
      for (let i = 2; i <= 101; i++) {
        send("$stats/uptime", String(i));
        send("$name", "Panel");
        send("relay/$name", "Relay");
        send("relay/power/$name", " Power ");
        send("relay/power/$settable", "false");
        send("relay/power/$datatype", "boolean");
        send("$state", "ready");
        send("relay/power", "true");
      }
      expect(collector).not.toHaveBeenCalled();
      const changed = send("$stats/uptime", "");
      expect(changed.length).toBeGreaterThan(0);
      expect(bridge.discard()).toBe(1);
      expect(send("relay/power", "false")).toEqual(changed);
      expect(bridge.discard()).toBe(1);
      expect(send("relay/power/$name", "Power")).toEqual(changed);
    } finally {
      collector.mockRestore();
    }
  },
);

it("retries only unconfirmed retained removals after a manual reset", () => {
  const bridge = new HomieHaDiscoveryBridge({ autoApply: false });
  for (const id of ["kitchen", "hall"]) {
    bridge.ingest({
      topic: "homie/5/" + id + "/$description",
      payload: buildDescription({ state: { datatype: "boolean" } }),
    });
  }
  expect(bridge.commit()).toBe(2);
  const removals = bridge.reset();
  expect(removals).toHaveLength(4);
  expect(bridge.commit("homie/5/kitchen")).toBe(1);
  expect(bridge.discard()).toBe(1);
  expect(bridge.reseed()).toEqual([]);
  expect(bridge.retryCleanups()).toEqual([
    { baseTopic: "homie/5/hall", messages: removals.slice(2) },
  ]);
  expect(bridge.commit()).toBe(1);
  expect(bridge.reset()).toEqual([]);
});
