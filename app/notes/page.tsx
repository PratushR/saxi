import { FirstVisitGuide } from "@/components/guides";
import { NotesScreen } from "./notes-screen";

/** Notes mode. All data loads in the browser (phone copy first), so the stored page opens in airplane mode. */
export default function NotesPage() {
  return <><NotesScreen /><FirstVisitGuide id="notes" /></>;
}
