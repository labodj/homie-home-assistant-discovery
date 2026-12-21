# Usage

`homie-home-assistant-discovery` has two jobs:

1. listen to Homie metadata on MQTT;
2. publish Home Assistant MQTT discovery messages.

It does not replace your broker, your Homie devices or Home Assistant. It only
bridges the metadata conventions so Home Assistant can see the entities that
Homie devices already describe.

You can use it in three ways:

- run the CLI as a standalone bridge;
- embed the TypeScript/JavaScript core in your own application;
- use the separate Node-RED package for visual MQTT wiring.

## Standalone CLI

Install Node.js with npm and use the address of a running broker. The examples
use `npx`; a global installation also exposes the command directly on your PATH.

```bash
npx homie-home-assistant-discovery --broker mqtt://localhost:1883
```

With the defaults, the bridge subscribes to Homie metadata under `homie/#` and
publishes retained discovery messages under `homeassistant/`.

With legacy and v5 devices enabled, one filter is enough when it covers both
trees. A legacy root of `homie/5` covers the v5 devices in the `homie` domain.
With attribute diagnostics enabled, `homie/5/+/#` also covers a more specific
legacy root such as `homie/5/desk`. The bridge omits the redundant filter.

Disabling attribute diagnostics narrows the v5 filters to `$description` and
`$state`. A separate legacy subtree may still be necessary. If it overlaps
these filters, some brokers can deliver the same message more than once.
Choose separate roots for new installations.

```bash
npx homie-home-assistant-discovery \
  --broker mqtt://broker.example.local:1883 \
  --homie-domain homie \
  --legacy-root homie \
  --discovery-prefix homeassistant \
  --id-prefix homie \
  --boolean-platform auto \
  --subscription-qos 1 \
  --log-level info
```

### Common Options

| Option                       | Default                 | Meaning                                             |
| ---------------------------- | ----------------------- | --------------------------------------------------- |
| `--broker`                   | `mqtt://localhost:1883` | MQTT.js URL: `mqtt[s]`, `tcp/tls` or `ws[s]`.       |
| `--homie-domain`             | `homie`                 | Homie v5 topic domain.                              |
| `--legacy-root`              | `homie`                 | Homie v3/v4 topic root.                             |
| `--discovery-prefix`         | `homeassistant`         | Home Assistant discovery prefix.                    |
| `--id-prefix`                | `homie`                 | Prefix for generated discovery IDs and entity IDs.  |
| `--manufacturer`             | `Homie`                 | Default Home Assistant manufacturer.                |
| `--model`                    | `Homie MQTT Device`     | Default Home Assistant model.                       |
| `--boolean-platform`         | `auto`                  | Boolean fallback: `auto`, `switch`, `light`, `fan`. |
| `--subscription-qos`         | `1`                     | MQTT subscription QoS: `0`, `1`, `2`.               |
| `--mqtt-version`             | `4`                     | MQTT protocol version: `4` or `5`.                  |
| `--client-id`                | unset                   | MQTT client ID.                                     |
| `--username`                 | unset                   | MQTT username.                                      |
| `--password`                 | unset                   | MQTT password.                                      |
| `--ca`                       | unset                   | TLS CA certificate file. Can be repeated.           |
| `--cert`                     | unset                   | TLS client certificate file for mutual TLS.         |
| `--key`                      | unset                   | TLS client private key file for mutual TLS.         |
| `--key-passphrase`           | unset                   | TLS client private key passphrase.                  |
| `--reject-unauthorized`      | `true`                  | Verify the broker TLS certificate.                  |
| `--overrides`                | unset                   | JSON override file.                                 |
| `--log-level`                | `info`                  | `silent`, `error`, `warn`, `info` or `debug`.       |
| `--disable-v3`               | false                   | Disable Homie v3.0.1 discovery.                     |
| `--disable-v4`               | false                   | Disable Homie v4.0.0 discovery.                     |
| `--disable-v5`               | false                   | Disable Homie v5 discovery.                         |
| `--no-state-sensor`          | false                   | Disable the diagnostic Homie State sensor.          |
| `--no-attribute-diagnostics` | false                   | Disable observed v5 `$...` diagnostic entities.     |

At least one Homie version must remain enabled.

### Environment Variables

Every common CLI setting can also come from the environment. This is useful for
containers and service managers where secrets should not live in shell history.

- `HOMIE_HA_MQTT_URL`
- `HOMIE_HA_HOMIE_DOMAIN`
- `HOMIE_HA_LEGACY_ROOT`
- `HOMIE_HA_DISCOVERY_PREFIX`
- `HOMIE_HA_ID_PREFIX`
- `HOMIE_HA_MANUFACTURER`
- `HOMIE_HA_MODEL`
- `HOMIE_HA_INCLUDE_STATE_SENSOR`
- `HOMIE_HA_INCLUDE_ATTRIBUTE_DIAGNOSTICS`
- `HOMIE_HA_BOOLEAN_PLATFORM`
- `HOMIE_HA_SUBSCRIPTION_QOS`
- `HOMIE_HA_MQTT_VERSION`
- `HOMIE_HA_CLIENT_ID`
- `HOMIE_HA_USERNAME`
- `HOMIE_HA_PASSWORD`
- `HOMIE_HA_MQTT_CA`
- `HOMIE_HA_MQTT_CERT`
- `HOMIE_HA_MQTT_KEY`
- `HOMIE_HA_MQTT_KEY_PASSPHRASE`
- `HOMIE_HA_MQTT_REJECT_UNAUTHORIZED`
- `HOMIE_HA_OVERRIDES`
- `HOMIE_HA_LOG_LEVEL`

Command-line flags win over environment variables when both are supplied.

`HOMIE_HA_MQTT_CA` accepts multiple CA files separated with the platform path
delimiter (`:` on Linux/macOS, `;` on Windows). The CLI `--ca` flag can also be
repeated.

## MQTT Credentials and TLS

For a username/password broker:

```bash
npx homie-home-assistant-discovery \
  --broker mqtt://broker.example.local:1883 \
  --username homie \
  --password homie
```

For TLS, use `mqtts://`, `tls://` or `wss://`. A private CA is a common
production setup:

```bash
npx homie-home-assistant-discovery \
  --broker mqtts://broker.example.local:8883 \
  --mqtt-version 5 \
  --ca ./certs/ca.pem \
  --username homie \
  --password homie
```

For mutual TLS, also provide the client certificate and key:

```bash
npx homie-home-assistant-discovery \
  --broker mqtts://broker.example.local:8883 \
  --ca ./certs/ca.pem \
  --cert ./certs/client.pem \
  --key ./certs/client.key \
  --key-passphrase "$CLIENT_KEY_PASSPHRASE"
```

`--reject-unauthorized false` exists for throwaway test brokers with self-signed
certificates. It disables broker certificate verification, so do not use it for
production.

## Entity Mapping Basics

The bridge first reads what Homie says, then chooses the most conservative Home
Assistant entity type.

- A read-only boolean is a `binary_sensor`.
- A commandable boolean is usually a `switch`.
- A commandable boolean can become a `light` or `fan` when Homie names/types
  clearly say so, or when you configure that with overrides.
- A commandable number is a `number`.
- A commandable enum with options is a `select`.
- A commandable string-like value is a `text`.
- Read-only values that do not fit the above become `sensor`.

The `--boolean-platform` setting is not an enable/disable toggle. It only
controls the fallback for commandable booleans when no rule or exact override
selects something more specific.

## Use an Override File

Save the [kitchen override example](../examples/discovery-overrides.json) in
your working directory as `discovery-overrides.json`. Its device key matches
`homie/5/kitchen-board`. Replace that key and the node IDs with the ones in
your Homie description when using your own device.

```bash
npx homie-home-assistant-discovery --broker mqtt://localhost:1883 --overrides ./discovery-overrides.json
```

With the example device, its retained discovery config is published on
`homeassistant/device/home_kitchen_board/config`. See [Discovery overrides](OVERRIDES.md)
for the mapping rules and field reference.

## Library API

Use the core class when another application already owns the MQTT connection.

```ts
import { HomieHaDiscoveryBridge } from "homie-home-assistant-discovery";

const bridge = new HomieHaDiscoveryBridge({
  availability: {
    topic: "{baseTopic}/$state",
    template: "{{ 'online' if value == 'ready' else 'offline' }}",
    payloadAvailable: "online",
    payloadNotAvailable: "offline",
  },
});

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
  // Publish message.topic with retained message.payload to MQTT.
}
```

`ingest()` returns:

| Field              | Meaning                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| `messages`         | MQTT discovery messages to publish.                                         |
| `warnings`         | Input problems reported without throwing.                                   |
| `logs`             | Informational events such as discovery generation or cleanup.               |
| `validationErrors` | Optional list of reasons a generated update was rejected before publishing. |

The MQTT adapter counts one validation failure per rejected input and logs
each reason at error level. A partial MQTT write leaves the previous complete
snapshot available for reconnect. The discovery prefix must have nonempty
levels without MQTT wildcards or NUL characters.

The bridge is stateful. It remembers what it already published so it can emit
the Home Assistant removal transition before the final updated configuration
when Homie metadata changes or disappears. This history is kept only in RAM;
after a process restart, IDs created by an older configuration cannot be inferred
and require one-time manual cleanup.

### Reset

```ts
const cleanupMessages = bridge.reset();
```

`reset()` clears the collected metadata and returns retained cleanup messages for
previously published devices. With `autoApply: false`, confirm completed removals
with `commit(baseTopic)`. On failure call `discard(baseTopic, publishedTopics)`,
where `publishedTopics` lists only the topics acknowledged by the broker for
that device in this batch. Use an empty array if none succeeded. This lets
the mapper remove entities from a partially published replacement, including
a failed first publication. Call `retryCleanups()` to stage pending removals.
Publish each batch in order and commit it separately. Keep the same instance
until the retry completes.

The MQTT adapter tracks successful messages for you. It retries pending
deletions on reconnect or when restarting the same adapter. Replaying a
confirmed update can include a transitional removal before the stable
configuration. A fresh process has no history of partial publications.

## Programmatic MQTT Adapter

Use the MQTT adapter when your application can let this package manage the
MQTT connection, but the CLI is not the right fit.

```ts
import { HomieHaDiscoveryMqttBridge } from "homie-home-assistant-discovery/mqtt";

const bridge = new HomieHaDiscoveryMqttBridge({
  brokerUrl: "mqtt://localhost:1883",
});

await bridge.start();
```

The adapter exposes:

- `start()`
- `stop()`
- `flush()`

`flush()` is mainly useful in tests after publishing broker messages.

The adapter processes MQTT messages sequentially. If publishing one discovery
message fails, the error is sent to the configured logger and later MQTT
messages can still be processed.

## Subscription Builder

Programmatic integrations can use the same subscription builder as the MQTT
adapter.

```ts
import { buildHomieMqttSubscriptions } from "homie-home-assistant-discovery";

const subscriptions = buildHomieMqttSubscriptions({
  homieDomain: "building/homie",
  legacyRoot: "homie",
  enabledVersions: [4, 5],
  includeAttributeDiagnostics: true,
  qos: 1,
});
```

## Runtime Package Version

The default Home Assistant discovery origin takes `sw_version` directly from
the installed package's `package.json`. A wrapper can supply its own origin.

## Local Package Verification

```bash
npm run build
npm run verify:package
```

The verification script creates a local tarball, installs it into a temporary
consumer project, checks the root export, checks the
`homie-home-assistant-discovery/mqtt` subpath and runs the CLI help entrypoint.
It never publishes to npm.
