import type { RequestId } from "../ids/index.js";

export type JsonPrimitive = boolean | null | number | string;

export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export interface ApiMeta {
  readonly requestId: RequestId;
}

export interface ApiSuccess<Data extends JsonValue> {
  readonly data: Data;
  readonly meta: ApiMeta;
}

export interface ApiCollectionMeta extends ApiMeta {
  readonly nextCursor: null | string;
  readonly hasMore: boolean;
}

export interface ApiCollection<Item extends JsonValue> {
  readonly data: readonly Item[];
  readonly meta: ApiCollectionMeta;
}
