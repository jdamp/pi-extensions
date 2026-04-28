import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";

interface LinkdingConfig {
  baseUrl: string;
  token: string;
}

function getConfig(): LinkdingConfig | { error: string } {
  const baseUrl = process.env["LINKDING_URL"];
  const token = process.env["LINKDING_TOKEN"];

  if (!baseUrl) return { error: "LINKDING_URL environment variable is not set." };
  if (!token) return { error: "LINKDING_TOKEN environment variable is not set." };

  return { baseUrl: baseUrl.replace(/\/$/, ""), token };
}

async function linkdingFetch(
  config: LinkdingConfig,
  path: string,
  options: RequestInit = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const url = `${config.baseUrl}${path}`;
  const response = await fetch(url, {
    ...options,
    signal,
    headers: {
      Authorization: `Token ${config.token}`,
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Linkding API error ${response.status}: ${body}`);
  }

  return response.json();
}

export default function linkdingExtension(pi: ExtensionAPI) {
  // ── Tool: get bookmarks ────────────────────────────────────────────────────

  pi.registerTool({
    name: "linkding_get_bookmarks",
    label: "Get Bookmarks",
    description:
      "Retrieve bookmarks from Linkding. Pass `id` to fetch a single bookmark by ID, or use `query`, `limit`, and `offset` to search/list bookmarks.",
    promptSnippet: "Retrieve one or more Linkding bookmarks by ID or search query",
    promptGuidelines: [
      "Use linkding_get_bookmarks when the user asks to find, search, or retrieve bookmarks from their Linkding instance.",
    ],
    parameters: Type.Object({
      id: Type.Optional(Type.Number({ description: "Bookmark ID for single-bookmark retrieval" })),
      query: Type.Optional(Type.String({ description: "Search phrase to filter bookmarks" })),
      limit: Type.Optional(Type.Number({ description: "Max number of results (default 100)" })),
      offset: Type.Optional(Type.Number({ description: "Index from which to start returning results" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      const config = getConfig();
      if ("error" in config) {
        throw new Error(config.error);
      }

      let data: unknown;
      if (params.id !== undefined) {
        data = await linkdingFetch(config, `/api/bookmarks/${params.id}/`, {}, signal);
      } else {
        const qs = new URLSearchParams();
        if (params.query) qs.set("q", params.query);
        if (params.limit !== undefined) qs.set("limit", String(params.limit));
        if (params.offset !== undefined) qs.set("offset", String(params.offset));
        const queryString = qs.toString() ? `?${qs.toString()}` : "";
        data = await linkdingFetch(config, `/api/bookmarks/${queryString}`, {}, signal);
      }

      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: { data },
      };
    },
  });

  // ── Tool: create bookmark ──────────────────────────────────────────────────

  pi.registerTool({
    name: "linkding_create_bookmark",
    label: "Create Bookmark",
    description:
      "Create a new bookmark in Linkding. If the URL is already bookmarked, the existing bookmark is silently updated. " +
      "Omitting `title` and `description` causes Linkding to auto-scrape them from the page.",
    promptSnippet: "Save a new URL as a Linkding bookmark",
    promptGuidelines: [
      "Use linkding_create_bookmark when the user wants to save, bookmark, or add a URL to their Linkding instance.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "URL to bookmark" }),
      title: Type.Optional(Type.String({ description: "Bookmark title (auto-scraped if omitted)" })),
      description: Type.Optional(Type.String({ description: "Bookmark description (auto-scraped if omitted)" })),
      notes: Type.Optional(Type.String({ description: "Personal notes for the bookmark" })),
      tag_names: Type.Optional(
        Type.Array(Type.String(), { description: "List of tag names to assign" }),
      ),
      is_archived: Type.Optional(Type.Boolean({ description: "Save directly to the archive" })),
      unread: Type.Optional(Type.Boolean({ description: "Mark as unread" })),
      shared: Type.Optional(Type.Boolean({ description: "Share the bookmark publicly" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      const config = getConfig();
      if ("error" in config) {
        throw new Error(config.error);
      }

      const body: Record<string, unknown> = { url: params.url };
      if (params.title !== undefined) body["title"] = params.title;
      if (params.description !== undefined) body["description"] = params.description;
      if (params.notes !== undefined) body["notes"] = params.notes;
      if (params.tag_names !== undefined) body["tag_names"] = params.tag_names;
      if (params.is_archived !== undefined) body["is_archived"] = params.is_archived;
      if (params.unread !== undefined) body["unread"] = params.unread;
      if (params.shared !== undefined) body["shared"] = params.shared;

      const data = await linkdingFetch(
        config,
        "/api/bookmarks/",
        { method: "POST", body: JSON.stringify(body) },
        signal,
      );

      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: { data },
      };
    },
  });

  // ── Tool: tags ─────────────────────────────────────────────────────────────

  pi.registerTool({
    name: "linkding_tags",
    label: "Linkding Tags",
    description:
      "List existing tags or create a new tag in Linkding. Use action `list` to retrieve tags, `create` to add a new one.",
    promptSnippet: "List or create tags in Linkding",
    promptGuidelines: [
      "Use linkding_tags when the user wants to view available tags or create a new tag in their Linkding instance.",
    ],
    parameters: Type.Object({
      action: Type.Unsafe<"list" | "create">({ type: "string", enum: ["list", "create"] }),
      name: Type.Optional(Type.String({ description: "Tag name (required when action is `create`)" })),
      limit: Type.Optional(Type.Number({ description: "Max number of results for `list` (default 100)" })),
      offset: Type.Optional(Type.Number({ description: "Offset for `list` pagination" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      const config = getConfig();
      if ("error" in config) {
        throw new Error(config.error);
      }

      let data: unknown;

      if (params.action === "create") {
        if (!params.name) {
          throw new Error("`name` is required when action is `create`.");
        }
        data = await linkdingFetch(
          config,
          "/api/tags/",
          { method: "POST", body: JSON.stringify({ name: params.name }) },
          signal,
        );
      } else {
        const qs = new URLSearchParams();
        if (params.limit !== undefined) qs.set("limit", String(params.limit));
        if (params.offset !== undefined) qs.set("offset", String(params.offset));
        const queryString = qs.toString() ? `?${qs.toString()}` : "";
        data = await linkdingFetch(config, `/api/tags/${queryString}`, {}, signal);
      }

      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: { data },
      };
    },
  });
}
