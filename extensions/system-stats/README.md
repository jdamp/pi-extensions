# System Stats Extension

A pi coding agent extension that provides system statistics via a custom tool callable by the LLM.

## Installation

This extension is part of the `pi-extensions` repository workspace.

## Features

- **`system_stats` tool**: Returns current system metrics including:
  - OS Platform and Release
  - Total Memory and Free Memory
  - Uptime
  - Number of CPU cores

This tool can be used by the agent to investigate environment constraints or current load.