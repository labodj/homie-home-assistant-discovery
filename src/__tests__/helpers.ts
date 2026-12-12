import type { DiscoveryMessage } from "../types";

export type DeviceDiscoveryPayload = { components: Record<string, Record<string, unknown>> };

export const getLatestDevicePayload = (
  messages: DiscoveryMessage[],
  objectId: string,
): DeviceDiscoveryPayload => {
  const topic = `homeassistant/device/${objectId}/config`;
  const message = messages.filter((entry) => entry.topic === topic && entry.payload !== "").at(-1);
  if (!message || message.payload === "") {
    throw new Error(`Expected non-empty discovery payload for '${topic}'.`);
  }
  return message.payload as DeviceDiscoveryPayload;
};

export const buildDescription = (): string =>
  JSON.stringify({
    homie: "5.0",
    version: 1,
    name: "Kitchen Controller",
    nodes: {
      relay: {
        name: "Relay",
        properties: {
          state: {
            datatype: "boolean",
            settable: true,
          },
        },
      },
    },
  });
