import { notFound } from "next/navigation";
import { connection } from "next/server";

import { connectDB } from "@/lib/mongodb";
import Event from "@/models/Event";
import PublicEventPage from "./PublicEventPage";

export const instant = false;

type PageProps = {
  params: Promise<{ slug: string }>;
};

export default async function PublicEventRoute({ params }: PageProps) {
  await connection();

  const { slug } = await params;

  await connectDB();

  const event = await Event.findOne({
    slug: slug.toLowerCase(),
    status: "published",
  })
    .select(
      "name slug description startDate endDate venue city organizer imageFileId"
    )
    .lean();

  if (!event) {
    notFound();
  }

  const imageUrl = event.imageFileId
    ? `/api/public/events/${encodeURIComponent(event.slug)}/image`
    : "";

  const startDate =
    event.startDate instanceof Date
      ? event.startDate.toISOString()
      : String(event.startDate);

  const endDate =
    event.endDate instanceof Date
      ? event.endDate.toISOString()
      : String(event.endDate);

  return (
    <PublicEventPage
      event={{
        name: event.name,
        slug: event.slug,
        description: event.description || "",
        startDate,
        endDate,
        venue: event.venue,
        city: event.city,
        organizer: event.organizer || "",
        imageUrl,
      }}
    />
  );
}
