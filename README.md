# Compact Prompt Form

Compact single-line composer for BB that expands for editing and stays open through menu and window changes.

## What you get

- A compact, single-line composer by default with tighter padding while focused.
- The composer shrinks in sync with mouse or trackpad scrolling over the first 100 px (longer for tall drafts). Scrolling back to the bottom reopens without taking focus. Clicking the conversation leaves the composer alone. The collapse button keeps it folded until you return to the editor.
- Settings in **Settings → Plugins → Compact Prompt Form** to turn the plugin off, disable compact-by-default sizing, or disable auto-collapse.
- Desktop-only auto-collapse: BB's own compact layout on phones and narrow windows is left alone.

## How it works

The plugin adds root-level attributes from its settings and a composer state anchor; a content script applies the compact and auto-collapse classes to BB's composer without changing how messages are sent. It uses no external services and makes no network requests.

## Requirements

BB 0.50 or newer with Plugin SDK 0.6.157 or newer.

## Development

```sh
npm install
npm run typecheck
bun test
npm run build
```
