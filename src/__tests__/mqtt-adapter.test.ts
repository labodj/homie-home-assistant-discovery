import { buildDescription } from "./helpers";
import { HomieHaDiscoveryMqttBridge } from "../mqtt-adapter";
import { buildHomieMqttSubscriptions } from "../subscriptions";
import type { MqttBridgeClient } from "../mqtt-adapter";
import type { MqttQoS } from "../subscriptions";

class FakeMqttClient implements MqttBridgeClient {
  public subscriptions: Record<string, { qos: MqttQoS }> | null = null;
  public published: Array<{
    topic: string;
    payload: string | Buffer;
    options: { qos: MqttQoS; retain: boolean };
  }> = [];
  public ended = false;
  public failNextPublish = false;
  public subscribeCalls = 0;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  public on(
    event: Parameters<MqttBridgeClient["on"]>[0],
    listener: (...args: unknown[]) => void,
  ): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  public subscribeAsync(subscriptions: Record<string, { qos: MqttQoS }>): Promise<void> {
    this.subscribeCalls += 1;
    this.subscriptions = subscriptions;
    return Promise.resolve();
  }

  public publishAsync(
    topic: string,
    payload: string | Buffer,
    options: { qos: MqttQoS; retain: boolean },
  ): Promise<void> {
    if (this.failNextPublish) {
      this.failNextPublish = false;
      return Promise.reject(new Error("publish failed"));
    }
    this.published.push({ topic, payload, options });
    return Promise.resolve();
  }

  public endAsync(): Promise<void> {
    this.ended = true;
    return Promise.resolve();
  }

  public emitMessage(topic: string, payload: string, packet: { retain?: boolean } = {}): void {
    for (const listener of this.listeners.get("message") ?? []) {
      listener(topic, Buffer.from(payload), packet);
    }
  }

  public emit(event: "connect" | "reconnect"): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }
}

describe("mqtt adapter", () => {
  it("closes a failed subscription and allows a fresh concurrent start", async () => {
    const first = new FakeMqttClient();
    const second = new FakeMqttClient();
    jest.spyOn(first, "subscribeAsync").mockRejectedValueOnce(new Error("denied"));
    const end = jest.spyOn(first, "endAsync");
    const factory = jest.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
    const adapter = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://localhost",
      clientFactory: factory,
    });
    try {
      await expect(adapter.start()).rejects.toThrow("denied");
      expect(end).toHaveBeenCalledTimes(1);
      await Promise.all([adapter.start(), adapter.start()]);
      expect(factory).toHaveBeenCalledTimes(2);
    } finally {
      await adapter.stop();
    }
  });

  it("builds the MQTT subscription map for enabled Homie versions", () => {
    expect(
      buildHomieMqttSubscriptions({
        homieDomain: "building/homie",
        legacyRoot: "legacy/homie",
        enabledVersions: [5],
      }),
    ).toEqual({
      "building/homie/5/+/#": { qos: 1 },
    });
    expect(
      buildHomieMqttSubscriptions({
        homieDomain: "building/homie",
        enabledVersions: [5],
        includeAttributeDiagnostics: false,
      }),
    ).toEqual({
      "building/homie/5/+/$description": { qos: 1 },
      "building/homie/5/+/$state": { qos: 1 },
    });
  });

  it("subscribes and republishes generated Home Assistant discovery messages", async () => {
    const fakeClient = new FakeMqttClient();
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(fakeClient),
    });

    await bridge.start();
    fakeClient.emitMessage("homie/5/kitchen/$description", buildDescription(), { retain: true });
    await bridge.flush();

    expect(fakeClient.subscriptions).toEqual({
      "homie/#": { qos: 1 },
    });
    expect(fakeClient.published).toEqual([
      expect.objectContaining({
        topic: "homeassistant/device/homie_homie_5_kitchen/config",
        options: { qos: 1, retain: true },
      }),
      expect.objectContaining({
        topic: "homeassistant/sensor/homie_homie_5_kitchen_homie_state/config",
        options: { qos: 1, retain: true },
      }),
    ]);

    await bridge.stop();
    expect(fakeClient.ended).toBe(true);
  });

  it("finishes accepted discovery before closing and ignores new messages until restart", async () => {
    const first = new FakeMqttClient();
    const second = new FakeMqttClient();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publish = jest.spyOn(first, "publishAsync").mockReturnValueOnce(gate);
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: jest.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
    });
    try {
      await bridge.start();
      first.emitMessage("homie/5/kitchen/$description", buildDescription());
      const stopping = bridge.stop();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(publish).toHaveBeenCalledTimes(1);
      expect(first.ended).toBe(false);
      first.emitMessage("homie/5/office/$description", buildDescription());
      first.emit("reconnect");
      first.emit("connect");
      release();
      await stopping;
      await bridge.flush();
      expect(first.ended).toBe(true);
      expect(publish).toHaveBeenCalledTimes(2);
      expect(bridge.getMetrics()).toMatchObject({ messagesReceived: 1, commits: 1, reconnects: 0 });

      await bridge.start();
      first.emitMessage("homie/5/ignored/$description", buildDescription());
      second.emitMessage("homie/5/office/$description", buildDescription());
      second.emitMessage("homie/5/kitchen/$description", buildDescription());
      await bridge.flush();
      expect(second.published).toHaveLength(4);
      expect(second.published.slice(0, 2).every((m) => m.topic.includes("kitchen"))).toBe(true);
      expect(bridge.getMetrics()).toMatchObject({ messagesReceived: 3, reseedPublished: 2 });
    } finally {
      release();
      await bridge.stop();
    }
  });

  it("is safe to start and stop idempotently", async () => {
    const fakeClient = new FakeMqttClient();
    let factoryCalls = 0;
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      subscriptionQos: 2,
      enabledVersions: [5],
      clientFactory: () => {
        factoryCalls += 1;
        return Promise.resolve(fakeClient);
      },
    });

    await bridge.stop();
    await bridge.start();
    await bridge.start();
    await bridge.stop();
    await bridge.stop();

    expect(factoryCalls).toBe(1);
    expect(fakeClient.subscribeCalls).toBe(1);
    expect(fakeClient.subscriptions).toEqual({
      "homie/5/+/#": { qos: 2 },
    });
    expect(fakeClient.ended).toBe(true);
  });

  it("emits parser warnings, generation logs and publish debug logs through the logger", async () => {
    const fakeClient = new FakeMqttClient();
    const warnings: string[] = [];
    const infos: string[] = [];
    const debugs: string[] = [];
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(fakeClient),
      logger: {
        warn: (message) => warnings.push(message),
        info: (message) => infos.push(message),
        debug: (message) => debugs.push(message),
      },
    });

    await bridge.start();
    fakeClient.emitMessage("other/topic", "ignored");
    fakeClient.emitMessage("homie/5/kitchen/$description", buildDescription(), { retain: true });
    await bridge.flush();

    expect(warnings).toEqual(["Ignored non-Homie topic 'other/topic'."]);
    expect(infos).toEqual(
      expect.arrayContaining([
        "Subscribed to 1 Homie MQTT topic pattern(s).",
        "Generated Home Assistant discovery for 'kitchen'.",
      ]),
    );
    expect(debugs).toEqual([
      "Published discovery message to 'homeassistant/device/homie_homie_5_kitchen/config'.",
      "Published discovery message to 'homeassistant/sensor/homie_homie_5_kitchen_homie_state/config'.",
    ]);

    await bridge.stop();
  });

  it("logs publish failures and continues processing later MQTT messages", async () => {
    const fakeClient = new FakeMqttClient();
    const errors: string[] = [];
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(fakeClient),
      logger: {
        error: (message) => errors.push(message),
      },
    });

    await bridge.start();
    fakeClient.failNextPublish = true;
    fakeClient.emitMessage("homie/5/kitchen/$description", buildDescription(), { retain: true });
    await bridge.flush();

    fakeClient.emitMessage(
      "homie/5/living-room/$description",
      JSON.stringify({
        homie: "5.0",
        version: 1,
        nodes: {
          relay: {
            properties: {
              state: {
                datatype: "boolean",
                settable: true,
              },
            },
          },
        },
      }),
      { retain: true },
    );
    await bridge.flush();

    expect(errors).toEqual([
      "Failed to process MQTT message 'homie/5/kitchen/$description': publish failed",
    ]);
    expect(fakeClient.published).toEqual([
      expect.objectContaining({
        topic: "homeassistant/device/homie_homie_5_living_room/config",
      }),
      expect.objectContaining({
        topic: "homeassistant/sensor/homie_homie_5_living_room_homie_state/config",
      }),
    ]);

    await bridge.stop();
  });

  it("reseeds stable discovery once after a successful reconnect", async () => {
    const fakeClient = new FakeMqttClient();
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(fakeClient),
    });

    await bridge.start();
    fakeClient.emitMessage("homie/5/kitchen/$description", buildDescription(), { retain: true });
    await bridge.flush();
    fakeClient.emitMessage(
      "homie/5/kitchen/$description",
      JSON.stringify({
        homie: "5.0",
        version: 2,
        name: "Kitchen Controller",
        nodes: {
          relay: {
            name: "Relay",
            properties: { state: { datatype: "boolean", settable: false } },
          },
        },
      }),
      { retain: true },
    );
    await bridge.flush();
    fakeClient.published = [];

    fakeClient.emit("reconnect");
    await bridge.flush();
    expect(fakeClient.published).toEqual([]);

    fakeClient.emit("connect");
    await bridge.flush();

    expect(fakeClient.subscribeCalls).toBe(1);
    expect(fakeClient.published).toHaveLength(2);
    expect(JSON.parse(String(fakeClient.published[0]?.payload))).toEqual(
      expect.objectContaining({
        components: expect.objectContaining({
          homie_homie_5_kitchen_relay_state: expect.objectContaining({
            platform: "binary_sensor",
            unique_id: "homie_homie_5_kitchen_relay_state",
          }),
        }),
      }),
    );
    expect(bridge.getMetrics()).toEqual(
      expect.objectContaining({ reconnects: 1, reseedCount: 1, reseedPublished: 2 }),
    );

    await bridge.stop();
  });
});

it("does not republish a retained description that arrived inside the first subscription", async () => {
  const client = new FakeMqttClient();
  const subscribe = client.subscribeAsync.bind(client);
  jest.spyOn(client, "subscribeAsync").mockImplementationOnce(async (subscriptions) => {
    client.emitMessage("homie/5/hall/$description", buildDescription(), { retain: true });
    return subscribe(subscriptions);
  });
  const bridge = new HomieHaDiscoveryMqttBridge({
    brokerUrl: "mqtt://example.invalid",
    clientFactory: () => Promise.resolve(client),
  });
  try {
    await bridge.start();
    await bridge.flush();
    expect(client.published).toHaveLength(2);
    expect(bridge.getMetrics().reseedPublished).toBe(0);
  } finally {
    await bridge.stop();
  }
});

it("fails before connecting with an invalid discovery prefix", () => {
  expect(
    () =>
      new HomieHaDiscoveryMqttBridge({
        brokerUrl: "mqtt://example.invalid",
        discoveryPrefix: "invalid/+",
      }),
  ).toThrow(/discovery prefix/i);
});

it("counts a rejected update once and reports all reasons as errors", async () => {
  const client = new FakeMqttClient();
  const error = jest.fn();
  const bridge = new HomieHaDiscoveryMqttBridge({
    brokerUrl: "mqtt://example.invalid",
    clientFactory: () => Promise.resolve(client),
    origin: { name: "", sw_version: "1", support_url: "https://example.invalid" },
    logger: { error },
  });
  await bridge.start();
  try {
    client.emitMessage("homie/5/kitchen/$description", buildDescription());
    await bridge.flush();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("origin.name"));
    expect(bridge.getMetrics()).toMatchObject({ validationFailures: 1, commits: 0 });
    expect(client.published).toHaveLength(0);
  } finally {
    await bridge.stop();
  }
});

it.each([0, 1])(
  "withdraws just the %i confirmed initial publications after a failure",
  async (confirmed) => {
    const client = new FakeMqttClient();
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(client),
    });
    await bridge.start();
    try {
      client.emitMessage("homie/5/hall/$description", buildDescription());
      await bridge.flush();
      const hall = client.published.splice(0);
      const publish = client.publishAsync.bind(client);
      const spy = jest.spyOn(client, "publishAsync");
      if (confirmed) spy.mockImplementationOnce(publish);
      spy.mockRejectedValueOnce(new Error("lost connection"));
      const topic = "homie/5/kitchen/$description";
      client.emitMessage(topic, buildDescription());
      await bridge.flush();
      const partial = client.published.splice(0);
      expect(partial).toHaveLength(confirmed);
      if (confirmed) client.failNextPublish = true;
      client.emitMessage(topic, "", { retain: true });
      client.emit("connect");
      await bridge.flush();
      expect(client.published).toEqual([
        ...partial.map((message) => ({ ...message, payload: "" })),
        ...hall,
      ]);
      client.published = [];
      client.emit("connect");
      await bridge.flush();
      expect(client.published).toEqual(hall);
    } finally {
      await bridge.stop();
    }
  },
);

it("retries a partially published update and reseeds only committed devices", async () => {
  const client = new FakeMqttClient();
  const bridge = new HomieHaDiscoveryMqttBridge({
    brokerUrl: "mqtt://example.invalid",
    clientFactory: () => Promise.resolve(client),
  });
  const topic = "homie/5/kitchen/$description";
  const publish = client.publishAsync.bind(client);
  jest
    .spyOn(client, "publishAsync")
    .mockImplementationOnce(publish)
    .mockRejectedValueOnce(new Error("second publish failed"));
  await bridge.start();
  try {
    client.emitMessage(topic, buildDescription());
    await bridge.flush();
    expect(client.published).toHaveLength(1);
    expect(bridge.getMetrics()).toMatchObject({ commits: 0, discards: 1 });
    client.emit("reconnect");
    client.emit("connect");
    await bridge.flush();
    expect(client.published).toHaveLength(1);
    client.emitMessage(topic, buildDescription());
    await bridge.flush();
    expect(bridge.getMetrics().commits).toBe(1);
    client.emitMessage(topic, "");
    await bridge.flush();
    expect(client.published.slice(-2).map((m) => m.payload)).toEqual(["", ""]);
    expect(bridge.getMetrics().commits).toBe(2);
    client.emit("reconnect");
    client.emit("connect");
    await bridge.flush();
    expect(bridge.getMetrics().reseedPublished).toBe(0);
  } finally {
    await bridge.stop();
  }
});

it.each(["$state", "$description"])(
  "finishes the retained %s deletion before replaying unaffected devices",
  async (attribute) => {
    const client = new FakeMqttClient();
    const bridge = new HomieHaDiscoveryMqttBridge({
      brokerUrl: "mqtt://example.invalid",
      clientFactory: () => Promise.resolve(client),
    });
    await bridge.start();
    try {
      for (const id of ["kitchen", "hall"])
        client.emitMessage(`homie/5/${id}/$description`, buildDescription());
      await bridge.flush();
      const kitchen = client.published.slice(0, 2).map((entry) => entry.topic);
      const hall = client.published.slice(2);
      const publish = client.publishAsync.bind(client);
      jest
        .spyOn(client, "publishAsync")
        .mockImplementationOnce(publish)
        .mockRejectedValueOnce(new Error("second deletion failed"));
      client.published = [];
      client.emitMessage("homie/5/kitchen/" + attribute, "", { retain: true });
      await bridge.flush();
      expect(client.published.map((entry) => entry.payload)).toEqual([""]);
      client.published = [];
      client.failNextPublish = true;
      client.emit("connect");
      await bridge.flush();
      expect(client.published).toEqual(hall);
      client.published = [];
      client.emit("connect");
      await bridge.flush();
      expect(client.published.slice(0, 2).map((entry) => entry.topic)).toEqual(kitchen);
      expect(client.published.slice(0, 2).map((entry) => entry.payload)).toEqual(["", ""]);
      expect(client.published.slice(2)).toEqual(hall);
      expect(bridge.getMetrics()).toMatchObject({ commits: 3, discards: 2, publishFailures: 2 });
      client.published = [];
      client.emit("connect");
      await bridge.flush();
      expect(client.published).toEqual(hall);
    } finally {
      await bridge.stop();
    }
  },
);

it("retries a failed removal when the same adapter is stopped and restarted", async () => {
  const first = new FakeMqttClient();
  const second = new FakeMqttClient();
  const bridge = new HomieHaDiscoveryMqttBridge({
    brokerUrl: "mqtt://example.invalid",
    clientFactory: jest.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
  });
  const topic = "homie/5/office/$description";
  try {
    await bridge.start();
    first.emitMessage(topic, buildDescription());
    await bridge.flush();
    first.failNextPublish = true;
    first.emitMessage(topic, "");
    await bridge.stop();
    await bridge.start();
    await bridge.flush();
    expect(second.published.map((entry) => entry.payload)).toEqual(["", ""]);
    expect(bridge.getMetrics()).toMatchObject({ commits: 2, discards: 1 });
  } finally {
    await bridge.stop();
  }
});

it("commits legacy metadata and tombstones under a numeric root", async () => {
  const fakeClient = new FakeMqttClient();
  const bridge = new HomieHaDiscoveryMqttBridge({
    brokerUrl: "mqtt://example.invalid",
    clientFactory: () => Promise.resolve(fakeClient),
    enabledVersions: [4],
    legacyRoot: "homie/5",
  });
  await bridge.start();
  try {
    for (const [suffix, payload] of [
      ["$nodes", "relay"],
      ["relay/$properties", "power"],
      ["relay/power/$datatype", "boolean"],
      ["$homie", "4.0.0"],
    ]) {
      fakeClient.emitMessage("homie/5/desk/" + suffix, payload, { retain: true });
    }
    await bridge.flush();
    const original = fakeClient.published.slice();
    expect(bridge.getMetrics().commits).toBe(1);
    expect(original.length).toBeGreaterThan(0);
    fakeClient.emitMessage("homie/5/desk/$state", "", { retain: true });
    await bridge.flush();
    expect(fakeClient.published.slice(original.length)).toEqual(
      original.map((message) => ({ ...message, payload: "" })),
    );
  } finally {
    await bridge.stop();
  }
});
