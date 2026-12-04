import { ReviewView } from "../review-view";

export default async function MonthReviewPage({ searchParams }: PageProps<"/review/month">) {
  return <ReviewView period="month" start={(await searchParams).start} />;
}
