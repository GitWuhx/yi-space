# Third-party notices

## OpenAI Codex

YiSpace uses OpenAI Codex and its SDK. The TypeScript definitions in
`src/main/runtime/protocol/` are generated from the Codex app-server protocol.
Codex is licensed under Apache-2.0. The license and upstream notices are in
[`codex-LICENSE`](./assets/licenses/codex-LICENSE) and
[`codex-NOTICE`](./assets/licenses/codex-NOTICE).

## Tencent openclaw-weixin

The WeChat iLink protocol adapter in `src/main/connections` references the QR
login, request headers, context-token handling and text message protocol in
Tencent's `@tencent-weixin/openclaw-weixin` 2.4.10, via the local
`Yi.Tools/swtich` reference implementation. The MIT copyright and license are
included in `assets/licenses/openclaw-weixin-LICENSE` and distributed with the app.

## qrcode-generator

QR images are generated locally with `qrcode-generator` 1.4.4 by Kazuhiko Arase,
under the MIT license. The license is included in
`assets/licenses/qrcode-generator-LICENSE`. QR content is not sent to a separate
image generation service.

## Lorelei cartoon avatars

The seven bundled contact avatars use the Lorelei illustration set by Lisa
Wischofsky, released under CC0 1.0 Universal, via DiceBear 9.x. The selected
artwork sources and color/accessory choices are documented in
`assets/licenses/avatar-credits.md`. The SVGs are bundled and loaded offline.

## highlight.js

Code syntax highlighting uses highlight.js 11.11.1 under the BSD-3-Clause license,
included in `assets/licenses/highlight.js-LICENSE`.

## Codex agent icon

The terminal and ACP views use the monochrome OpenAI mark from LobeHub Icons, as represented in Octopus's agent icon catalog. The MIT license is included in `assets/licenses/lobehub-icons-LICENSE`.
