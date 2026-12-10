import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";

import { connectDB } from "@/lib/mongodb";
import Event from "@/models/Event";
import Category from "@/models/Category";
import Participant from "@/models/Participant";
import GeneratedCertificate from "@/models/GeneratedCertificate";

type RouteContext = {
  params: Promise<{ slug: string }>;
};

type LeanParticipant = {
  _id: mongoose.Types.ObjectId;
  participantName: string;
  email?: string;
  normalizedEmail?: string;
  mobile?: string;
  normalizedMobile?: string;
  data?: Record<string, unknown>;
};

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

function participantMatchesQuery(
  participant: LeanParticipant,
  rawQuery: string
) {
  const trimmed = rawQuery.trim();
  const lower = trimmed.toLowerCase();

  // 1. Email match
  if (trimmed.includes("@")) {
    const emailCandidates = new Set<string>();

    if (participant.normalizedEmail) {
      emailCandidates.add(participant.normalizedEmail.trim().toLowerCase());
    }
    if (participant.email) {
      emailCandidates.add(participant.email.trim().toLowerCase());
    }
    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(participant.data)) {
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

  // 2. Mobile number match (no letters and at least 7 digits)
  const queryDigits = normalizeMobileDigits(trimmed);
  if (!/[a-zA-Z]/.test(trimmed) && queryDigits.length >= 7) {
    const mobileCandidates = new Set<string>();

    const topNormalized = normalizeMobileDigits(participant.normalizedMobile);
    const topRaw = normalizeMobileDigits(participant.mobile);
    if (topNormalized.length >= 7) mobileCandidates.add(topNormalized);
    if (topRaw.length >= 7) mobileCandidates.add(topRaw);

    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(participant.data)) {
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
  const storedName = normalizeName(participant.participantName || "");
  const queryName = normalizeName(trimmed);

  if (!storedName || !queryName) return false;

  const cleanStored = stripHonorific(storedName);
  const cleanQuery = stripHonorific(queryName);

  if (!cleanQuery) return false;

  // Direct substring match (e.g., "surya" matches "surya vamsi" or "dr surya vamsi")
  if (
    storedName.includes(queryName) ||
    cleanStored.includes(cleanQuery)
  ) {
    return true;
  }

  // Token-based match: every searched word appears somewhere in the participant's name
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
        {
          success: false,
          message: "Enter your name, mobile number, or email address.",
        },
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

    if (!rawQuery || rawQuery.length < 2 || rawQuery.length > 254) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Enter your registered name, mobile number, or email address.",
        },
        { status: 400 }
      );
    }

    if (
      rawQuery.includes("@") &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawQuery.toLowerCase())
    ) {
      return NextResponse.json(
        { success: false, message: "Enter a valid email address." },
        { status: 400 }
      );
    }

    await connectDB();

    const event = await Event.findOne({
      slug: slug.toLowerCase(),
      status: "published",
    })
      .select("_id")
      .lean();

    if (!event) {
      return NextResponse.json(
        { success: false, message: "This event is not available." },
        { status: 404 }
      );
    }

    const activeParticipants = (await Participant.find({
      eventId: event._id,
      status: "active",
    })
      .select(
        "_id participantName email normalizedEmail mobile normalizedMobile data"
      )
      .lean()) as unknown as LeanParticipant[];

    const participants = activeParticipants.filter((participant) =>
      participantMatchesQuery(participant, rawQuery)
    );

    if (!participants.length) {
      return NextResponse.json(
        {
          success: false,
          message:
            "No matching participant record was found for this detail in this event.",
        },
        { status: 404 }
      );
    }

    const participantIds = participants.map((participant) => participant._id);
    const participantNames = new Map(
      participants.map((participant) => [
        String(participant._id),
        participant.participantName,
      ])
    );

    const certificates = await GeneratedCertificate.find({
      eventId: event._id,
      participantId: { $in: participantIds },
      status: "generated",
    })
      .select("_id certificateId fileName generatedAt categoryId participantId")
      .sort({ generatedAt: -1 })
      .lean();

    const categoryIds = certificates.map(
      (certificate) => certificate.categoryId
    );
    const categories = categoryIds.length
      ? await Category.find({ _id: { $in: categoryIds } })
          .select("_id name")
          .lean()
      : [];

    const categoryNames = new Map(
      categories.map((category) => [String(category._id), category.name])
    );

    const uniqueNames = Array.from(
      new Set(
        participants
          .map((participant) => participant.participantName?.trim())
          .filter((name): name is string => Boolean(name))
      )
    );

    return NextResponse.json({
      success: true,
      participantName: uniqueNames.length === 1 ? uniqueNames[0] : "",
      certificates: certificates.map((certificate) => ({
        id: String(certificate._id),
        certificateId: certificate.certificateId,
        fileName: certificate.fileName,
        generatedAt: certificate.generatedAt,
        categoryId: String(certificate.categoryId),
        categoryName:
          categoryNames.get(String(certificate.categoryId)) || "",
        participantName:
          participantNames.get(String(certificate.participantId)) || "",
      })),
      message: certificates.length
        ? undefined
        : "No generated certificates are available for this record yet.",
    });
  } catch (error) {
    console.error("Public certificate search error:", error);

    return NextResponse.json(
      { success: false, message: "Unable to search certificates right now." },
      { status: 500 }
    );
  }
}
