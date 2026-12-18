import type { HomieMajorVersion } from "./types";

export type ParsedHomieTopic =
  | {
      kind: "v5";
      domain: string;
      deviceId: string;
      baseTopic: string;
      suffix: string[];
    }
  | {
      kind: "unsupported-version";
      domain: string;
      majorVersion: string;
      deviceId: string;
      baseTopic: string;
      suffix: string[];
    }
  | {
      kind: "legacy";
      root: string;
      deviceId: string;
      baseTopic: string;
      suffix: string[];
    };

export interface TopicParseOptions {
  homieDomain: string;
  legacyRoot: string;
  enableV5?: boolean;
}

export const parseMajorVersion = (payload: string): HomieMajorVersion | null => {
  if (payload.startsWith("3.")) {
    return 3;
  }
  if (payload.startsWith("4.")) {
    return 4;
  }
  if (payload.startsWith("5.")) {
    return 5;
  }
  return null;
};

export const parseHomieTopic = (
  topic: string,
  { homieDomain, legacyRoot, enableV5 = true }: TopicParseOptions,
): ParsedHomieTopic | null => {
  const segments = topic.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    return null;
  }

  const domain = homieDomain.split("/");
  const versionIndex = domain.length;
  if (segments.length >= versionIndex + 3 && startsWithSegments(segments, domain)) {
    const majorVersion = segments[versionIndex];
    const deviceId = segments[versionIndex + 1];
    const suffix = segments.slice(versionIndex + 2);
    // A numeric v3/v4 root owns its own $state, including removal messages.
    // With a shared root, "5" can be a device ID when v5 is disabled.
    const explicitRoot = legacyRoot === `${homieDomain}/${majorVersion}`;
    const versionControl =
      suffix.length === 1 &&
      (suffix[0] === "$description" || (suffix[0] === "$state" && !explicitRoot));
    if ((majorVersion === "5" && enableV5) || (versionControl && /^\d+$/.test(majorVersion))) {
      const baseTopic = segments.slice(0, versionIndex + 2).join("/");
      return majorVersion === "5"
        ? { kind: "v5", domain: homieDomain, deviceId, baseTopic, suffix }
        : {
            kind: "unsupported-version",
            domain: homieDomain,
            majorVersion,
            deviceId,
            baseTopic,
            suffix,
          };
    }
  }

  const legacyRootSegments = legacyRoot.split("/");
  if (
    segments.length >= legacyRootSegments.length + 2 &&
    startsWithSegments(segments, legacyRootSegments)
  ) {
    const deviceSegmentIndex = legacyRootSegments.length;
    return {
      kind: "legacy",
      root: legacyRoot,
      deviceId: segments[deviceSegmentIndex],
      baseTopic: segments.slice(0, deviceSegmentIndex + 1).join("/"),
      suffix: segments.slice(deviceSegmentIndex + 1),
    };
  }

  return null;
};

const startsWithSegments = (segments: string[], prefixSegments: string[]): boolean =>
  prefixSegments.every((segment, index) => segments[index] === segment);
