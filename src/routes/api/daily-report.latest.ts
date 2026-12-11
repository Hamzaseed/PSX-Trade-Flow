import { createFileRoute } from "@tanstack/react-router";
import { getLatestDailyReport } from "@/lib/daily-report.server";

export const Route = createFileRoute("/api/daily-report/latest")({
  server: {
    handlers: {
      GET: () => getLatestDailyReport(),
    },
  },
});
