<h1 align="center">Homie Home Assistant Discovery</h1>

<p align="center">
  <a href="https://homieiot.github.io/"><img
    width="147" height="45" alt="Works with MQTT Homie" src="https://homieiot.github.io/img/works-with-homie.svg"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/homie-home-assistant-discovery"><img
    alt="npm" src="https://img.shields.io/npm/v/homie-home-assistant-discovery.svg"></a>
  <a href="https://www.npmjs.com/package/homie-home-assistant-discovery"><img
    alt="npm downloads" src="https://img.shields.io/npm/dm/homie-home-assistant-discovery.svg"></a>
  <a href="https://github.com/labodj/homie-home-assistant-discovery/actions/workflows/ci.yaml"><img
    alt="CI" src="https://github.com/labodj/homie-home-assistant-discovery/actions/workflows/ci.yaml/badge.svg?branch=main"></a>
  <a href="https://www.npmjs.com/package/homie-home-assistant-discovery"><img
    alt="Node.js" src="https://img.shields.io/node/v/homie-home-assistant-discovery.svg"></a>
  <a href="https://github.com/labodj/homie-home-assistant-discovery/releases/latest"><img
    alt="Latest Release" src="https://img.shields.io/github/v/release/labodj/homie-home-assistant-discovery?display_name=tag&amp;sort=semver"></a>
  <a href="https://github.com/labodj/homie-home-assistant-discovery/blob/main/LICENSE"><img
    alt="License" src="https://img.shields.io/github/license/labodj/homie-home-assistant-discovery.svg"></a>
</p>

**Let Home Assistant discover your Homie devices automatically.** A temperature
sensor can appear with its name and unit as soon as the device describes itself.

[Homie](https://homieiot.github.io/) is a way for devices to describe themselves
over MQTT. Run this package as a service or use it in a Node.js app to turn Homie
3, 4 and 5 descriptions into Home Assistant discovery messages.

**[Run the service](#run-the-service)** ·
[Use the library offline](#try-it-in-code) ·
[Use Node-RED](#node-red)

## Run the Service

Install [Node.js LTS](https://nodejs.org/en/download) with npm. Your MQTT broker
is the service that receives messages from Homie devices. Connect the
[Home Assistant MQTT integration](https://www.home-assistant.io/integrations/mqtt/)
to that broker and enable discovery. If the broker runs on this computer, run

```bash
npx homie-home-assistant-discovery --broker mqtt://localhost:1883
```

With the service running, a Homie device description produces a retained
configuration message under `homeassistant/`. Open the MQTT integration in
Home Assistant to find the device and its entities. If nothing appears, first
check that the broker has device metadata under `homie/#`.

If you want to keep it running as a service, install it and pass the same
options from your service manager, container or process supervisor. For an
authenticated broker set `HOMIE_HA_USERNAME` and `HOMIE_HA_PASSWORD` in its
environment:

```bash
npm install -g homie-home-assistant-discovery

npx homie-home-assistant-discovery --broker mqtt://192.168.1.10:1883
```

## Try It in Code

Install the library with `npm install homie-home-assistant-discovery`.
Save the example as `kitchen.mjs` and run `node kitchen.mjs`. It feeds a
kitchen light description to `HomieHaDiscoveryBridge` and prints the discovery
topics without connecting to a broker.

```js
import { HomieHaDiscoveryBridge } from "homie-home-assistant-discovery";

const bridge = new HomieHaDiscoveryBridge();

const result = bridge.ingest({
  topic: "homie/5/kitchen-board/$description",
  payload: JSON.stringify({
    homie: "5.0",
    version: 1,
    name: "Kitchen board",
    nodes: {
      ceiling: {
        name: "Ceiling light",
        properties: {
          state: { datatype: "boolean", settable: true },
        },
      },
    },
  }),
  retain: true,
});

for (const message of result.messages) {
  console.log(message.topic);
}
```

In a service, publish each returned message with its payload, QoS and retain flag.

## What It Does Automatically

The default mapping is designed to be useful without configuration:

- Homie v3.0.1 and v4.0.0 retained topic metadata is collected safely, even when
  the broker replays topics out of order.
- Homie v5.x `$description` documents are parsed directly.
- Repeated metadata reuses confirmed state. The MQTT adapter retries
  incomplete removals before restoring confirmed devices on reconnect.
  [Manual publishers](https://github.com/labodj/homie-home-assistant-discovery/blob/main/docs/USAGE.md#reset)
  can report which topics were acknowledged.
- Stable Home Assistant `unique_id`, `default_entity_id`, availability and MQTT
  topics are generated.
- Read-only booleans become `binary_sensor`.
- Commandable booleans become `switch`, unless Homie names/types clearly look
  like a light or a fan, or you override them.
- Numbers, enums, strings, colors, datetimes, durations and JSON properties map
  to the most conservative supported Home Assistant MQTT platform.
- Homie lifecycle and observed v5 `$...` attributes can become diagnostic
  entities.

The mapper is conservative by design. It will not invent a `cover`, `climate`,
`lock`, `alarm_control_panel` or similar domain from a generic Homie datatype,
because Homie core does not provide enough semantics to do that reliably. When
you know what a property really means, use overrides.

## A Small Override Example

Overrides are optional. Start without them, then add only the things Home
Assistant cannot infer from Homie metadata.

The example below does three things: named `state` properties become lights, the
extractor stays a fan, and Home Assistant gets readable IDs.

In the [examples folder](https://github.com/labodj/homie-home-assistant-discovery/tree/main/examples),
open `discovery-overrides.json` and choose **Download raw file**. Save it
in the directory where you run the CLI. Add `--overrides ./discovery-overrides.json`
to your command. In Node-RED, paste the contents of the same file into **Overrides**.

See the [discovery overrides guide](https://github.com/labodj/homie-home-assistant-discovery/blob/main/docs/OVERRIDES.md) for all fields.

## CLI Essentials

Default behavior:

```bash
npx homie-home-assistant-discovery --broker mqtt://localhost:1883
```

This subscribes to Homie metadata under `homie/#` and publishes discovery under
`homeassistant/`.

Common production options:

```bash
npx homie-home-assistant-discovery \
  --broker mqtt://broker.example.local:1883 \
  --homie-domain homie \
  --legacy-root homie \
  --discovery-prefix homeassistant \
  --id-prefix homie \
  --boolean-platform auto \
  --subscription-qos 1 \
  --overrides ./discovery-overrides.json
```

Secure brokers are supported through MQTT.js options exposed by the CLI:

```bash
npx homie-home-assistant-discovery \
  --broker mqtts://broker.example.local:8883 \
  --mqtt-version 5 \
  --ca ./certs/ca.pem \
  --cert ./certs/client.pem \
  --key ./certs/client.key
```

Use `--no-attribute-diagnostics` when you only want entities declared by Homie
device metadata and do not want observed v5 `$...` attributes exposed as
diagnostic entities.

## Documentation

The full documentation map lives in
[DOCS.md](https://github.com/labodj/homie-home-assistant-discovery/blob/main/DOCS.md).
Start there for CLI usage, library embedding, discovery mapping, overrides and
Homie compatibility.

## Node-RED

For a visual Node-RED flow, use
[`node-red-contrib-homie-home-assistant-discovery`](https://github.com/labodj/node-red-contrib-homie-home-assistant-discovery).
It wraps this package with a Node-RED editor UI, status handling, diagnostics
and normal MQTT node wiring.

## Local Quality Gate

```bash
npm ci
npm run check
```

`npm run check` typechecks, lints, formats, builds, validates packaged
documentation links, installs the local tarball in a temporary consumer project
and runs the Jest suite with coverage.

## Verify a download

For an immutable [release](https://github.com/labodj/homie-home-assistant-discovery/releases),
follow **Verify the download** in its notes before using the file.
The commands verify the attached npm tarball against the release, tag,
public commit and publishing workflow. CI also checks the signature and
exact tarball served by npm.

## License

Apache-2.0. See
[LICENSE](https://github.com/labodj/homie-home-assistant-discovery/blob/main/LICENSE).
