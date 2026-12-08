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

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function stripHonorific(value: string) {
  return value.replace(/^(dr|mr|mrs|ms|miss|prof)\.?\s+/i, "").trim();
}

function normalizeMobileDigits(value: unknown) {
  if (value === undefined || value === null) return "";
  const digits = String(value).replace(/\D/g, "");
  if (!digits) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function verifyParticipantAccess(
  participant: Record<string, unknown>,
  lookup: { name: string; mobileDigits: string; email: string }
) {
  if (lookup.name) {
    const storedName = normalizeName(
      typeof participant.participantName === "string"
        ? participant.participantName
        : ""
    );
    const queryName = normalizeName(lookup.name);

    if (
      storedName !== queryName &&
      stripHonorific(storedName) !== stripHonorific(queryName)
    ) {
      return false;
    }
  }

  if (lookup.email) {
    const candidates = new Set<string>();

    if (typeof participant.normalizedEmail === "string") {
      candidates.add(participant.normalizedEmail.trim().toLowerCase());
    }
    if (typeof participant.email === "string") {
      candidates.add(participant.email.trim().toLowerCase());
    }
    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(
        participant.data as Record<string, unknown>
      )) {
        if (
          typeof val === "string" &&
          (key.toLowerCase().includes("email") || val.includes("@"))
        ) {
          candidates.add(val.trim().toLowerCase());
        }
      }
    }

    if (!candidates.has(lookup.email)) {
      return false;
    }
  }

  if (lookup.mobileDigits) {
    const mobileCandidates = new Set<string>();

    const topNormalized = normalizeMobileDigits(participant.normalizedMobile);
    const topRaw = normalizeMobileDigits(participant.mobile);
    if (topNormalized.length >= 7) mobileCandidates.add(topNormalized);
    if (topRaw.length >= 7) mobileCandidates.add(topRaw);

    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(
        participant.data as Record<string, unknown>
      )) {
        const lowerKey = key.toLowerCase();
        if (
          lowerKey.includes("mobile") ||
          lowerKey.includes("phone") ||
          lowerKey.includes("contact") ||
          lowerKey.includes("whatsapp")
        ) {
          const digits = normalizeMobileDigits(val);
          if (digits.length >= 7) {
            mobileCandidates.add(digits);
          }
        }
      }
    }

    if (!mobileCandidates.has(lookup.mobileDigits)) {
      return false;
    }
  }

  return true;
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
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const mobile =
      typeof payload.mobile === "string" ? payload.mobile.trim() : "";
    const email =
      typeof payload.email === "string"
        ? payload.email.trim().toLowerCase()
        : "";
    const generatedCertificateId =
      typeof payload.generatedCertificateId === "string"
        ? payload.generatedCertificateId.trim()
        : "";

    const mobileDigits = mobile ? normalizeMobileDigits(mobile) : "";

    if (
      (!name && !mobile && !email) ||
      (name && (name.length < 2 || name.length > 150)) ||
      (mobile &&
        (mobileDigits.length < 7 || mobile.replace(/\D/g, "").length > 15)) ||
      (email &&
        (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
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
        {
          success: false,
          message: "This certificate is unavailable or has been revoked.",
        },
        { status: 404 }
      );
    }

    const [participant, category, template] = await Promise.all([
      Participant.findOne({
        _id: certificate.participantId,
        eventId: event._id,
        status: "active",
      }).lean() as unknown as Promise<ParticipantRecord | null>,
      Category.findById(certificate.categoryId).lean(),
      CertificateTemplate.findById(certificate.templateId).lean(),
    ]);

    if (
      !participant ||
      !verifyParticipantAccess(
        participant as unknown as Record<string, unknown>,
        { name, mobileDigits, email }
      )
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Verification failed for this certificate.",
        },
        { status: 403 }
      );
    }

    if (!category || !template) {
      return NextResponse.json(
        {
          success: false,
          message: "Certificate template or category was not found.",
        },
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
