import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { ObjectId } from "mongodb";
import JSZip from "jszip";

import { connectDB } from "@/lib/mongodb";
import { getAuthenticatedAdmin } from "@/lib/admin-auth";
import Event from "@/models/Event";
import Category from "@/models/Category";
import CertificateTemplate from "@/models/CertificateTemplate";
import Participant from "@/models/Participant";
import GeneratedCertificate from "@/models/GeneratedCertificate";
import {
  createCertificatePDF,
  readTemplateFromGridFS,
  type CategoryField,
  type ParticipantRecord,
  type TemplateField,
} from "@/lib/certificate-pdf";

type RouteContext = {
  params: Promise<{
    id: string;
    categoryId: string;
  }>;
};

function safeFilename(filename: string) {
  const cleaned = filename
    .split(/[\\/]/)
    .pop()
    ?.replace(/[<>:"|?*\x00-\x1F]/g, "_")
    .trim();

  return cleaned || `certificate_${Date.now()}.pdf`;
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

    const body: unknown = await request.json().catch(() => ({}));
    let rawParticipantIds: unknown = undefined;
    if (body && typeof body === "object" && "participantIds" in body) {
      rawParticipantIds = body.participantIds;
    }

    const rawIds: unknown[] = Array.isArray(rawParticipantIds) ? rawParticipantIds : [];
    if (!rawIds.every((value) => typeof value === "string")) {
      return NextResponse.json(
        { success: false, message: "Participant IDs must be valid strings." },
        { status: 400 }
      );
    }

    const requestedIds = rawIds as string[];
    if (requestedIds.some((value) => !mongoose.isValidObjectId(value))) {
      return NextResponse.json(
        { success: false, message: "One or more participant IDs are invalid." },
        { status: 400 }
      );
    }

    await connectDB();

    const filter: Record<string, unknown> = {
      eventId: id,
      categoryId,
      status: "generated",
    };

    if (requestedIds.length > 0) {
      filter.participantId = { $in: [...new Set(requestedIds)] };
    }

    const [event, category, records] = await Promise.all([
      Event.findById(id).lean(),
      Category.findOne({ _id: categoryId, eventId: id }).lean(),
      GeneratedCertificate.find(filter).sort({ generatedAt: 1 }).lean(),
    ]);

    if (!event || !category) {
      return NextResponse.json(
        { success: false, message: "Event or category not found." },
        { status: 404 }
      );
    }

    if (!records.length) {
      return NextResponse.json(
        {
          success: false,
          message: "No generated certificates are available to download for this selection.",
        },
        { status: 404 }
      );
    }

    const participantIds = [...new Set(records.map((r) => String(r.participantId)))];
    const templateIds = [...new Set(records.map((r) => String(r.templateId)))];

    const [participants, templates] = await Promise.all([
      Participant.find({ _id: { $in: participantIds } }).lean() as unknown as Promise<
        ParticipantRecord[]
      >,
      CertificateTemplate.find({ _id: { $in: templateIds } }).lean(),
    ]);

    const participantMap = new Map(participants.map((p) => [String(p._id), p]));
    const templateMap = new Map(templates.map((t) => [String(t._id), t]));
    const templateBufferCache = new Map<string, Buffer>();

    const getTemplateBuffer = async (fileId: string) => {
      const cached = templateBufferCache.get(fileId);
      if (cached) return cached;
      const buf = await readTemplateFromGridFS(new ObjectId(fileId));
      templateBufferCache.set(fileId, buf);
      return buf;
    };

    const eventInfo = {
      name: event.name,
      startDate: event.startDate,
      endDate: event.endDate,
      venue: event.venue,
      city: event.city,
    };
    const categoryFields = (category.fields || []) as CategoryField[];
    const downloadedAt = new Date();

    // INDIVIDUAL DOWNLOAD: Return a direct PDF
    if (requestedIds.length === 1) {
      const record = records[0];
      const participant = participantMap.get(String(record.participantId));
      const template = templateMap.get(String(record.templateId));

      if (!participant || !template) {
        return NextResponse.json(
          { success: false, message: "Participant or template data is missing." },
          { status: 404 }
        );
      }

      const templateBuffer = await getTemplateBuffer(String(template.fileId));
      const pdfBuffer = await createCertificatePDF(
        templateBuffer,
        template.mimeType,
        (template.fields || []) as unknown as TemplateField[],
        participant,
        eventInfo,
        categoryFields
      );

      await GeneratedCertificate.updateOne(
        { _id: record._id },
        {
          $inc: { downloadCount: 1 },
          $set: { lastDownloadedAt: downloadedAt },
        }
      );

      const filename = safeFilename(record.fileName || `${record.certificateId}.pdf`);

      return new NextResponse(new Uint8Array(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Length": String(pdfBuffer.length),
          "X-Certificates-Downloaded": "1",
          "X-Download-Format": "pdf",
          "Cache-Control": "no-store",
        },
      });
    }

    // BULK DOWNLOAD: Return a ZIP
    const zip = new JSZip();
    const includedRecordIds: ObjectId[] = [];

    for (const record of records) {
      const participant = participantMap.get(String(record.participantId));
      const template = templateMap.get(String(record.templateId));
      if (!participant || !template) continue;

      const templateBuffer = await getTemplateBuffer(String(template.fileId));
      const pdfBuffer = await createCertificatePDF(
        templateBuffer,
        template.mimeType,
        (template.fields || []) as unknown as TemplateField[],
        participant,
        eventInfo,
        categoryFields
      );

      const filename = safeFilename(record.fileName || `${record.certificateId}.pdf`);
      zip.file(filename, pdfBuffer);
      includedRecordIds.push(new ObjectId(String(record._id)));
    }

    if (includedRecordIds.length === 0) {
      return NextResponse.json(
        { success: false, message: "No certificate PDFs could be generated." },
        { status: 404 }
      );
    }

    const zipBuffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    await GeneratedCertificate.updateMany(
      { _id: { $in: includedRecordIds } },
      {
        $inc: { downloadCount: 1 },
        $set: { lastDownloadedAt: downloadedAt },
      }
    );

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="certificates_${Date.now()}.zip"`,
        "Content-Length": String(zipBuffer.length),
        "X-Certificates-Downloaded": String(includedRecordIds.length),
        "X-Download-Format": "zip",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Certificate download error:", error);
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Unable to download certificates.",
      },
      { status: 500 }
    );
  }
}
