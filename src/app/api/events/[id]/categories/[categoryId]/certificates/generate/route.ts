import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";

import { connectDB } from "@/lib/mongodb";
import { getAuthenticatedAdmin } from "@/lib/admin-auth";
import Event from "@/models/Event";
import Category from "@/models/Category";
import CertificateTemplate from "@/models/CertificateTemplate";
import Participant from "@/models/Participant";
import GeneratedCertificate from "@/models/GeneratedCertificate";
import type { ParticipantRecord } from "@/lib/certificate-pdf";

type RouteContext = {
  params: Promise<{
    id: string;
    categoryId: string;
  }>;
};

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const admin = await getAuthenticatedAdmin();
    if (!admin) {
      return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
    }

    const { id, categoryId } = await context.params;
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(categoryId)) {
      return NextResponse.json({ success: false, message: "Invalid event or category ID." }, { status: 400 });
    }

    await connectDB();
    const filter = {
      eventId: new mongoose.Types.ObjectId(id),
      categoryId: new mongoose.Types.ObjectId(categoryId),
      status: "generated" as const,
    };

    const [
      generatedCount,
      downloadedCount,
      downloadAggregate,
      generatedRecords,
    ] = await Promise.all([
      GeneratedCertificate.countDocuments(filter),
      GeneratedCertificate.countDocuments({
        ...filter,
        downloadCount: { $gt: 0 },
      }),
      GeneratedCertificate.aggregate([
        {
          $match: {
            eventId: filter.eventId,
            categoryId: filter.categoryId,
            status: filter.status,
          },
        },
        {
          $group: {
            _id: null,
            total: {
              $sum: {
                $ifNull: ["$downloadCount", 0],
              },
            },
          },
        },
      ]),
      GeneratedCertificate.find(filter)
        .select({ participantId: 1 })
        .lean()
        .exec() as unknown as Array<{
        participantId: mongoose.Types.ObjectId;
      }>,
    ]);

    const stats = {
      generatedCount,
      downloadedCount,
      totalDownloads: Number(downloadAggregate[0]?.total || 0),
      generatedParticipantIds: generatedRecords.map((record) =>
        String(record.participantId)
      ),
    };

    return NextResponse.json({
      success: true,
      ...stats,
      stats,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Certificate statistics error:", error);
    return NextResponse.json(
      { success: false, message: "Unable to load certificate statistics." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const admin = await getAuthenticatedAdmin();
    if (!admin) {
      return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
    }

    const { id, categoryId } = await context.params;
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(categoryId)) {
      return NextResponse.json(
        { success: false, message: "Invalid event or category ID." },
        { status: 400 }
      );
    }

    const body = await request.json();
    const templateId = String(body.templateId || "");
    const singleParticipantId = body.participantId ? String(body.participantId) : "";

    const participantIds: string[] = Array.isArray(body.participantIds)
      ? body.participantIds.map(String)
      : singleParticipantId
        ? [singleParticipantId]
        : [];

    if (!mongoose.isValidObjectId(templateId)) {
      return NextResponse.json(
        { success: false, message: "Invalid certificate template ID." },
        { status: 400 }
      );
    }

    if (!participantIds.length) {
      return NextResponse.json(
        { success: false, message: "Select at least one participant." },
        { status: 400 }
      );
    }

    if (participantIds.length > 500) {
      return NextResponse.json(
        { success: false, message: "A maximum of 500 certificates can be generated at once." },
        { status: 400 }
      );
    }

    if (participantIds.some((pid) => !mongoose.isValidObjectId(pid))) {
      return NextResponse.json(
        { success: false, message: "One or more participant IDs are invalid." },
        { status: 400 }
      );
    }

    const uniqueParticipantIds = Array.from(new Set(participantIds));

    await connectDB();

    const [event, category, template] = await Promise.all([
      Event.findById(id).lean(),
      Category.findOne({ _id: categoryId, eventId: id }).lean(),
      CertificateTemplate.findOne({ _id: templateId, eventId: id, categoryId }),
    ]);

    if (!event) {
      return NextResponse.json({ success: false, message: "Event not found." }, { status: 404 });
    }
    if (!category) {
      return NextResponse.json({ success: false, message: "Category not found." }, { status: 404 });
    }
    if (!template) {
      return NextResponse.json(
        { success: false, message: "Certificate template not found." },
        { status: 404 }
      );
    }
    if (template.status !== "published") {
      return NextResponse.json(
        {
          success: false,
          message:
            "This certificate template is still a draft. Publish the design before generating certificates.",
        },
        { status: 400 }
      );
    }
    if (!template.fields?.length) {
      return NextResponse.json(
        { success: false, message: "The selected template has no dynamic fields." },
        { status: 400 }
      );
    }

    const participants = (await Participant.find({
      _id: { $in: uniqueParticipantIds },
      eventId: id,
      categoryId,
      status: "active",
    }).lean()) as unknown as ParticipantRecord[];

    if (participants.length !== uniqueParticipantIds.length) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Some selected participants were not found, are inactive, or do not belong to this category.",
        },
        { status: 400 }
      );
    }

    const generatedAt = new Date();

    // Save only lightweight metadata — PDFs are rendered on-the-fly during download.
    const bulkOps = participants.map((participant) => {
      const safeName = participant.participantName
        .replace(/[^a-z0-9-_ ]/gi, "")
        .trim()
        .replace(/\s+/g, "_");
      const filename = `${safeName || "Participant"}_${participant.certificateId}.pdf`;

      return {
        updateOne: {
          filter: {
            eventId: new mongoose.Types.ObjectId(id),
            categoryId: new mongoose.Types.ObjectId(categoryId),
            participantId: participant._id,
          },
          update: {
            $setOnInsert: {
              downloadCount: 0,
              lastDownloadedAt: null,
            },
            $set: {
              eventId: new mongoose.Types.ObjectId(id),
              categoryId: new mongoose.Types.ObjectId(categoryId),
              participantId: participant._id,
              templateId: template._id,
              certificateId: participant.certificateId,
              fileId: template.fileId,
              fileName: filename,
              fileSize: 0,
              status: "generated",
              generatedBy: admin.adminId,
              generatedAt,
            },
          },
          upsert: true,
        },
      };
    });

    await GeneratedCertificate.bulkWrite(bulkOps);

    return NextResponse.json({
      success: true,
      message: `Successfully generated ${participants.length} certificate${participants.length === 1 ? "" : "s"}.`,
      generatedCount: participants.length,
    });
  } catch (error) {
    console.error("Certificate generation error:", error);
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Unable to generate certificates.",
      },
      { status: 500 }
    );
  }
}
