#!/usr/bin/env node
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { install, pack, repoRoot as root, run } from "./package-tools.mjs";

const ensureBuildExists = async () => {
  await access(join(root, "dist", "index.js"));
  await access(join(root, "dist", "mqtt.js"));
  await access(join(root, "dist", "cli.js"));
};

const main = async () => {
  await ensureBuildExists();
  const tempRoot = await mkdtemp(join(tmpdir(), "homie-home-assistant-discovery-package-"));
  try {
    const packagesDir = join(tempRoot, "packages");
    const consumerDir = join(tempRoot, "consumer");
    await mkdir(packagesDir);
    await mkdir(consumerDir);

    const tarball = await pack(root, packagesDir);
    const manifest = await run(
      process.execPath,
      ["scripts/verify-package-contents.mjs", "--with-doc-links"],
      {
        env: { ...process.env, LSH_PACKAGE_ARCHIVE: tarball },
      },
    );
    process.stdout.write(manifest.stdout);

    await writeFile(
      join(consumerDir, "package.json"),
      JSON.stringify({ private: true, type: "module" }, null, 2),
    );
    await install(consumerDir, tarball);

    await run(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
          import { HomieHaDiscoveryBridge } from "homie-home-assistant-discovery";
          const mqtt = await import("homie-home-assistant-discovery/mqtt");
          if (typeof HomieHaDiscoveryBridge !== "function") throw new Error("missing core export");
          if (typeof mqtt.HomieHaDiscoveryMqttBridge !== "function") throw new Error("missing mqtt export");
          const bridge = new HomieHaDiscoveryBridge();
          const result = bridge.ingest({
            topic: "homie/5/package-test/$description",
            payload: JSON.stringify({
              homie: "5.0",
              version: 1,
              nodes: { relay: { properties: { state: { datatype: "boolean" } } } }
            })
          });
          if (result.messages.length !== 2) throw new Error("unexpected discovery message count");
        `,
      ],
      { cwd: consumerDir },
    );

    await run(
      process.execPath,
      [
        join(consumerDir, "node_modules", "homie-home-assistant-discovery", "dist", "cli.js"),
        "--help",
      ],
      { cwd: consumerDir },
    );

    if (process.env.LSH_PACKAGE_OUTPUT) {
      await mkdir(process.env.LSH_PACKAGE_OUTPUT, { recursive: true });
      await copyFile(tarball, join(process.env.LSH_PACKAGE_OUTPUT, basename(tarball)));
    }
    console.log(`Verified local package install from ${tarball}`);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
