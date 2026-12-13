import type { Branded } from "../kernel/brand.js";

export type AttachmentId = Branded<string, "AttachmentId">;

export interface AttachmentRecord {
  id: AttachmentId;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: number;
}

export interface AttachmentStoreOptions {
  directory?: string;
  maxBytes?: number;
}

export interface ImageInfo {
  mimeType: string;
  width: number;
  height: number;
}
