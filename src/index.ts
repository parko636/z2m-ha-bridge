import mqtt from "mqtt";

const BASE_TOPIC = process.env.BASE_TOPIC ?? "zigbee2mqtt";
const DISCOVERY_TOPIC = process.env.DISCOVERY_TOPIC ?? "homeassistant";
const MQTT_URL = required("MQTT_URL");

// Sub-features of a "light" composite expose that Z2M's own HA discovery already
// maps onto the single MQTT Light entity. Anything else numeric+settable found
// nested here is otherwise invisible to Home Assistant.
const HANDLED_LIGHT_FEATURES = new Set([
    "state",
    "brightness",
    "color_temp",
    "color_temp_startup",
    "color_xy",
    "color_hs",
    "effect",
    "level_config",
    "power_on_behavior",
]);

const ACCESS_SET = 0b010;

interface Expose {
    type: string;
    name?: string;
    property?: string;
    label?: string;
    access?: number;
    value_min?: number;
    value_max?: number;
    value_step?: number;
    unit?: string;
    features?: Expose[];
}

interface Z2mDevice {
    ieee_address: string;
    friendly_name: string;
    definition?: {
        exposes?: Expose[];
    } | null;
}

interface OrphanFeature {
    device: Z2mDevice;
    feature: Expose;
}

function required(name: string): string {
    const value = process.env[name];
    if (!value) {
        throw new Error(`Missing required env var ${name}`);
    }
    return value;
}

function sanitize(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
}

function findOrphanFeatures(device: Z2mDevice): OrphanFeature[] {
    const exposes = device.definition?.exposes ?? [];
    const orphans: OrphanFeature[] = [];

    for (const expose of exposes) {
        if (expose.type !== "light" || !expose.features) continue;

        for (const feature of expose.features) {
            if (feature.type !== "numeric") continue;
            if (!feature.name || HANDLED_LIGHT_FEATURES.has(feature.name)) continue;
            if (!feature.access || (feature.access & ACCESS_SET) === 0) continue;

            orphans.push({device, feature});
        }
    }

    return orphans;
}

function discoveryTopic(device: Z2mDevice, feature: Expose): string {
    return `${DISCOVERY_TOPIC}/number/${device.ieee_address}/${feature.name}/config`;
}

function discoveryPayload(device: Z2mDevice, feature: Expose): Record<string, unknown> {
    const property = feature.property ?? feature.name;
    const objectId = `${sanitize(device.friendly_name)}_${feature.name}`;

    return {
        name: feature.label ?? feature.name,
        unique_id: `${device.ieee_address}_${feature.name}`,
        object_id: objectId,
        state_topic: `${BASE_TOPIC}/${device.friendly_name}`,
        value_template: `{{ value_json.${property} }}`,
        command_topic: `${BASE_TOPIC}/${device.friendly_name}/set`,
        command_template: `{"${property}": {{ value }} }`,
        min: feature.value_min ?? 1,
        max: feature.value_max ?? 255,
        step: feature.value_step ?? 1,
        mode: "slider",
        entity_category: "config",
        ...(feature.unit ? {unit_of_measurement: feature.unit} : {}),
        availability: [
            {
                topic: `${BASE_TOPIC}/bridge/state`,
                value_template: "{{ value_json.state }}",
            },
        ],
        device: {
            identifiers: [`zigbee2mqtt_${device.ieee_address}`],
        },
        origin: {
            name: "z2m-ha-bridge",
        },
    };
}

function main(): void {
    const client = mqtt.connect(MQTT_URL, {
        username: process.env.MQTT_USERNAME,
        password: process.env.MQTT_PASSWORD,
    });

    // Key = discovery topic, tracked so entities can be retracted when a
    // device or feature disappears from a later bridge/devices payload.
    let published = new Set<string>();

    client.on("connect", () => {
        console.log(`Connected to ${MQTT_URL}, subscribing to ${BASE_TOPIC}/bridge/devices`);
        client.subscribe(`${BASE_TOPIC}/bridge/devices`);
    });

    client.on("error", (err) => {
        console.error("MQTT error:", err.message);
    });

    client.on("message", (topic, payload) => {
        if (topic !== `${BASE_TOPIC}/bridge/devices`) return;

        let devices: Z2mDevice[];
        try {
            devices = JSON.parse(payload.toString());
        } catch (err) {
            console.error("Failed to parse bridge/devices payload:", err);
            return;
        }

        const orphans = devices.flatMap(findOrphanFeatures);
        const nextPublished = new Set<string>();

        for (const {device, feature} of orphans) {
            const topic = discoveryTopic(device, feature);
            nextPublished.add(topic);

            if (published.has(topic)) continue;

            const payload = discoveryPayload(device, feature);
            client.publish(topic, JSON.stringify(payload), {retain: true, qos: 1});
            console.log(`Discovered ${device.friendly_name} -> ${feature.name} (${topic})`);
        }

        for (const topic of published) {
            if (nextPublished.has(topic)) continue;
            client.publish(topic, "", {retain: true, qos: 1});
            console.log(`Retracted ${topic}`);
        }

        published = nextPublished;
    });
}

main();
