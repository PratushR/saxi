import { ReviewView } from "../review-view";

export default async function WeekReviewPage({ searchParams }: PageProps<"/review/week">) {
  return <ReviewView period="week" start={(await searchParams).start} />;
}
