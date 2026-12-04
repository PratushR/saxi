import { redirect } from "next/navigation";

/** Today moved into Quest → Tasks (2026-10-31); old links and reminders land there. */
export default function TodayPage() {
  redirect("/time/tasks");
}
