# z2m-ha-bridge

Zigbee2MQTT's own Home Assistant discovery only maps a fixed set of `light`
sub-features (state, brightness, color_temp, color_xy, color_hs, effect) onto
the single MQTT Light entity it creates. Any other numeric, settable feature
nested inside a device's `light` expose — e.g. `min_brightness`/`max_brightness`
on the Mercator Ikuü SSWRM-ZB — is visible in the Z2M frontend and over MQTT,
but Z2M never emits a discovery message for it, so it never becomes an HA
entity.

This service listens to the retained `zigbee2mqtt/bridge/devices` topic,
walks every device's expose tree, and for each orphaned numeric+settable
light sub-feature it finds, publishes a standard HA MQTT `number` discovery
config pointed at the device's existing state/set topics. It attaches to the
*same* HA device card Z2M already created (matching Z2M's own
`zigbee2mqtt_<ieeeAddr>` device identifier), so no duplicate devices appear.

It re-evaluates on every `bridge/devices` update (Z2M republishes this
whenever a device is added/removed/renamed), and retracts entities whose
backing feature has disappeared.

## Config (env vars)

| Var | Default | Notes |
|---|---|---|
| `MQTT_URL` | *(required)* | e.g. `mqtt://mosquitto:1883` |
| `MQTT_USERNAME` | — | optional |
| `MQTT_PASSWORD` | — | optional |
| `BASE_TOPIC` | `zigbee2mqtt` | must match Z2M's `mqtt.base_topic` |
| `DISCOVERY_TOPIC` | `homeassistant` | must match HA's MQTT discovery prefix |

## Run

Add the service from `docker-compose.snippet.yml` to your compose file (on
the same network as your MQTT broker), then:

```bash
docker compose up -d --build z2m-ha-bridge
docker compose logs -f z2m-ha-bridge
```

On startup it logs each discovered entity, e.g.:

```
Discovered kitchen/light -> min_brightness (homeassistant/number/0x00124b.../min_brightness/config)
Discovered kitchen/light -> max_brightness (homeassistant/number/0x00124b.../max_brightness/config)
```

The resulting entities show up on the device's existing HA page under
"Configuration", named after Z2M's own expose label (e.g. "Min brightness").

## Scope

Currently only handles orphaned features nested inside `light` composite
exposes, since that's the concrete case this was built for. If you hit the
same gap on a different composite type (`cover`, `climate`, etc.), extend
`HANDLED_LIGHT_FEATURES`/the type check in `src/index.ts` accordingly — the
same walk-and-diff approach applies.
