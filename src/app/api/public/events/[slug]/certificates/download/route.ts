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
  return value
    .trim()
    .toLowerCase()
    .replace(/[.,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHonorific(value: string) {
  return value.replace(/^(dr|mr|mrs|ms|miss|prof)\s+/i, "").trim();
}

function normalizeMobileDigits(value: unknown) {
  if (value === undefined || value === null) return "";
  const digits = String(value).replace(/\D/g, "");
  if (!digits) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function verifyParticipantQuery(
  participant: Record<string, unknown>,
  rawQuery: string
) {
  const trimmed = rawQuery.trim();
  const lower = trimmed.toLowerCase();

  // 1. Email match
  if (trimmed.includes("@")) {
    const emailCandidates = new Set<string>();

    if (typeof participant.normalizedEmail === "string") {
      emailCandidates.add(participant.normalizedEmail.trim().toLowerCase());
    }
    if (typeof participant.email === "string") {
      emailCandidates.add(participant.email.trim().toLowerCase());
    }
    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(
        participant.data as Record<string, unknown>
      )) {
        if (
          typeof val === "string" &&
          (key.toLowerCase().includes("email") || val.includes("@"))
        ) {
          emailCandidates.add(val.trim().toLowerCase());
        }
      }
    }

    return emailCandidates.has(lower);
  }

  // 2. Mobile number match
  const queryDigits = normalizeMobileDigits(trimmed);
  if (!/[a-zA-Z]/.test(trimmed) && queryDigits.length >= 7) {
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

    return mobileCandidates.has(queryDigits);
  }

  // 3. Partial & multi-word name match (case-insensitive, ignores Dr./Mr./Ms. prefixes)
  const storedName = normalizeName(
    typeof participant.participantName === "string"
      ? participant.participantName
      : ""
  );
  const queryName = normalizeName(trimmed);

  if (!storedName || !queryName) return false;

  const cleanStored = stripHonorific(storedName);
  const cleanQuery = stripHonorific(queryName);

  if (!cleanQuery) return false;

  if (
    storedName.includes(queryName) ||
    cleanStored.includes(cleanQuery)
  ) {
    return true;
  }

  const queryTokens = cleanQuery.split(" ").filter((token) => token.length >= 2);
  if (queryTokens.length > 0) {
    return queryTokens.every((token) => cleanStored.includes(token));
  }

  return false;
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
    const rawQuery =
      typeof payload.query === "string"
        ? payload.query.trim()
        : typeof payload.email === "string"
          ? payload.email.trim()
          : "";
    const generatedCertificateId =
      typeof payload.generatedCertificateId === "string"
        ? payload.generatedCertificateId.trim()
        : "";

    if (
      !rawQuery ||
      rawQuery.length < 2 ||
      rawQuery.length > 254 ||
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
      !verifyParticipantQuery(
        participant as unknown as Record<string, unknown>,
        rawQuery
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
