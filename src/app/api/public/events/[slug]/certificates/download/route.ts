import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { ObjectId } from "mongodb";

import { connectDB } from "@/lib/mongodb";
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
  params: Promise<{ slug: string }>;
};

function safeFilename(filename: string) {
  const cleaned = filename
    .split(/[\\/]/)
    .pop()
    ?.replace(/[<>:"|?*\x00-\x1F]/g, "_")
    .trim();

  const base = cleaned || `certificate_${Date.now()}.pdf`;
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { slug } = await context.params;
    const body: unknown = await request.json().catch(() => ({}));

    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { success: false, message: "Invalid download request." },
        { status: 400 }
      );
    }

    const payload = body as Record<string, unknown>;
    const email =
      typeof payload.email === "string"
        ? payload.email.trim().toLowerCase()
        : "";
    const generatedCertificateId =
      typeof payload.generatedCertificateId === "string"
        ? payload.generatedCertificateId.trim()
        : "";

    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !mongoose.isValidObjectId(generatedCertificateId)
    ) {
      return NextResponse.json(
        { success: false, message: "Invalid download request." },
        { status: 400 }
      );
    }

    await connectDB();

    const event = await Event.findOne({
      slug: slug.toLowerCase(),
      status: "published",
    })
      .select("_id name startDate endDate venue city")
      .lean();

    if (!event) {
      return NextResponse.json(
        { success: false, message: "This event is not available." },
        { status: 404 }
      );
    }

    const certificate = await GeneratedCertificate.findOne({
      _id: new mongoose.Types.ObjectId(generatedCertificateId),
      eventId: event._id,
      status: "generated",
    }).lean();

    if (!certificate) {
      return NextResponse.json(
        { success: false, message: "This certificate is unavailable or has been revoked." },
        { status: 404 }
      );
    }

    const [participant, category, template] = await Promise.all([
      Participant.findOne({
        _id: certificate.participantId,
        eventId: event._id,
        status: "active",
        $or: [
          { normalizedEmail: email },
          {
            email: {
              $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
              $options: "i",
            },
          },
        ],
      }).lean() as unknown as Promise<ParticipantRecord | null>,
      Category.findById(certificate.categoryId).lean(),
      CertificateTemplate.findById(certificate.templateId).lean(),
    ]);

    if (!participant) {
      return NextResponse.json(
        { success: false, message: "Email verification failed for this certificate." },
        { status: 403 }
      );
    }

    if (!category || !template) {
      return NextResponse.json(
        { success: false, message: "Certificate template or category was not found." },
        { status: 404 }
      );
    }

    const templateBuffer = await readTemplateFromGridFS(
      new ObjectId(String(template.fileId))
    );

    const pdfBuffer = await createCertificatePDF(
      templateBuffer,
      template.mimeType,
      (template.fields || []) as unknown as TemplateField[],
      participant,
      {
        name: event.name,
        startDate: event.startDate,
        endDate: event.endDate,
        venue: event.venue,
        city: event.city,
      },
      (category.fields || []) as CategoryField[]
    );

    await GeneratedCertificate.updateOne(
      { _id: certificate._id, status: "generated" },
      {
        $inc: { downloadCount: 1 },
        $set: { lastDownloadedAt: new Date() },
      }
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${safeFilename(certificate.fileName)}"`,
        "Content-Length": String(pdfBuffer.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Public certificate download error:", error);
    return NextResponse.json(
      { success: false, message: "Unable to download this certificate." },
      { status: 500 }
    );
  }
}
