# Browser Use

The agent can open a page, click controls, fill out forms, read the DOM and return screenshots as image results.

## Providers

| Row ID | Package | Role |
|---|---|---|
| `browser-use` | `@deepseek-ai/dsh-browser-use` | Registers one browser provider. |
| `browser-use-playwright` | `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` | Drives Chromium through Playwright MCP. Enabled by default. |
| `browser-use-chrome-devtools` | `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp` | Drives Chrome through Chrome DevTools MCP. Disabled by default. |

Only one provider can register at a time. If you enable a second provider, its row reports the registered provider and fails to load. To switch providers, enable the desired row, disable the other one and restart DSH.

## Configuration

```yaml
- id: browser-use-playwright
  name: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
  config:
    mode: launch
    headless: true
```

- With `mode: launch`, each session starts a browser. To reuse an open browser with its signed-in tabs, use `mode: attach` and provide an `endpoint`.
- Set `headless: false` to watch the browser.
- Playwright and Chrome automatically discover the browser on macOS, Linux and Windows. Set `executablePath` for a custom executable.
- Set `toolCallTimeoutMs` to override the MCP client's timeout for each tool call.

## Tools and screenshots

Tools such as `mcp__playwright-mcp__<tool>` use upstream descriptions and schemas. Screenshots require attachment storage and a model route that accepts image input. Otherwise the model receives the MCP image diagnostic as text.

## Session lifecycle

The browser connects when the session starts and stays available between turns. Reloading starts a fresh runtime without restoring cookies. Sessions have isolated browser state and cannot connect directly to one another. To turn off Browser Use, disable the bundle in Plugins or set all three rows to `disabled: true`.
