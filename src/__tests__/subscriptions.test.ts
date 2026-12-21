import { buildHomieMqttSubscriptions, type HomieMajorVersion } from "../index";

// The booleans encode the expected overlap independently of prefix matching.
it.each([
  ["homie", "homie", true],
  ["root", "root/sub", true],
  ["root/sub", "root", false],
  ["home", "home2", false],
  ["homie/5", "homie", true],
  ["site/room/5", "site/room", true],
  ["homie/50", "homie", false],
] as const)(
  "deduplicates %s and %s for every version set and diagnostic mode",
  (legacyRoot, homieDomain, covers) => {
    for (let mask = 0; mask < 8; mask++) {
      for (const includeAttributeDiagnostics of [false, true]) {
        const enabledVersions = ([3, 4, 5] as HomieMajorVersion[]).filter(
          (_, bit) => mask & (1 << bit),
        );
        const topics = mask & 3 ? [legacyRoot + "/#"] : [];
        if (mask & 4 && !(covers && mask & 3)) {
          for (const suffix of includeAttributeDiagnostics ? ["#"] : ["$state", "$description"]) {
            topics.push(homieDomain + "/5/+/" + suffix);
          }
        }
        const result = buildHomieMqttSubscriptions({
          legacyRoot,
          homieDomain,
          enabledVersions,
          includeAttributeDiagnostics,
        });
        expect(Object.entries(result)).toEqual(
          topics.sort((a, b) => a.localeCompare(b)).map((topic) => [topic, { qos: 1 }]),
        );
      }
    }
  },
);

it.each(["homie/5/desk", "homie/5/desk/relay"])(
  "drops a narrower legacy filter only when v5 covers all of %s",
  (legacyRoot) => {
    const options = { legacyRoot, qos: 2 as const };
    expect(buildHomieMqttSubscriptions(options)).toEqual({ "homie/5/+/#": { qos: 2 } });
    expect(buildHomieMqttSubscriptions({ ...options, enabledVersions: [4] })).toEqual({
      [legacyRoot + "/#"]: { qos: 2 },
    });
    expect(buildHomieMqttSubscriptions({ ...options, includeAttributeDiagnostics: false })).toEqual(
      {
        [legacyRoot + "/#"]: { qos: 2 },
        "homie/5/+/$description": { qos: 2 },
        "homie/5/+/$state": { qos: 2 },
      },
    );
  },
);
