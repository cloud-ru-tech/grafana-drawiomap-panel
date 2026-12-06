# Security of the draw.io editor

Date: 2026-10-17. draw.io 32.4.1. Tested on Grafana 12.4.13 and 13.2.4.

## Threat

Dashboard editors write diagrams (panel UI, API, provisioning). Editors and admins open the draw.io editor. Viewers
never load draw.io. A diagram can contain HTML labels, links and images. A bug in the draw.io sanitizer can run
script from a diagram in the editor frame. If that frame has the Grafana origin, the script can use the session of
the user who opens the editor: it can read the Grafana page, call the Grafana API, and read the Grafana
localStorage. An editor can then attack an admin (stored XSS).

## Decision

The bundled editor runs in an **opaque origin**. Script in the editor frame cannot use the Grafana page, the Grafana
cookies, the Grafana storage or the Grafana API, also when draw.io has a bug. The frame talks to the panel only
through one message channel with a fixed protocol.

The plugin does not offer the bundled editor on the Grafana origin. The opaque-origin frame works on Grafana 12.4 and
13.2, with and without the frontend sandbox, with `content_security_policy = true`, and with `app_sub_url`. A
same-origin fallback would only add risk.

## How the isolation works

| Part                                                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | File                                                                                |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `<iframe srcdoc>`                                                   | Grafana sends `X-Frame-Options: deny` for plugin files, so the frame cannot load `drawio/index.html`. A srcdoc document is not subject to `X-Frame-Options`. The document holds preload links for the scripts that draw.io adds later (`EDITOR_PRELOADS`) and loads the default text resource script (`resources/dia.txt.js`) at the start. They carry the CSP nonce. They only start the downloads earlier: draw.io runs the same files from the same base.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `src/editor/target.ts`                                                              |
| `sandbox="allow-scripts allow-popups allow-downloads allow-modals"` | No `allow-same-origin`: the document has an opaque origin (`window.origin === 'null'`). No `allow-top-navigation`, no `allow-popups-to-escape-sandbox`, no `allow-forms`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `src/editor/target.ts` (`EDITOR_SANDBOX`)                                           |
| `<base href=".../public/plugins/simnv-drawiomap-panel/drawio/">`    | Absolute URLs for all draw.io files. Scripts, styles and images load cross-origin. Grafana sends no `Cross-Origin-Resource-Policy`, so the browser does not block them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `src/editor/target.ts`                                                              |
| CSP `<meta>`                                                        | draw.io can load files only from `drawio/` (plus `data:` and `blob:`). Frames, objects and forms are blocked. The frame also inherits the Grafana CSP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `src/editor/target.ts` (`editorCsp`)                                                |
| Text resources as scripts                                           | XHR from an opaque origin to Grafana fails (no CORS). The vendor script converts `resources/dia*.txt` to `resources/dia*.txt.js`. The shim loads the script file when draw.io requests the text file, and finishes the XHR without a network request. The srcdoc loads `resources/dia.txt.js` before draw.io asks for it. It is the only language file: the vendor script removes the other 58 (see Trade-offs).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `scripts/vendor-drawio.sh`, `src/editor/drawio-shim.js`                             |
| Message channel                                                     | See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `src/editor/protocol.ts`, `src/editor/drawio-shim.js`, `src/editor/DrawioModal.tsx` |
| Image files for the export                                          | The frame cannot read image bytes of `drawio/img` (no CORS), but the export must embed images as `data:` URLs. The frame asks the panel through the channel. The panel reads only image files (png, gif, jpg, svg, webp) inside `drawio/`, without credentials and without redirects, up to 10 MB (checked against `Content-Length` before buffering and again on the bytes), capped at 8 requests in flight and 256 per editor modal open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `src/editor/files.ts`, `src/editor/DrawioModal.tsx`                                 |
| Compressed pages of the export                                      | The xmlsvg export of draw.io compresses the pages of its xml (deflate-raw, base64) whatever the `compressXml` setting, and the SVG and the xml of one reply are one snapshot of the graph. The panel inflates the pages of that reply with the browser (`DecompressionStream`), before it stores the diagram. Limits: 16 MB of compressed text for one page and 64 MB of inflated bytes for the file. The input goes into the stream in writes of at most 4 KB, and the reader counts the output before the next write: Chromium inflates the whole output of one write at once, and deflate expands at most about 1032:1, so a bomb stops at the limit plus about 4 MB. `tests/inflate.spec.ts` runs the module in Chromium on a 256 MB bomb with an 8 MB limit, with the stream instrumented: no write is over 4 KB, the writes stop before half of the compressed input went in, the output counted at the stop is under the limit plus 4 MB, and both ends of the stream are aborted. The inflated text must parse as one `<mxGraphModel>` element with no declaration, DTD or comment before it (the text goes inside `<diagram>` as it is), and the assembled file must parse. A failure stores nothing and the editor shows the reason. Nothing else is inflated: a compressed page in a saved panel stays as it is. | `src/editor/inflate.ts`                                                             |

### Message channel

The Grafana frontend sandbox does not let the plugin read `iframe.contentWindow` (it throws `iframe.contentWindow is
not allowed in sandboxed plugins`). It also throws `SecurityError` on `event.source` for a cross-origin frame. So
the panel cannot compare the sender with the frame window, and it cannot reply to the frame window. A transferred
`MessagePort` works with and without the sandbox. The channel uses it:

1. Each editor modal makes a new random 128-bit token (`crypto.getRandomValues`) and writes it into the srcdoc
   (`<meta name="dmap-channel">`).
2. The shim in the frame makes a `MessageChannel` and sends one hello `{"dmapHello": <token>}` to the panel. The hello
   transfers one port.
3. The panel accepts the port only if `event.origin === 'null'`, the token is correct, and the hello has exactly one
   port. If the panel can read the frame window and the sender (no frontend sandbox), the sender must also be the
   frame window. There is no "first sender wins" rule: a message without the token never binds.
4. After that, protocol messages and replies go only through the port. The panel does not post anything to a window.
5. In the frame, the shim sets `window.parent` to the port. draw.io sends with `window.parent.postMessage` and accepts
   messages whose source is `window.parent`, so draw.io talks only through the port.

Only the frame and script on the Grafana page can read the token. Script on the Grafana page already has full access.

The plugin has no external editor. An `editorUrl` value that an older version saved is ignored.

## What script in the bundled editor frame can do

| Action                                | Result                                                                                                                                                                | Proof                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Read `window.top.document`            | `SecurityError`                                                                                                                                                       | `tests/editor.spec.ts`                      |
| Read `document.cookie`                | `SecurityError`                                                                                                                                                       | `tests/editor.spec.ts`                      |
| Use `localStorage`                    | `SecurityError`                                                                                                                                                       | `tests/editor.spec.ts`                      |
| `fetch` a plugin file (CSP allows it) | `TypeError` (no CORS)                                                                                                                                                 | `tests/editor.spec.ts`                      |
| `fetch` the Grafana API               | blocked by the CSP `<meta>`. Without the CSP: no CORS, so the frame cannot read the answer                                                                            | manual check (CSP violation in the console) |
| Send protocol messages                | yes: this is the editor. A save stores the diagram in the panel options. The panel sanitizes the SVG (`src/render/sanitize.ts`).                                      | `src/editor/protocol.ts`                    |
| Read files through the panel          | only image files inside `drawio/`. These are public plugin files.                                                                                                     | `src/editor/files.test.ts`                  |
| Open a popup                          | yes. The popup inherits the sandbox (no `allow-popups-to-escape-sandbox`).                                                                                            | browser rule, not tested                    |
| Navigate the frame                    | yes. The new document is also sandboxed and has no channel. With a copy of the token it can open a channel, but it gets nothing that the frame does not have already. | analysis, not tested                        |
| Read the CSP nonce, send data out     | yes (accepted, see below). It can read the page CSP nonce from its own DOM, and it can send data out through a popup or a navigation.                                 | analysis, not tested                        |

`allow-popups` is an accepted trade-off. draw.io opens help pages and links in a new window, so the sandbox keeps it.
The preload scripts of the srcdoc carry the CSP nonce of the Grafana page, so script in the frame can read the nonce
from its own DOM. The nonce does not give access to the Grafana page: the frame has an opaque origin. It only helps a
second bug that injects HTML into the Grafana page during the same page load. The CSP `<meta>` blocks `fetch` and
XHR to every address outside the bundled editor path, `data:` and `blob:` (the inherited Grafana CSP and CORS also
apply), but no CSP rule blocks a popup or a navigation. Script in the frame can put the data that it has (the diagram in
the editor) into the URL of a popup or of a navigation, and so send it to another host. The frame has no Grafana
session, no Grafana API and no other panel data, so it can only send the diagram that the user opened.

## Diagram content in view mode

`src/render/sanitize.ts` cleans every diagram before the panel shows it. Besides DOMPurify and the structural rules
(`<switch>` image fallbacks, `<use>` with no local reference, `<style>` elements), it removes four more kinds of
content. A hook on a DOMPurify instance of the sanitizer removes the attributes. The hook only removes attributes, so
every attribute that it keeps still takes the normal DOMPurify checks.

The structural rules see two trees: the XML tree of the input, where names keep their case, and the tree that the HTML
parser of DOMPurify makes, where names are in lower case. A rule that only runs on the XML tree can miss `<SWITCH>`,
and the next sanitize then changes the output. So the `<switch>` rule is case-insensitive and runs on both trees, and
the `<use>`, `<style>` and diagram copy (`content`) rules run on the lowercased tree. The output is a fixed point of
the sanitizer.

- **data-\* attributes.** The panel reads only `data-cell-id` and `data-meta-*` from a diagram. The panel writes other
  data-\* names on its own elements (for example `data-dmap-control`, `data-tooltip-open`, `data-dmap-legend-row`,
  `data-dmap-chart`, `data-plugin-sandbox`). A diagram that carries such a name could look like a panel element, so
  the sanitizer removes every data-\* attribute outside the allowlist. draw.io needs no other data-\* attribute to
  draw a diagram.
- **Remote image URLs.** View mode loads nothing from another host for a diagram. The `href` and `xlink:href` of an
  `<image>` or an `<feImage>` stay only when they are an embedded `data:image/...` URL (the scheme and the type in
  any case; the output has the scheme in lower case) or a local `#fragment`. The sanitizer removes every other URL (`https:`, `http:`, `//host`, a relative
  path). The element stays, with no image. The export of the editor embeds the image files of `drawio/` as `data:` URLs, so these images still show.
  The HTML of a label (inside a `foreignObject`) follows the same rule: the `src` of an `<img>` stays only when it is
  a `data:image/...` URL, and the sanitizer removes every `srcset` (on `<img>` and `<source>`) and every `background`
  attribute, because they can load an image from another host.
- **External URLs in CSS.** The sanitizer removes a `style` attribute when it references anything that is not a
  local `#id`: a `url()` (also when it has no closing parenthesis), `@import`, `image-set()`, `-webkit-image-set()`,
  `src()` and `image()` (these take plain strings). A backslash removes the style too: a CSS escape can spell any of
  these names (`u\72 l(`). draw.io does not write a backslash in a style. The same check applies to the SVG
  presentation attributes that take a `url()`: `fill`, `stroke`, `filter`, `clip-path`, `mask`, `marker`,
  `marker-start`, `marker-mid`, `marker-end`, `cursor` and `color-profile`. Colours, `none` and `url(#id)` stay.
- **References to other documents.** On an element that is not a link (`<a>`, `<area>`), an `href` or `xlink:href`
  stays only when it is a local `#fragment` (images: see above). This covers `<use>`, gradients, patterns and
  `<textPath>`. A link keeps its `href`, and DOMPurify checks its scheme.

## Theme variables of the SVG

The sanitizer removes every `<style>` element: a stylesheet applies to the whole page. draw.io 32 (auto theme) writes
the label background as `fill: var(--ge-adaptive-bg, #ffffff)` and defines the variable in one `<style>` element. Without
the definition, a chip stays white in the dark theme.

Before the sanitizer removes the `<style>` elements, `src/render/themeVars.ts` reads custom-property declarations
only. It does not keep any CSS text. The sanitizer writes the accepted variables into the `style` attribute of the svg
root. `light-dark()` follows the `color-scheme` that the panel sets on the root from the Grafana theme. The popup stage
uses the same path (`useStage`).

A declaration passes only when all of these are true:

- The name matches `--ge-[a-z0-9-]+`.
- It is in a rule whose selector is exactly `#<id of the svg root>`. The rule can be inside
  `@supports (color: light-dark(<hex>, <hex>))`. Other selectors, other at-rules and text that the parser cannot read
  are ignored (the scan stops at the first text it cannot read).
- The value is a plain colour or `light-dark(<plain colour>, <plain colour>)`. A plain colour is `#` hex (3, 4, 6 or 8
  digits), `rgb()` or `rgba()` with numbers, or one of a short list of colour names.
- A `var(--ge-x, <plain colour>)` in a colour position uses the value of `--ge-x` when an accepted declaration with a
  plain colour value sets it. Otherwise it uses the fallback. The fallback cannot hold a second `var()`, and a variable
  that was itself set from a `var()` is not read again (one level).

The parser rejects a style element longer than 4096 characters, a style element with a backslash or a comment, more
than 8 style elements and more than 16 declarations. `url(`, `expression`, `image-set`, `attr(`, `calc(`, `!important`,
`;` or `}` in a value, and nested functions all fail the colour grammar.

Why this is safe: the parser output is a closed set of colour strings. No selector, no other property, no URL and no
rule reaches the page, so a diagram cannot restyle Grafana or load a resource through this path. A custom property on
the svg root can only change the colour of an inline `var(--ge-*)` use inside the same svg.

## Cache of the sanitized SVG

`sanitizeSvg` keeps its result in a module-level cache: at most 8 entries and 16 MiB of output (2 bytes for each
UTF-16 character). One diagram with up to 8 million characters of output fits; a larger output is not stored, and
the least recently used entries go first when the cache is full. The key is the exact input string, compared by full
string equality, so no other diagram can reach a stored output. The key has no `SANITIZER_VERSION` prefix: the cache
lives in the sanitizer module, so the code that reads an entry is the code that stored it, and a prefix would copy
each input. The input strings have a budget of their own, 32 MiB: the panel options hold the current input, but an
entry keeps an old input alive after an edit. One xmlsvg export with up to 16 million characters of input fits (its
diagram copy and PNG fallbacks make the input much longer than the output). The cache holds
strings and numbers only, never a DOM node: each mount parses its own copy, and a hit returns copies of the counts and
warnings. A hit returns what `sanitizeSvgUncached` returns for that input. A change to `PURIFY_CONFIG` or to a sanitizer
step needs a new `SANITIZER_VERSION` (a test pins a digest of the options). Tests: `src/render/sanitizeCache.test.ts`.

## Input of DOMPurify

The sanitiser serialises the DOM of the structural pass to XML and gives DOMPurify the **string**. DOMPurify parses it
with the HTML parser, so it checks the same tree that the stage builds at mount time (`<template>.innerHTML`, see
`src/render/svgStage.ts`). A Node input (DOMPurify copies the XML tree with `importNode` and skips its parse) was
measured on 2026-11-03 in Chromium: it saves 10 to 12 % of sanitise plus mount (1 ms at 72 KB, 59 ms at 3.6 MB) and
changes the output of 10 of 43 hostile inputs. None of the changes is weaker, but DOMPurify would check a tree that
differs from the tree of the mount. The gain is too small for that. `IN_PLACE` would run the checks inside the XML
document, where `innerHTML` serialises differently, so the mXSS checks of DOMPurify do not work as designed. Do not
use it. The hostile inputs are in `src/render/sanitize.test.ts`.

## Card links

The `url` of a class, the `drilldown` rows and the `url` of another card row are templates. All three take the same
steps and the same check. The panel fills the cell values (percent-encoded and shielded), runs `replaceVariables`,
then checks the final text (`src/binding/url.ts`). It shows a relative URL, an `http` or `https` URL, and an `ssh://`
URL. Every other scheme is not shown. A row link has `rel="noopener noreferrer"`, as the footer links.

The Grafana data links of a field (`field.getLinks()`) take the same check before they go into the card footer
(`src/interact/cardModel.ts`). Grafana fills them from series values too, so a `javascript:` or `data:` link, or an
`ssh://` link that a client could read as options, is not shown.

An `ssh://` link starts the SSH client of the viewer's system after a click and the prompt of the browser. A value of a
series label can come from a party with less privilege than the dashboard editor, so the check refuses an `ssh` URL
that a client could read as options. Only `ssh://[user@]host[:port]` is shown: the user and the host (after percent
decoding) are names or addresses that do not start with `-`; a password, a path, a query, a fragment and `ssh:` without
`//` are refused. The link opens in the current tab, because
a new tab would stay blank. Accepted risk: a browser with no handler for `ssh` can show an error page in that tab.

## Trade-offs

- draw.io cannot save its settings (`.drawio-config`) between two opens: the opaque origin has no localStorage.
  Before, draw.io wrote them into the Grafana localStorage.
- The UI language is English. draw.io uses the browser language only on its own hosts. The language menu (Extras >
  Language) exists only when `localStorage` works, and the opaque-origin frame has none (`tests/editor.spec.ts` checks
  this). The plugin never sets `lang`. So the vendor script removes the other language files
  (`resources/dia_<lang>.txt`, 8 MB). A future `lang` parameter needs them back: run `scripts/vendor-drawio.sh --full`
  or change the script.
- The vendor script also removes standalone copies that only `dev=1` loads (`mxgraph/mxClient.js`, `js/elk`,
  `js/mermaid`, `js/orgchart`) and source folders whose code is already inside `js/app.min.js` or
  `js/extensions.min.js` (`js/libavoid-js`, `js/vsd`, `js/jszip`, `js/deflate`, `js/sanitizer`, `js/cryptojs`,
  `js/rough`, `js/freehand`, `js/spin`), and jQuery (Trello only). The LGPL `LICENSE` of libavoid stays. A file goes
  into this list only after a check that no code path of the embed loads it: ELK and Mermaid layouts, org chart,
  rough (sketch) style, freehand, VSDX import and PNG/SVG/XML export gave no 404 and no new console error.
- Images in diagrams: the export embeds the image files of `drawio/` through the panel. Images on other hosts stay as
  URLs in the stored diagram, and the panel sanitizer removes them in view mode (see "Diagram content in view mode").
  To show such an image, embed it in the diagram.
- The panel answers file requests of the frame. This adds code on the panel side. The URL check uses the URL parser
  (it removes dot segments, also `%2e%2e`), a prefix check on `drawio/`, and a list of image types.
- Plugin CDN (not tested): scripts and images load cross-origin and need no CORS. The panel reads export images with
  `fetch`, which needs CORS on the CDN, and the Grafana CSP must allow the CDN in `connect-src`. Without that, images
  stay as URLs.
- **Fit height** (`src/stage/gridHeight.ts`) reads `window.__grafanaSceneContext`, the scene of the dashboard, and
  writes the height of the grid item of its own panel. It is not a public Grafana API. It runs only on a click of the
  button in dashboard edit mode, it writes one integer (`height`) on the item whose body is the panel with this
  panel id, and it checks the shape of every object it reads. A shape that differs, or a frontend sandbox that hides
  the global, gives no button. The change goes through the dashboard save like a drag of the panel: the user saves it.

## Accepted audit findings

State: `npm audit` after the update to ESLint 10, TypeScript 6, Vitest 5 and jsdom 31 (2026-11-09) shows 26 findings
(2 low, 17 moderate, 7 high, 0 critical).
None of them is in the plugin zip, except where the text says so. The bundled `dompurify` is 3.4.17 and has no
finding. Run `npm audit` again before each release and update this table.

| Package                                                                                                                                                                                                      | Severity       | Why we accept it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | What clears it                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `@grafana/data`, `@grafana/ui`, `@grafana/runtime`, `@grafana/i18n`                                                                                                                                          | high, moderate | They are Grafana externals. The zip does not contain them. Grafana gives its own copy to the plugin at run time. We pin 12.4.x to build against the oldest API that we support.                                                                                                                                                                                                                                                                                                                                                                                         | Move to `@grafana/*` 13.x. This drops Grafana 12.3 and 12.4. Not planned. |
| `dompurify` (under `@grafana/data`)                                                                                                                                                                          | high           | The copy of `@grafana/data` is an external. The bundled copy that the SVG sanitiser uses is the top-level 3.4.17.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Same as the row above.                                                    |
| `moment`, `react-use`, `js-cookie`, `uuid`, `immutable`, `react-router`, `react-router-dom-v5-compat`                                                                                                        | high, moderate | They come only through `@grafana/data` and `@grafana/ui`, which are externals. The zip does not contain them.                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Same as the first row.                                                    |
| `eslint`, `@eslint/config-array`, `@eslint-community/eslint-utils`, `eslint-plugin-react`, `eslint-plugin-jsdoc`, `@typescript-eslint/*`, `@grafana/eslint-config`, `@grafana/i18n` (lint part), `minimatch` | moderate       | Lint tools. They run only on this repository. All findings come from one `minimatch` advisory (denial of service through a crafted glob pattern, fixed in 11.0.1). ESLint 10.14 and `@typescript-eslint/typescript-estree` 8.72.1 (the latest versions) depend on `minimatch` 10.2.x. Our glob patterns are fixed strings in `eslint.config.mjs`, so no untrusted pattern gets to `minimatch`. We do not force `minimatch` 11 with `overrides`: ESLint uses it to match the `files` and `ignores` of the config, and a different match can stop rules without an error. | New ESLint and `typescript-eslint` versions that use `minimatch` 11.      |
| `fork-ts-checker-webpack-plugin`, `deepmerge`                                                                                                                                                                | low            | Build tool. It runs only on this repository. The zip does not contain it. The latest version (9.1.0) still uses `deepmerge`.                                                                                                                                                                                                                                                                                                                                                                                                                                            | A new `fork-ts-checker-webpack-plugin`.                                   |

`npm audit fix --force` would install old versions of the tools (a downgrade). Do not run it.

## Test results

Baseline: 2026-10-17. `tests/editor.spec.ts` has 2 tests: edit and save with the isolation probes, and image
embedding. The sandbox, CSP and sub-path rows use the services of the compose profile `isolation`
(`docker compose --profile isolation up -d --wait <service>`, see `docker-compose.yaml`). Each row is one run of
`GRAFANA_URL=<url> npx playwright test tests/editor.spec.ts` as part of the full e2e run (see `docs/acceptance.md`).
"3 passed" is the login setup and the 2 editor tests.

| Grafana | Setting                          | URL                           | Editor tests |
| ------- | -------------------------------- | ----------------------------- | ------------ |
| 12.4.13 | default                          | http://localhost:3012         | 3 passed     |
| 13.2.4  | default                          | http://localhost:3013         | 3 passed     |
| 12.4.13 | frontend sandbox                 | http://localhost:3122         | 3 passed     |
| 13.2.4  | frontend sandbox                 | http://localhost:3123         | 3 passed     |
| 13.2.4  | `content_security_policy = true` | http://localhost:3133         | 3 passed     |
| 13.2.4  | frontend sandbox + CSP           | http://localhost:3143         | 3 passed     |
| 13.2.4  | `app_sub_url = /grafana`         | http://localhost:3153/grafana | 3 passed     |

The design record is `docs/adr/0001-bundled-editor-opaque-origin.md`.
