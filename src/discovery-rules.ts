import type {
  DiscoveryMappingRule,
  NormalizedHomieDevice,
  NormalizedHomieProperty,
  PropertyDiscoveryOverride,
} from "./types";

const toGlobRegExp = (pattern: string): RegExp => {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
};

const matchesString = (value: string | undefined, matcher: RegExp[] | undefined): boolean => {
  if (matcher === undefined) {
    return true;
  }
  if (value === undefined) {
    return false;
  }

  return matcher.some((pattern) => pattern.test(value));
};

const matchesAnyString = (
  values: Array<string | undefined>,
  matcher: RegExp[] | undefined,
): boolean => matcher === undefined || values.some((value) => matchesString(value, matcher));

const matchesScalar = <T>(value: T, matcher: T | T[] | undefined): boolean => {
  if (matcher === undefined) {
    return true;
  }
  return (Array.isArray(matcher) ? matcher : [matcher]).includes(value);
};

const compilePatterns = (value: string | string[] | undefined): RegExp[] | undefined =>
  value === undefined ? undefined : (Array.isArray(value) ? value : [value]).map(toGlobRegExp);

// Each configuration owns its patterns. Replacing it releases the old matchers.
export const compileRules = (rules: DiscoveryMappingRule[] = []) =>
  rules.map(({ match, ...override }) => ({
    override,
    match: {
      ...match,
      baseTopic: compilePatterns(match.baseTopic),
      deviceId: compilePatterns(match.deviceId),
      nodeId: compilePatterns(match.nodeId),
      propertyId: compilePatterns(match.propertyId),
      path: compilePatterns(match.path),
      nodeName: compilePatterns(match.nodeName),
      nodeType: compilePatterns(match.nodeType),
      propertyName: compilePatterns(match.propertyName),
      unit: compilePatterns(match.unit),
    },
  }));

export const matchRules = (
  rules: ReturnType<typeof compileRules>,
  device: NormalizedHomieDevice,
  property: NormalizedHomieProperty,
  configuredNode: boolean,
): PropertyDiscoveryOverride | undefined => {
  const baseLegacyArrayNodeId = property.nodeId.replace(/_\d+$/, "");
  const nodeIdMatches =
    baseLegacyArrayNodeId === property.nodeId
      ? [property.nodeId]
      : [property.nodeId, baseLegacyArrayNodeId];
  const pathMatches = nodeIdMatches.map((nodeId) => `${nodeId}/${property.propertyId}`);

  let result: PropertyDiscoveryOverride | undefined;
  for (const { match, override } of rules) {
    if (
      matchesString(device.baseTopic, match.baseTopic) &&
      matchesString(device.deviceId, match.deviceId) &&
      matchesScalar(device.majorVersion, match.majorVersion) &&
      matchesAnyString(nodeIdMatches, match.nodeId) &&
      matchesString(property.propertyId, match.propertyId) &&
      matchesAnyString(pathMatches, match.path) &&
      matchesString(property.nodeName, match.nodeName) &&
      matchesString(property.nodeType, match.nodeType) &&
      matchesString(property.propertyName, match.propertyName) &&
      matchesScalar(property.datatype, match.datatype) &&
      matchesScalar(property.settable, match.settable) &&
      matchesScalar(property.retained, match.retained) &&
      matchesString(property.unit, match.unit) &&
      matchesScalar(configuredNode, match.configuredNode)
    ) {
      // Later rules refine earlier defaults without mutating either rule.
      result = Object.assign(result ?? {}, override);
    }
  }
  return result;
};
