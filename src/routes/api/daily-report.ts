import { createFileRoute } from "@tanstack/react-router";
import { getDailyReport, postDailyReport } from "@/lib/daily-report.server";

export const Route = createFileRoute("/api/daily-report")({
  server: {
    handlers: {
      POST: ({ request }) => postDailyReport(request),
      GET: ({ request }) => {
        const date = new URL(request.url).searchParams.get("date") ?? "";
        if (!date) return Response.json({ error: "Pass date=YYYY-MM-DD" }, { status: 400 });
        return getDailyReport(date);
      },
    },
  },
});
