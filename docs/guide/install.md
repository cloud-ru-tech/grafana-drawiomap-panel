# Install

Each [GitHub release](https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest) has the plugin zip `cloudru-drawiomap-panel-<version>.zip` and the same zip as `cloudru-drawiomap-panel.zip`, each with a `.sha256` file. The URL `https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip` always points to the latest release. The zip has one top folder, `cloudru-drawiomap-panel`.

The plugin is not signed. Set `GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=cloudru-drawiomap-panel` (or `allow_loading_unsigned_plugins` in `grafana.ini`) for each method below. In a list of plugin ids, put no spaces after the commas (see [Troubleshooting](#troubleshooting)). Restart Grafana after you install or update the plugin.

To install an older version, use the versioned zip of that release.

## Grafana CLI

```bash
grafana cli --pluginUrl https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip plugins install cloudru-drawiomap-panel
```

## Docker

Grafana installs the plugin before it starts. The format is `<plugin id>@<version>@<zip URL>`. The version can be empty.

```bash
docker run -d -p 3000:3000 \
  -e GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=cloudru-drawiomap-panel \
  -e GF_PLUGINS_PREINSTALL_SYNC=cloudru-drawiomap-panel@@https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip \
  grafana/grafana:13.3.2
```

## By hand

Use this method, for example, when the Grafana host has no internet access. Check the zip, then extract it into the plugin directory (`[paths] plugins` in `grafana.ini`, default `/var/lib/grafana/plugins`).

```bash
curl -LO https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip
curl -LO https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip.sha256
sha256sum -c cloudru-drawiomap-panel.zip.sha256
unzip cloudru-drawiomap-panel.zip -d /var/lib/grafana/plugins
```

## Upgrade from 1.x

Version `2.0.0` moved the repository to `github.com/cloud-ru-tech/grafana-drawiomap-panel` and renamed the Grafana plugin id from `simnv-drawiomap-panel` to `cloudru-drawiomap-panel`.

Because GitHub redirects the old repository URL to the new one, the 1.x `latest` download URL (`.../releases/latest/download/simnv-drawiomap-panel.zip`) returns `404` once `v2.0.0` is the latest release. To stay on `1.10.1` until you are ready to migrate, pin the versioned zip:

```text
https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/download/v1.10.1/simnv-drawiomap-panel-1.10.1.zip
```

To upgrade an existing 1.x installation to `2.0.0`:

1. Change the unsigned plugin allowlist (`GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS` or `allow_loading_unsigned_plugins` in `grafana.ini`) from `simnv-drawiomap-panel` to `cloudru-drawiomap-panel`.
2. Update your install URL and plugin id (`GF_PLUGINS_PREINSTALL_SYNC`, `grafana cli --pluginUrl`, or manual zip download) to `cloudru-drawiomap-panel` and `https://github.com/cloud-ru-tech/grafana-drawiomap-panel/releases/latest/download/cloudru-drawiomap-panel.zip`.
3. Remove the old `simnv-drawiomap-panel` directory from Grafana's plugin folder (default `/var/lib/grafana/plugins/simnv-drawiomap-panel`).
4. If you run the Grafana frontend sandbox, change `GF_SECURITY_ENABLE_FRONTEND_SANDBOX_FOR_PLUGINS` from `simnv-drawiomap-panel` to `cloudru-drawiomap-panel`.
5. Restart Grafana.
6. Update `"type": "simnv-drawiomap-panel"` to `"type": "cloudru-drawiomap-panel"` in saved dashboards and provisioned dashboard JSON files (for example with `sed -i 's/"type": "simnv-drawiomap-panel"/"type": "cloudru-drawiomap-panel"/g' dashboard.json`, or by editing the dashboard JSON in Grafana). Panels that still reference the old `type` show "Panel plugin not found" until updated; all panel options and v4 binding configs stay compatible.

## Upgrade from 2.0.0

Version 2.0.0 read only the first numeric field of each data frame. Later versions read each numeric field as a series, so a binding can select more series than before. The binding config does not change, and no step is necessary to install the upgrade. Examine the panels whose queries return more than one numeric field in a frame: see [Upgrade from 2.0.0: wide frames](bindings.md#upgrade-from-200-wide-frames).

## Troubleshooting

**The panel shows "Panel plugin not found", and the Grafana log has these lines:**

```
Plugin is unsigned ... could not find a MANIFEST.txt
Skipping loading plugin due to problem with signature
Plugin validation failed ... has no signature
```

Grafana installed the zip, but it did not get `allow_loading_unsigned_plugins`. When the setting is in effect, the log has `Permitting unsigned plugin` after `Plugin is unsigned`, and the plugin loads. Check the setting:

1. The value is exactly `cloudru-drawiomap-panel`. To allow more plugins, separate the ids with commas and **no spaces**: `a-plugin,cloudru-drawiomap-panel`. Grafana does not remove the space after a comma, so in `a-plugin, cloudru-drawiomap-panel` the id ` cloudru-drawiomap-panel` does not match (seen on Grafana 12.4 and 13.2). The settings page shows the list without the spaces, so it does not show this problem.
2. In `grafana.ini`, the key is in the section `[plugins]`. With the Helm chart, put it in `grafana.ini` > `plugins`, or in `env` as `GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS`.
3. Grafana reads the setting only when it starts. Restart Grafana after you change it.
4. To see the list that Grafana uses, open **Administration > General > Settings** (or `GET /api/admin/settings`) and find `allow_loading_unsigned_plugins` in the section `plugins`.

**The panel shows "Panel plugin not found" in the development stack of this repository:** `dist/` has no built plugin. Run `npm run build` before `docker compose up`.
