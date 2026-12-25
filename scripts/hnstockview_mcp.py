#!/usr/bin/env python3
"""Zero-dependency stdio MCP server for HnStockView local read-only API."""

from typing import Optional
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE_URL = os.environ.get("HNSTOCKVIEW_API_BASE", "http://127.0.0.1:60356").rstrip("/")
PROTOCOL_VERSION = "2024-11-05"

TOOLS = [
    {
        "name": "hn_symbols",
        "description": "Return the active symbol currently displayed in HnStockView UI, its cached ktype counts, and latest time_key values.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "hn_report",
        "description": "Generate a fast SQLite-only PA trading report (JSON + standard markdown) combining the user's active UI context (symbol/timeframe/anchor) with larger K-line timeframes (30m/60m/240m/1D/1W/1M), key levels, triggers, warnings, and persisted BUY/SELL marks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Optional symbol assertion; must match the active symbol displayed in UI."}
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "hn_snapshot",
        "description": "Fetch multi-timeframe summary (1m/5m/15m/30m/60m/240m/1D/1M) and daily quant summary for the active symbol currently displayed in UI.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Optional symbol assertion; must match the active symbol displayed in UI."}
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "hn_candles",
        "description": "Read cached candles for the active symbol currently displayed in UI. Supports incremental fetching via since=<time_key>.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Optional symbol assertion; must match the active symbol displayed in UI."},
                "ktype": {
                    "type": "integer",
                    "description": "1=1m, 10=3m, 6=5m, 26=10m, 7=15m, 8=30m, 9=60m, 14=120m, 29=180m, 15=240m, 2=1D, 3=1W, 4=1M",
                    "default": 1,
                },
                "limit": {"type": "integer", "description": "Max bars (1-2400)", "default": 120},
                "since": {"type": "integer", "description": "Only return bars with time_key > since (Unix ms)"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "hn_analysis",
        "description": "Run Rust period PA analysis plus daily quant and monthly summaries for the active symbol currently displayed in UI.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Optional symbol assertion; must match the active symbol displayed in UI."},
                "ktype": {"type": "integer", "default": 1},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "hn_indices",
        "description": "Fetch A-share (SSE, STAR50, ChiNext) and Japan/Korea (Nikkei225, TOPIX, KOSPI, KOSDAQ) indices.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "hn_sectors",
        "description": "Fetch Sina A-share sector capital-flow rankings.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dimension": {"type": "string", "enum": ["industry", "concept"], "default": "industry"}
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "hn_sector_series",
        "description": "Fetch intraday 1-minute sector net-inflow series persisted in local SQLite.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dimension": {"type": "string", "enum": ["industry", "concept"], "default": "industry"}
            },
            "additionalProperties": False,
        },
    },
]


def http_get(path: str, params: Optional[dict] = None) -> dict:
    url = f"{BASE_URL}{path}"
    if params:
        clean = {k: v for k, v in params.items() if v is not None}
        if clean:
            url = f"{url}?{urllib.parse.urlencode(clean)}"
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def call_tool(name: str, args: dict) -> dict:
    if name == "hn_symbols":
        return http_get("/api/symbols")
    if name == "hn_report":
        return http_get("/api/report", {"symbol": args.get("symbol")})
    if name == "hn_snapshot":
        return http_get("/api/snapshot", {"symbol": args.get("symbol")})
    if name == "hn_candles":
        return http_get(
            "/api/candles",
            {
                "symbol": args.get("symbol"),
                "ktype": args.get("ktype", 1),
                "limit": args.get("limit", 120),
                "since": args.get("since"),
            },
        )
    if name == "hn_analysis":
        return http_get("/api/analysis", {"symbol": args.get("symbol"), "ktype": args.get("ktype", 1)})
    if name == "hn_indices":
        return http_get("/api/indices")
    if name == "hn_sectors":
        return http_get("/api/sectors", {"dimension": args.get("dimension", "industry")})
    if name == "hn_sector_series":
        return http_get("/api/sector-series", {"dimension": args.get("dimension", "industry")})
    raise ValueError(f"Unknown tool: {name}")


def send(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def handle_request(msg: dict) -> None:
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "hnstockview-local", "version": "0.1.0"},
                },
            }
        )
    elif method in ("notifications/initialized", "initialized"):
        return
    elif method == "ping":
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif method == "tools/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
    elif method == "tools/call":
        name = params.get("name", "")
        arguments = params.get("arguments") or {}
        try:
            data = call_tool(name, arguments)
            send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}],
                        "isError": False,
                    },
                }
            )
        except (urllib.error.URLError, ValueError, KeyError, json.JSONDecodeError) as exc:
            send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": f"Error: {exc}"}],
                        "isError": True,
                    },
                }
            )
    elif req_id is not None:
        send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        )


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        handle_request(msg)


if __name__ == "__main__":
    main()
