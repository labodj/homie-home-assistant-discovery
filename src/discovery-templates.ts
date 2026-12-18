import type {
  HomeAssistantPlatform,
  NormalizedHomieDevice,
  NormalizedHomieProperty,
  PropertyDiscoveryOverride,
} from "./types";
import { toObjectIdSegment } from "./utils";

export type TemplateContext = Record<string, string | number | undefined>;

export type TemplateDevice = Pick<NormalizedHomieDevice, "baseTopic" | "deviceId"> & {
  majorVersion?: number;
};

export const createDeviceTemplateContext = (device: TemplateDevice): TemplateContext => {
  const topicParts = device.baseTopic.split("/");
  // Only v5 adds a version segment. Legacy roots can themselves end in a number.
  const majorVersion = device.majorVersion ?? (topicParts.at(-2) === "5" ? 5 : undefined);
  const root = topicParts.slice(0, majorVersion === 5 ? -2 : -1).join("/");
  return {
    baseTopic: device.baseTopic,
    deviceId: device.deviceId,
    deviceIdUpper: device.deviceId.toUpperCase(),
    majorVersion,
    root,
    rootSlug: toObjectIdSegment(root),
  };
};

export const createPropertyTemplateContext = (
  device: NormalizedHomieDevice,
  property: NormalizedHomieProperty,
  extra: {
    deviceObjectId?: string;
    platform?: HomeAssistantPlatform;
    entityObjectId?: string;
  } = {},
): TemplateContext => ({
  ...createDeviceTemplateContext(device),
  nodeId: property.nodeId,
  nodeIdUpper: property.nodeId.toUpperCase(),
  propertyId: property.propertyId,
  propertyIdUpper: property.propertyId.toUpperCase(),
  path: `${property.nodeId}/${property.propertyId}`,
  nodeName: property.nodeName,
  nodeType: property.nodeType,
  propertyName: property.propertyName,
  deviceObjectId: extra.deviceObjectId,
  platform: extra.platform,
  entityObjectId: extra.entityObjectId,
  objectId: extra.entityObjectId,
});

// Templates deliberately use a small token language instead of executing user
// expressions. Unknown tokens are left intact so future versions can add tokens
// without making existing config files fail validation.
export const renderTemplate = (value: string, context: TemplateContext): string =>
  value.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, token: string) => {
    // Inherited names such as {constructor} are also unknown placeholders.
    const replacement = Object.hasOwn(context, token) ? context[token] : undefined;
    return replacement === undefined ? match : String(replacement);
  });

export const renderOptionalTemplate = (
  value: string | undefined,
  context: TemplateContext,
): string | undefined => (value === undefined ? undefined : renderTemplate(value, context));

export const renderTemplateArray = (value: string[], context: TemplateContext): string[] =>
  value.map((entry) => renderTemplate(entry, context));

const renderJsonTemplates = (value: unknown, context: TemplateContext): unknown => {
  if (typeof value === "string") {
    return renderTemplate(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => renderJsonTemplates(entry, context));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, renderJsonTemplates(entry, context)]),
    );
  }
  return value;
};

// The `ha` escape hatch can contain nested Home Assistant MQTT fields such as
// availability arrays. Rendering recursively lets compact fleet configs keep
// those advanced fields deterministic without hard-coding every HA option.
export const renderPropertyOverride = (
  override: PropertyDiscoveryOverride | undefined,
  context: TemplateContext,
): PropertyDiscoveryOverride | undefined => {
  if (!override) {
    return undefined;
  }

  return {
    ...override,
    name: renderOptionalTemplate(override.name, context),
    objectId: renderOptionalTemplate(override.objectId, context),
    defaultEntityId: renderOptionalTemplate(override.defaultEntityId, context),
    icon: renderOptionalTemplate(override.icon, context),
    deviceClass: renderOptionalTemplate(override.deviceClass, context),
    unit: renderOptionalTemplate(override.unit, context),
    valueTemplate: renderOptionalTemplate(override.valueTemplate, context),
    jsonAttributesTopic: renderOptionalTemplate(override.jsonAttributesTopic, context),
    jsonAttributesTemplate: renderOptionalTemplate(override.jsonAttributesTemplate, context),
    stateTopic: renderOptionalTemplate(override.stateTopic, context),
    commandTopic: renderOptionalTemplate(override.commandTopic, context),
    payloadOn: renderOptionalTemplate(override.payloadOn, context),
    payloadOff: renderOptionalTemplate(override.payloadOff, context),
    entityPicture: renderOptionalTemplate(override.entityPicture, context),
    options: override.options ? renderTemplateArray(override.options, context) : undefined,
    ha: override.ha
      ? (renderJsonTemplates(override.ha, context) as Record<string, unknown>)
      : undefined,
  };
};
