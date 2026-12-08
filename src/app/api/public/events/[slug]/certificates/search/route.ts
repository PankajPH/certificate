import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";

import { connectDB } from "@/lib/mongodb";
import Event from "@/models/Event";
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
    .replace(/\s+/g, " ");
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

function participantMatchesLookup(
  participant: LeanParticipant,
  lookup: { name: string; mobileDigits: string; email: string }
) {
  if (lookup.name) {
    const storedName = normalizeName(participant.participantName || "");
    const queryName = normalizeName(lookup.name);

    const exactMatch = storedName === queryName;
    const honorificMatch =
      stripHonorific(storedName) === stripHonorific(queryName);

    if (!exactMatch && !honorificMatch) {
      return false;
    }
  }

  if (lookup.email) {
    const candidates = new Set<string>();

    if (participant.normalizedEmail) {
      candidates.add(participant.normalizedEmail.trim().toLowerCase());
    }
    if (participant.email) {
      candidates.add(participant.email.trim().toLowerCase());
    }
    if (participant.data && typeof participant.data === "object") {
      for (const [key, val] of Object.entries(participant.data)) {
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
        {
          success: false,
          message: "Enter your name, mobile number, or email address.",
        },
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

    if (!name && !mobile && !email) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Enter at least one detail (name, mobile number, or email address).",
        },
        { status: 400 }
      );
    }

    if (name && (name.length < 2 || name.length > 150)) {
      return NextResponse.json(
        { success: false, message: "Enter a valid full name." },
        { status: 400 }
      );
    }

    const mobileDigits = mobile ? normalizeMobileDigits(mobile) : "";
    if (
      mobile &&
      (mobileDigits.length < 7 || mobile.replace(/\D/g, "").length > 15)
    ) {
      return NextResponse.json(
        { success: false, message: "Enter a valid mobile number." },
        { status: 400 }
      );
    }

    if (
      email &&
      (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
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
      participantMatchesLookup(participant, { name, mobileDigits, email })
    );

    if (!participants.length) {
      return NextResponse.json(
        {
          success: false,
          message:
            "No matching participant record was found for these details in this event.",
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

    return NextResponse.json({
      success: true,
      participantName:
        participants.length === 1 ? participants[0].participantName : "",
      certificates: certificates.map((certificate) => ({
        id: String(certificate._id),
        certificateId: certificate.certificateId,
        fileName: certificate.fileName,
        generatedAt: certificate.generatedAt,
        categoryId: String(certificate.categoryId),
        participantName:
          participantNames.get(String(certificate.participantId)) || "",
      })),
      message: certificates.length
        ? undefined
        : "No generated certificates are available for these details yet.",
    });
  } catch (error) {
    console.error("Public certificate search error:", error);

    return NextResponse.json(
      { success: false, message: "Unable to search certificates right now." },
      { status: 500 }
    );
  }
}
