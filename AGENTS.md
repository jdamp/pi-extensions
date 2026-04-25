# Agent Instructions

This repository contains multiple pi coding agent extensions. As an agent working on this repository, you must adhere to the following rules:

## Inventory Management
Whenever adding, removing, or modifying an extension, keep the inventory table in the root `README.md` updated. The table must contain the extension name (as a link to its folder) and a very brief description.

## Extension Structure
Each extension must be placed in its own individual directory under `extensions/` and follow this structure:

- `README.md`: Documentation for the extension
- `package.json`: Contains NPM dependencies and the `"pi": { "extensions": ["./index.ts"] }` definition
- `index.ts`: The top-level entry point for the extension
- `...`: Any additional source files required
- `tests/...`: Tests for the extension (if required)

When creating a new extension, always ensure you configure it as a standard package and update the main inventory.