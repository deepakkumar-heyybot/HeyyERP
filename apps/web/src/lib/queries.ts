import { queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "../api/client";

export const qualityQueueOptions = queryOptions({
  queryKey: ["quality", "queue"],
  queryFn: () => unwrap(api.GET("/api/v1/quality/queue")),
  staleTime: 30_000,
});
