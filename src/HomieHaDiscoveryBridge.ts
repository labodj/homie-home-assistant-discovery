import {
  buildDiscoveryMessages,
  cleanupTopics,
  restoreDiscoveryMessages,
  validateDiscoveryMessage,
  resolveDiscoveryOptions,
  withRemovals,
} from "./ha-discovery";
import { LegacyHomieCollector } from "./legacy-collector";
import { parseHomieV5Description } from "./homie-v5";
import { parseHomieTopic } from "./topic";
import type {
  DiscoveryMessage,
  HomieDatatype,
  HomeAssistantPlatform,
  HomieHaDiscoveryOptions,
  HomieMajorVersion,
  IngestResult,
  MqttMessageInput,
  NormalizedHomieDevice,
  NormalizedHomieProperty,
} from "./types";
import { HOMIE_ID_PATTERN, HOMIE_V5_ID_PATTERN, payloadToString, toObjectIdSegment } from "./utils";

type ComponentPlatforms = Record<string, HomeAssistantPlatform>;

interface DevicePublicationState {
  deviceId: string;
  topics: string[];
  lastComponentPlatforms: ComponentPlatforms;
  lastSignature: string;
}

interface PendingPublication {
  nextState?: DevicePublicationState;
}

interface V5DeviceState {
  description?: NormalizedHomieDevice;
  descriptionPayload?: string;
  attributes: Map<string, NormalizedHomieProperty>;
  deviceMetadata: Partial<Pick<NormalizedHomieDevice, "firmwareName" | "mac" | "swVersion">>;
}

const ACRONYMS: Record<string, string> = {
  fw: "Firmware",
  ip: "IP",
  mac: "MAC",
  mqtt: "MQTT",
  ota: "OTA",
  wifi: "WiFi",
};

const DIAGNOSTIC_TOKENS = [
  "implementation",
  "description",
  "disconnect",
  "inbound",
  "outbound",
  "enabled",
  "dropped",
  "version",
  "signal",
  "status",
  "reason",
  "config",
  "uptime",
  "local",
  "stats",
  "depth",
  "heap",
  "free",
  "name",
  "wifi",
  "mqtt",
  "mac",
  "ota",
  "ack",
  "max",
  "fw",
  "ip",
] as const;

const splitDiagnosticSegment = (segment: string): string[] => {
  const normalized = toObjectIdSegment(segment.replace(/^\$/, "")).replace(/_/g, "-");
  const explicitParts = normalized.split("-").filter((part) => part.length > 0);
  return explicitParts.flatMap((part) => {
    const tokens: string[] = [];
    let remaining = part;
    while (remaining.length > 0) {
      const match = DIAGNOSTIC_TOKENS.find((token) => remaining.startsWith(token));
      if (!match) {
        tokens.push(remaining);
        break;
      }
      tokens.push(match);
      remaining = remaining.slice(match.length);
    }
    return tokens;
  });
};

const toDiagnosticTokens = (suffix: string[]): string[] =>
  suffix.flatMap(splitDiagnosticSegment).filter((segment) => segment.length > 0);

const toDiagnosticName = (tokens: string[]): string =>
  tokens
    .map(
      (segment) => ACRONYMS[segment.toLowerCase()] ?? segment[0].toUpperCase() + segment.slice(1),
    )
    .join(" ");

const inferAttributeDatatype = (payload: string): HomieDatatype => {
  const trimmed = payload.trim();
  if (trimmed === "true" || trimmed === "false") {
    return "boolean";
  }
  if (/^-?\d+$/.test(trimmed)) {
    return "integer";
  }
  if (trimmed.length > 0 && Number.isFinite(Number(trimmed))) {
    return "float";
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null) {
      return "json";
    }
  } catch {
    // Non-JSON payloads are valid string attributes.
  }

  return "string";
};

// These v5 core topics drive lifecycle, discovery, logging or alert behavior.
// Publishing them as generic diagnostics would create noisy or misleading HA entities.
const V5_OPERATIONAL_DEVICE_ATTRIBUTES = new Set(["$alert", "$description", "$log", "$state"]);
const V5_COLLECTION_DEVICE_ATTRIBUTES = new Set(["$stats"]);

const isV5ImplementationCommandTopic = (suffix: string[]): boolean =>
  suffix[0] === "$implementation" &&
  ((suffix.length === 2 && suffix[1] === "reset") ||
    (suffix[1] === "ota" && suffix[2] === "firmware"));

const isV5AttributeDiagnosticTopic = (suffix: string[]): boolean =>
  suffix.length > 0 &&
  suffix[0].startsWith("$") &&
  !V5_OPERATIONAL_DEVICE_ATTRIBUTES.has(suffix[0]) &&
  !(suffix.length === 1 && V5_COLLECTION_DEVICE_ATTRIBUTES.has(suffix[0])) &&
  !isV5ImplementationCommandTopic(suffix) &&
  suffix.at(-1) !== "set";

const V5_DEVICE_METADATA_KEYS: Record<
  string,
  keyof Pick<NormalizedHomieDevice, "firmwareName" | "mac" | "swVersion">
> = {
  "$fw/name": "firmwareName",
  "$fw/version": "swVersion",
  $mac: "mac",
};

const KNOWN_DIAGNOSTIC_METADATA: Record<
  string,
  Partial<
    Pick<
      NormalizedHomieProperty,
      | "datatype"
      | "deviceClass"
      | "icon"
      | "objectId"
      | "propertyName"
      | "stateClass"
      | "unit"
      | "valueTemplate"
    >
  >
> = {
  $mac: { propertyName: "MAC Address", objectId: "mac_address", icon: "mdi:ethernet" },
  $localip: { propertyName: "Local IP", objectId: "local_ip", icon: "mdi:ip-network" },
  $homie: { propertyName: "Homie Version", objectId: "homie_version", icon: "mdi:tag" },
  "$fw/version": {
    propertyName: "Firmware Version",
    objectId: "firmware_version",
    icon: "mdi:cellphone-arrow-down",
  },
  "$fw/name": { propertyName: "Firmware Name", objectId: "firmware_name", icon: "mdi:label" },
  "$fw/checksum": {
    propertyName: "Firmware Checksum",
    objectId: "firmware_checksum",
    icon: "mdi:shield-check-outline",
  },
  "$stats/uptime": {
    propertyName: "Uptime",
    objectId: "uptime",
    icon: "mdi:timer-sand",
    deviceClass: "duration",
    unit: "s",
    stateClass: "measurement",
  },
  "$stats/uptimewifi": {
    propertyName: "WiFi Uptime",
    objectId: "wifi_uptime",
    icon: "mdi:wifi",
    deviceClass: "duration",
    unit: "s",
    stateClass: "measurement",
  },
  "$stats/uptimemqtt": {
    propertyName: "MQTT Uptime",
    objectId: "mqtt_uptime",
    icon: "mdi:lan-connect",
    deviceClass: "duration",
    unit: "s",
    stateClass: "measurement",
  },
  "$stats/signal": {
    propertyName: "Signal Strength",
    objectId: "signal_strength",
    icon: "mdi:wifi",
    unit: "%",
    stateClass: "measurement",
  },
  "$stats/freeheap": {
    propertyName: "Free Heap",
    objectId: "free_heap",
    icon: "mdi:memory",
    deviceClass: "data_size",
    unit: "B",
    stateClass: "measurement",
  },
  "$stats/interval": {
    propertyName: "Stats Interval",
    objectId: "stats_interval",
    icon: "mdi:timer-sync-outline",
    unit: "s",
  },
  "$stats/mqttinbounddropped": {
    propertyName: "MQTT Inbound Dropped Since Boot",
    objectId: "mqtt_inbound_dropped",
    icon: "mdi:message-alert-outline",
    stateClass: "total_increasing",
  },
  "$stats/mqttackdropped": {
    propertyName: "MQTT Ack Dropped Since Boot",
    objectId: "mqtt_ack_dropped",
    icon: "mdi:publish-off",
    stateClass: "total_increasing",
  },
  "$stats/mqttinboundmaxdepth": {
    propertyName: "MQTT Inbound Max Queue Depth",
    objectId: "mqtt_inbound_max_depth",
    icon: "mdi:counter",
    stateClass: "measurement",
  },
  "$stats/mqttackmaxdepth": {
    propertyName: "MQTT Ack Max Queue Depth",
    objectId: "mqtt_ack_max_depth",
    icon: "mdi:counter",
    stateClass: "measurement",
  },
  $implementation: { propertyName: "Implementation", icon: "mdi:code-braces" },
  "$implementation/version": { propertyName: "Implementation Version", icon: "mdi:tag-outline" },
  "$implementation/reset/reason": {
    propertyName: "Reset Reason",
    objectId: "reset_reason",
    icon: "mdi:restart-alert",
  },
  "$implementation/wifi/last_disconnect_reason": {
    propertyName: "WiFi Last Disconnect Reason",
    objectId: "wifi_last_disconnect_reason",
    icon: "mdi:wifi-alert",
  },
  "$implementation/mqtt/last_disconnect_reason": {
    propertyName: "MQTT Last Disconnect Reason",
    objectId: "mqtt_last_disconnect_reason",
    icon: "mdi:lan-disconnect",
  },
  "$implementation/config": {
    propertyName: "Implementation Config",
    icon: "mdi:code-json",
    valueTemplate: "{{ 'configured' }}",
  },
  "$implementation/ota/status": {
    // A code such as "200" can be followed by progress such as "206 120/600".
    datatype: "string",
    propertyName: "OTA Status",
    objectId: "ota_status",
    icon: "mdi:update",
  },
  "$implementation/ota/enabled": {
    propertyName: "OTA Enabled",
    objectId: "ota_enabled",
    icon: "mdi:update",
  },
};

const getKnownDiagnosticMetadata = (
  key: string,
  stateTopic: string,
): Partial<NormalizedHomieProperty> => {
  const metadata: Partial<NormalizedHomieProperty> = {
    ...(KNOWN_DIAGNOSTIC_METADATA[key] ?? {}),
  };
  if (key === "$implementation/config") {
    metadata.jsonAttributesTopic = stateTopic;
  }
  return metadata;
};

const buildV5DescriptionDiagnostics = (
  device: NormalizedHomieDevice,
): NormalizedHomieProperty[] => {
  const stateTopic = `${device.baseTopic}/$description`;
  const base = {
    deviceId: device.deviceId,
    nodeId: "diagnostics",
    majorVersion: 5 as const,
    baseTopic: device.baseTopic,
    stateTopic,
    commandTopic: `${stateTopic}/set`,
    settable: false,
    retained: true,
    entityCategory: "diagnostic" as const,
  };
  const diagnostics: NormalizedHomieProperty[] = [];

  diagnostics.push({
    ...base,
    propertyId: "description-homie",
    objectId: "homie_version",
    propertyName: "Homie Version",
    datatype: "string",
    icon: "mdi:tag",
    valueTemplate: "{{ value_json.homie }}",
  });

  if (device.version !== undefined) {
    diagnostics.push({
      ...base,
      propertyId: "description-version",
      objectId: "homie_description_version",
      propertyName: "Homie Description Version",
      datatype: "integer",
      icon: "mdi:file-document-refresh-outline",
      valueTemplate: "{{ value_json.version }}",
    });
  }

  diagnostics.push({
    ...base,
    propertyId: "description-extensions",
    objectId: "homie_extensions",
    propertyName: "Homie Extensions",
    datatype: "string",
    icon: "mdi:puzzle",
    valueTemplate: "{{ value_json.extensions | default([]) | join(',') }}",
  });

  return diagnostics;
};

export class HomieHaDiscoveryBridge {
  private readonly options: ReturnType<typeof resolveDiscoveryOptions>;
  private readonly homieDomain: string;
  private readonly legacyRoot: string;
  private readonly enabledVersions: ReadonlySet<HomieMajorVersion>;
  private readonly legacyCollector = new LegacyHomieCollector();
  private readonly publicationState = new Map<string, DevicePublicationState>();
  private readonly pendingPublications = new Map<string, PendingPublication>();
  // A broker can retain the first message of a batch. Keep enough information
  // to undo those components without treating a partial payload as committed.
  private readonly partial = new Map<
    string,
    {
      deviceId: string;
      topics: Map<string, ComponentPlatforms | undefined>;
    }
  >();
  // A discarded delete may have cleared only part of a retained batch. Keep
  // its intent separate from committed data until all tombstones are confirmed.
  private readonly withdrawals = new Set<string>();
  private readonly retries = new Set<string>();
  private readonly v5Devices = new Map<string, V5DeviceState>();

  public constructor(options: HomieHaDiscoveryOptions = {}) {
    this.options = resolveDiscoveryOptions(options);
    this.homieDomain = options.homieDomain ?? "homie";
    this.legacyRoot = options.legacyRoot ?? "homie";
    this.enabledVersions = new Set(options.enabledVersions ?? [3, 4, 5]);
  }

  public commit(baseTopic?: string): number {
    const targets =
      baseTopic === undefined ? Array.from(this.pendingPublications.keys()) : [baseTopic];
    let committed = 0;

    for (const topic of targets) {
      const pending = this.pendingPublications.get(topic);
      if (!pending) {
        continue;
      }

      if (pending.nextState) {
        this.publicationState.set(topic, pending.nextState);
      } else {
        this.publicationState.delete(topic);
      }

      this.withdrawals.delete(topic);
      this.partial.delete(topic);
      this.retries.delete(topic);
      this.pendingPublications.delete(topic);
      committed += 1;
    }

    return committed;
  }

  /** Manual publishers can report the topics acknowledged before a batch failed. */
  public discard(baseTopic?: string, publishedTopics: readonly string[] = []): number {
    const targets =
      baseTopic === undefined ? Array.from(this.pendingPublications.keys()) : [baseTopic];
    let discarded = 0;
    for (const topic of targets) {
      const pending = this.pendingPublications.get(topic);
      if (pending) {
        if (publishedTopics.length && pending.nextState) {
          const { deviceId, topics: allowed, lastComponentPlatforms } = pending.nextState;
          const topics =
            this.partial.get(topic)?.topics ?? new Map<string, ComponentPlatforms | undefined>();
          // Only a validated publication can authorize a later retained delete.
          for (const destination of allowed) {
            if (publishedTopics.includes(destination)) {
              topics.set(
                destination,
                destination === allowed[0] ? lastComponentPlatforms : undefined,
              );
            }
          }
          if (topics.size) this.partial.set(topic, { deviceId, topics });
        }
        this.pendingPublications.delete(topic);
        this.retries.add(topic);
        discarded += 1;
      }
    }
    return discarded;
  }

  /** Stage previously discarded removals for manual publishers, one batch per device. */
  public retryCleanups(): Array<{ baseTopic: string; messages: DiscoveryMessage[] }> {
    const batches = [];
    for (const baseTopic of this.withdrawals) {
      if (!this.pendingPublications.has(baseTopic)) {
        const messages = this.withdrawDiscovery(baseTopic);
        if (messages.length) batches.push({ baseTopic, messages });
      }
    }
    return batches;
  }

  private isConfirmed(base: string): boolean {
    return (
      this.publicationState.has(base) &&
      !this.pendingPublications.has(base) &&
      !this.withdrawals.has(base) &&
      !this.retries.has(base)
    );
  }

  public reseed(): DiscoveryMessage[] {
    return Array.from(this.publicationState).flatMap(([base, state]) => {
      if (this.withdrawals.has(base)) return [];
      return [
        ...this.obsoleteTopics(base, state.topics),
        ...restoreDiscoveryMessages(
          state.lastSignature,
          this.partial.get(base)?.topics.get(state.topics[0]),
          state.lastComponentPlatforms,
        ),
      ];
    });
  }

  /**
   * Process one MQTT metadata message and return Home Assistant discovery
   * messages that the caller should publish. The bridge is intentionally
   * stateful so it can emit component-removal transitions for retained MQTT
   * metadata changes instead of leaving stale Home Assistant entities behind.
   */
  public ingest(input: MqttMessageInput): IngestResult {
    const warnings: string[] = [];
    const logs: string[] = [];
    const messages: DiscoveryMessage[] = [];
    const result: IngestResult = { messages, warnings, logs };
    const topic = input.topic.trim();
    const parsedTopic = parseHomieTopic(topic, {
      homieDomain: this.homieDomain,
      legacyRoot: this.legacyRoot,
      enableV5: this.enabledVersions.has(5),
    });

    if (!parsedTopic) {
      return { messages, warnings: [`Ignored non-Homie topic '${input.topic}'.`], logs };
    }

    const validId = parsedTopic.kind === "v5" ? HOMIE_V5_ID_PATTERN : HOMIE_ID_PATTERN;
    if (!validId.test(parsedTopic.deviceId)) {
      return {
        messages,
        warnings: [`Ignored Homie device '${parsedTopic.deviceId}' because id is invalid.`],
        logs,
      };
    }

    if (parsedTopic.kind === "legacy") {
      const { suffix } = parsedTopic;
      // Manual publishers can retry a discarded batch on the next value. Commands
      // never trigger discovery, and $fw and $stats are device metadata.
      if (suffix.length === 3 && !suffix[2].startsWith("$")) return result;
      if (!this.retries.has(parsedTopic.baseTopic)) {
        if (suffix.length === 2 && !suffix[0].startsWith("$") && !suffix[1].startsWith("$"))
          return result;
        if (input.payload.length > 0) {
          if (suffix.length === 1 && suffix[0] === "$state") return result;
          if (
            suffix.length === 2 &&
            suffix[0] === "$stats" &&
            this.legacyCollector.hasStat(parsedTopic.baseTopic, suffix[1])
          )
            return result;
        }
      }
    }

    const payload = payloadToString(input.payload);

    if (parsedTopic.kind === "unsupported-version") {
      return {
        messages,
        warnings: [
          `Ignored Homie topic '${topic}' because Homie major version ${parsedTopic.majorVersion} is not supported.`,
        ],
        logs,
      };
    }

    if (parsedTopic.suffix.length === 1 && parsedTopic.suffix[0] === "$state" && payload === "") {
      messages.push(...this.cleanupDevice(parsedTopic.baseTopic, parsedTopic.deviceId, logs));
      return result;
    }

    if (
      parsedTopic.kind === "v5" &&
      parsedTopic.suffix.length === 1 &&
      parsedTopic.suffix[0] === "$description"
    ) {
      if (payload === "") {
        messages.push(...this.cleanupDevice(parsedTopic.baseTopic, parsedTopic.deviceId, logs));
        return result;
      }

      if (!this.enabledVersions.has(5)) {
        return result;
      }

      // A retained description is often replayed on reconnect. A matching
      // payload is final only after the publisher has confirmed the batch.
      const base = parsedTopic.baseTopic;
      if (this.v5Devices.get(base)?.descriptionPayload === payload && this.isConfirmed(base)) {
        return result;
      }

      const parsedDescription = parseHomieV5Description(
        parsedTopic.deviceId,
        parsedTopic.baseTopic,
        payload,
      );
      warnings.push(...parsedDescription.warnings);
      if (!parsedDescription.ok) {
        // A valid v5 document with zero usable properties is authoritative: if HA discovery
        // was already published, retained configs must be removed instead of left stale.
        if (parsedDescription.shouldCleanup) {
          messages.push(...this.cleanupDevice(parsedTopic.baseTopic, parsedTopic.deviceId, logs));
        }
        return result;
      }

      const v5State = this.getOrCreateV5State(parsedTopic.baseTopic);
      v5State.description = parsedDescription.device;
      if (this.options.includeAttributeDiagnostics) {
        this.updateV5Attribute(
          parsedTopic.baseTopic,
          parsedDescription.device.deviceId,
          parsedTopic.suffix,
          payload,
        );
      }
      messages.push(...this.publishV5Device(base, result));
      // Descriptions with warnings must still report them when replayed.
      v5State.descriptionPayload = warnings.length || result.validationErrors ? undefined : payload;
      return result;
    }

    if (parsedTopic.kind === "v5" && isV5ImplementationCommandTopic(parsedTopic.suffix)) {
      return result;
    }

    if (
      parsedTopic.kind === "v5" &&
      this.enabledVersions.has(5) &&
      this.options.includeAttributeDiagnostics &&
      isV5AttributeDiagnosticTopic(parsedTopic.suffix)
    ) {
      const changed = this.updateV5Attribute(
        parsedTopic.baseTopic,
        parsedTopic.deviceId,
        parsedTopic.suffix,
        payload,
      );
      if (changed || this.retries.has(parsedTopic.baseTopic)) {
        messages.push(...this.publishV5Device(parsedTopic.baseTopic, result));
      }
      return result;
    }

    if (parsedTopic.kind === "legacy") {
      const base = parsedTopic.baseTopic;
      if (
        this.isConfirmed(base) &&
        this.legacyCollector.matchesMetadata(base, parsedTopic.suffix, payload)
      )
        return result;
      const legacyUpdate = this.legacyCollector.update(
        parsedTopic.baseTopic,
        parsedTopic.deviceId,
        parsedTopic.suffix,
        payload,
      );
      warnings.push(...legacyUpdate.warnings);
      if (legacyUpdate.device && this.enabledVersions.has(legacyUpdate.device.majorVersion)) {
        messages.push(...this.publishDevice(legacyUpdate.device, result));
      } else {
        // Legacy fields arrive independently. Keep the other fields through a tombstone
        // or version change so the device can recover when that field is restored.
        messages.push(...this.withdrawDiscovery(parsedTopic.baseTopic));
        if (messages.length)
          logs.push(`Removed Home Assistant discovery for '${parsedTopic.deviceId}'.`);
      }
    }

    return result;
  }

  /** Forget a single device and return retained cleanup messages when needed. */
  public removeDevice(baseTopic: string, deviceId: string): DiscoveryMessage[] {
    const published = this.publicationState.get(baseTopic) ?? this.partial.get(baseTopic);
    if (published && published.deviceId !== deviceId) return [];
    this.legacyCollector.removeDevice(baseTopic);
    this.v5Devices.delete(baseTopic);
    return this.withdrawDiscovery(baseTopic);
  }

  // A custom object ID may change when a legacy device switches Homie versions.
  // Use the actual topics reached by this process, including partial batches.
  private obsoleteTopics(baseTopic: string, keep: string[] = []): DiscoveryMessage[] {
    const topics = new Set(this.publicationState.get(baseTopic)?.topics);
    for (const topic of this.partial.get(baseTopic)?.topics.keys() ?? []) topics.add(topic);
    for (const topic of keep) topics.delete(topic);
    return cleanupTopics(topics);
  }

  private withdrawDiscovery(baseTopic: string): DiscoveryMessage[] {
    this.pendingPublications.delete(baseTopic);
    this.retries.delete(baseTopic);
    const messages = this.obsoleteTopics(baseTopic);
    if (!messages.length) return [];

    if (this.options.autoApply) {
      this.publicationState.delete(baseTopic);
    } else {
      this.withdrawals.add(baseTopic);
      this.pendingPublications.set(baseTopic, { nextState: undefined });
    }

    return messages;
  }

  /** Clear all remembered devices and return retained cleanup messages. */
  public reset(): DiscoveryMessage[] {
    this.legacyCollector.clear();
    this.v5Devices.clear();
    this.retries.clear();
    this.pendingPublications.clear();
    // In manual mode a reset is also a batch of retained removals. Each
    // device remains recoverable until the publisher confirms its cleanup.
    const topics = new Set([...this.publicationState.keys(), ...this.partial.keys()]);
    return [...topics].flatMap((topic) => this.withdrawDiscovery(topic));
  }

  private getOrCreateV5State(baseTopic: string): V5DeviceState {
    let state = this.v5Devices.get(baseTopic);
    if (!state) {
      state = {
        attributes: new Map<string, NormalizedHomieProperty>(),
        deviceMetadata: {},
      };
      this.v5Devices.set(baseTopic, state);
    }
    return state;
  }

  private updateV5Attribute(
    baseTopic: string,
    deviceId: string,
    suffix: string[],
    payload: string,
  ): boolean {
    if (!isV5AttributeDiagnosticTopic(suffix)) {
      return false;
    }

    const state = this.getOrCreateV5State(baseTopic);
    const key = suffix.join("/");
    const metadataKey = V5_DEVICE_METADATA_KEYS[key];
    if (payload === "") {
      const hadAttribute = state.attributes.delete(key);
      if (metadataKey) {
        delete state.deviceMetadata[metadataKey];
      }
      return hadAttribute;
    }

    const datatype = KNOWN_DIAGNOSTIC_METADATA[key]?.datatype ?? inferAttributeDatatype(payload);
    if (
      state.attributes.get(key)?.datatype === datatype &&
      (!metadataKey || state.deviceMetadata[metadataKey] === payload.trim())
    ) {
      return false;
    }
    if (metadataKey) {
      state.deviceMetadata[metadataKey] = payload.trim();
    }

    const tokens = toDiagnosticTokens(suffix);
    const stateTopic = `${baseTopic}/${key}`;
    state.attributes.set(key, {
      deviceId,
      nodeId: "diagnostics",
      propertyId: tokens.join("-"),
      objectId: tokens.join("_"),
      majorVersion: 5,
      baseTopic,
      stateTopic,
      commandTopic: `${stateTopic}/set`,
      datatype,
      settable: false,
      retained: true,
      entityCategory: "diagnostic",
      valueTemplate: datatype === "json" ? "{{ 'json' }}" : undefined,
      jsonAttributesTopic: datatype === "json" ? stateTopic : undefined,
      propertyName: toDiagnosticName(tokens),
      ...getKnownDiagnosticMetadata(key, stateTopic),
    });

    return true;
  }

  private publishV5Device(baseTopic: string, result: IngestResult): DiscoveryMessage[] {
    const state = this.v5Devices.get(baseTopic);
    if (!state?.description) {
      return [];
    }

    const attributes = [
      ...buildV5DescriptionDiagnostics(state.description),
      ...Array.from(state.attributes.values()),
    ].sort((left, right) => {
      const leftKey = `${left.nodeId}/${left.propertyId}`;
      const rightKey = `${right.nodeId}/${right.propertyId}`;
      return leftKey.localeCompare(rightKey);
    });

    return this.publishDevice(
      {
        ...state.description,
        ...state.deviceMetadata,
        properties: [...state.description.properties, ...attributes],
      },
      result,
    );
  }

  private publishDevice(device: NormalizedHomieDevice, result: IngestResult): DiscoveryMessage[] {
    const previous = this.publicationState.get(device.baseTopic);
    const built = buildDiscoveryMessages(device, this.options);

    // Even the same signature must repair a partial removal or failed restore.
    if (
      built.signature === previous?.lastSignature &&
      !this.withdrawals.has(device.baseTopic) &&
      !this.retries.has(device.baseTopic)
    ) {
      if (!this.options.autoApply) {
        this.pendingPublications.delete(device.baseTopic);
      }
      return [];
    }

    const topics = built.stableMessages.map((message) => message.topic);
    const committed =
      previous?.topics[0] === topics[0] ? previous.lastComponentPlatforms : undefined;
    const partial = this.partial.get(device.baseTopic)?.topics.get(topics[0]);
    const known = partial ? { ...committed, ...partial } : committed;
    const messages = [
      ...this.obsoleteTopics(device.baseTopic, topics),
      ...withRemovals(built.stableMessages, known, built.componentPlatforms),
    ];
    const nextState: DevicePublicationState = {
      deviceId: device.deviceId,
      topics,
      lastComponentPlatforms: built.componentPlatforms,
      lastSignature: built.signature,
    };
    const validationErrors = messages.flatMap((message) =>
      validateDiscoveryMessage(message).map(
        (error) =>
          `Invalid discovery message '${message.topic}' for '${device.baseTopic}': ${error}`,
      ),
    );
    if (validationErrors.length > 0) {
      result.validationErrors = validationErrors;
      this.pendingPublications.delete(device.baseTopic);
      return [];
    }

    this.withdrawals.delete(device.baseTopic);
    this.retries.delete(device.baseTopic);
    this.stagePublication(device.baseTopic, { nextState });

    result.logs.push(`Generated Home Assistant discovery for '${device.deviceId}'.`);
    return messages;
  }

  private stagePublication(baseTopic: string, candidate: PendingPublication): void {
    if (this.options.autoApply) {
      this.pendingPublications.delete(baseTopic);
      if (candidate.nextState) {
        this.publicationState.set(baseTopic, candidate.nextState);
      }
    } else {
      this.pendingPublications.set(baseTopic, candidate);
    }
  }

  private cleanupDevice(baseTopic: string, deviceId: string, logs: string[]): DiscoveryMessage[] {
    const cleanupMessages = this.removeDevice(baseTopic, deviceId);
    if (cleanupMessages.length > 0) {
      logs.push(`Removed Home Assistant discovery for '${deviceId}'.`);
    }
    return cleanupMessages;
  }
}
