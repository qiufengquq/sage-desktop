import type {
  ApiResult,
  ReferenceOverview,
  ReferenceQuery,
  ReferenceQueryResult,
  RequestOptions,
} from "@/types";
import { queryReference, referenceOverview } from "@/data/reference";
import { latency } from "@/services/mock/base";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * 英语规范库：分级语法与核心词表。
 *
 * mock 直接读 `src/data/reference`（规范数据的事实源），
 * backend 读 SQLite 中由内容包同步的同名字段，两种来源返回同一形状。
 */
export function getOverview(options: RequestOptions = {}): Promise<ApiResult<ReferenceOverview>> {
  return serve(
    COMMANDS.referenceOverview,
    async () => {
      await latency(options.signal);
      return referenceOverview();
    },
    { request: options },
  );
}

export function query(
  input: ReferenceQuery = {},
  options: RequestOptions = {},
): Promise<ApiResult<ReferenceQueryResult>> {
  const args: Record<string, unknown> = {};
  if (input.level) args.level = input.level;
  if (input.kind) args.kind = input.kind;
  if (input.keyword) args.keyword = input.keyword;
  if (input.limit !== undefined) args.limit = input.limit;

  return serve(
    COMMANDS.referenceQuery,
    async () => {
      await latency(options.signal);
      return queryReference(input);
    },
    { args, request: options },
  );
}
