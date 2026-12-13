/**
 * Built-in connector definitions for common collaboration services.
 *
 * These are declarative only: no network request is made until a caller uses
 * `connector.call`. Credentials are read from the named environment variable.
 *
 * @module legion/connector/presets
 */

import type { ConnectorDefinition } from "./types.js";

export const LINEAR_CONNECTOR: ConnectorDefinition = {
  id: "linear",
  name: "Linear",
  description: "Query and mutate Linear issues through the GraphQL API.",
  baseUrl: "https://api.linear.app/",
  auth: { kind: "header", name: "authorization", env: "LINEAR_API_KEY" },
  operations: {
    graphql: {
      method: "POST",
      path: "/graphql",
      description: "Run one GraphQL query or mutation; body must contain query and variables.",
      body: true,
    },
  },
};

export const NOTION_CONNECTOR: ConnectorDefinition = {
  id: "notion",
  name: "Notion",
  description: "Search and update Notion pages and databases.",
  baseUrl: "https://api.notion.com/v1/",
  auth: { kind: "bearer", env: "NOTION_API_KEY" },
  headers: { "notion-version": "2022-06-28" },
  operations: {
    search: {
      method: "POST",
      path: "/search",
      description: "Search pages and databases shared with the integration.",
      body: true,
    },
    query_database: {
      method: "POST",
      path: "/databases/{database_id}/query",
      description: "Query one database with optional filter and sorts.",
      body: true,
    },
    create_page: {
      method: "POST",
      path: "/pages",
      description: "Create a page under a parent page or database.",
      body: true,
    },
    retrieve_page: {
      method: "GET",
      path: "/pages/{page_id}",
      description: "Retrieve one page and its properties.",
    },
  },
};

export const FEISHU_CONNECTOR: ConnectorDefinition = {
  id: "feishu",
  name: "Feishu",
  description: "Send Feishu messages and read chat metadata.",
  baseUrl: "https://open.feishu.cn/open-apis/",
  auth: { kind: "bearer", env: "FEISHU_TENANT_TOKEN" },
  operations: {
    send_message: {
      method: "POST",
      path: "/im/v1/messages",
      description: "Send a message to a chat or user.",
      query: ["receive_id_type"],
      body: true,
    },
    list_chats: {
      method: "GET",
      path: "/im/v1/chats",
      description: "List chats visible to the app.",
      query: ["page_size", "page_token"],
    },
  },
};

export const DINGTALK_CONNECTOR: ConnectorDefinition = {
  id: "dingtalk",
  name: "DingTalk",
  description: "Send DingTalk robot messages.",
  baseUrl: "https://api.dingtalk.com/",
  auth: { kind: "header", name: "x-acs-dingtalk-access-token", env: "DINGTALK_ACCESS_TOKEN" },
  operations: {
    send_robot_message: {
      method: "POST",
      path: "/v1.0/robot/oToMessages/batchSend",
      description: "Send a one-to-one robot message.",
      body: true,
    },
  },
};

export const WECOM_CONNECTOR: ConnectorDefinition = {
  id: "wecom",
  name: "WeCom",
  description: "Send WeCom application messages.",
  baseUrl: "https://qyapi.weixin.qq.com/cgi-bin/",
  auth: { kind: "query", name: "access_token", env: "WECOM_ACCESS_TOKEN" },
  operations: {
    send_message: {
      method: "POST",
      path: "/message/send",
      description: "Send an application text or markdown message.",
      body: true,
    },
  },
};

export const TENCENT_DOCS_CONNECTOR: ConnectorDefinition = {
  id: "tencent-docs",
  name: "Tencent Docs",
  description: "Read Tencent Docs drive metadata.",
  baseUrl: "https://docs.qq.com/openapi/",
  auth: { kind: "bearer", env: "TENCENT_DOCS_TOKEN" },
  operations: {
    list_files: {
      method: "GET",
      path: "/drive/v2/files",
      description: "List files in a drive folder.",
      query: ["folder_id", "page_token", "page_size"],
    },
    get_file: {
      method: "GET",
      path: "/drive/v2/files/{file_id}",
      description: "Read one file's metadata.",
    },
  },
};

export const TENCENT_MEETING_CONNECTOR: ConnectorDefinition = {
  id: "tencent-meeting",
  name: "Tencent Meeting",
  description: "Create and inspect Tencent Meetings.",
  baseUrl: "https://api.meeting.qq.com/v1/",
  auth: { kind: "header", name: "x-tc-token", env: "TENCENT_MEETING_TOKEN" },
  operations: {
    create_meeting: {
      method: "POST",
      path: "/meetings",
      description: "Create a scheduled meeting.",
      body: true,
    },
    get_meeting: {
      method: "GET",
      path: "/meetings/{meeting_id}",
      description: "Read one meeting.",
      query: ["userid"],
    },
  },
};

/** Every preset, in display order. */
export const CONNECTOR_PRESETS: readonly ConnectorDefinition[] = [
  LINEAR_CONNECTOR,
  NOTION_CONNECTOR,
  FEISHU_CONNECTOR,
  DINGTALK_CONNECTOR,
  WECOM_CONNECTOR,
  TENCENT_DOCS_CONNECTOR,
  TENCENT_MEETING_CONNECTOR,
];
