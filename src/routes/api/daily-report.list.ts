import { createFileRoute } from "@tanstack/react-router";
import { listDailyReports } from "@/lib/daily-report.server";

export const Route = createFileRoute("/api/daily-report/list")({
  server: {
    handlers: {
      GET: () => listDailyReports(),
    },
  },
});
