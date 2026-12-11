create table if not exists daily_reports (
  report_date date primary key,
  title text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
