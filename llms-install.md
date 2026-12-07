# Installing the Fundedlytics MCP server

Two options. Both need a Fundedlytics API key for tool calls: create one free at https://fundedlytics.com/account#keys
(ask the user for it; never invent one). `initialize` and `tools/list` work without a key.

## Option 1: remote server (no install)

Add this entry to the MCP settings file (for Cline: `cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "fundedlytics": {
      "type": "streamableHttp",
      "url": "https://fundedlytics.com/mcp",
      "headers": { "X-API-Key": "YOUR_FUNDEDLYTICS_KEY" }
    }
  }
}
```

## Option 2: local stdio server (Node 20 or later)

```json
{
  "mcpServers": {
    "fundedlytics": {
      "command": "npx",
      "args": ["-y", "fundedlytics-mcp"],
      "env": { "FUNDEDLYTICS_API_KEY": "YOUR_FUNDEDLYTICS_KEY" }
    }
  }
}
```

Nothing needs to be cloned or built. The npm package `fundedlytics-mcp` is the built form of this repo.

## Check that it works

Call `rank_firms` with `{ "kind": "best" }` or `rules` with `{ "firm": "tradeify" }`. A tool error that links to
https://fundedlytics.com/developers means the key is missing or wrong.
